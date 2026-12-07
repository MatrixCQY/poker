import {
  type Action, type GameEvent, type HandRecord, type LedgerRow, type RoomInfo, type ServerMsg, type Table, type TableConfig,
  type HandResult, type PreAction, type SquidState, type TableSettings, mainPotUniqueWinner, newSquidRound, squidAfterHand, maxRuns, rabbitHunt, runout, showCards, EMOTES, FX_RATE, HandRecorder, PROPS, act, autoAction, canPlayNextHand, createTable, emptySeat, historyFor, isHandActive,
  legalActions, startHand, viewFor, type StatCounts, HandLog, OpponentStats, botAction, botKind, botKindName,
} from "@poker/core";

export interface Client {
  send(msg: ServerMsg): void;
}

export interface Player {
  playerId: string;
  token: string;
  name: string;
  seat: number;
  /** last round-trip time the client reported (ms) */
  rtt?: number;
  clients: Set<Client>;
  /** reqId -> ack result, so retransmitted actions are answered instead of re-applied */
  acks: Map<string, { ok: boolean; error?: string }>;
}

export interface RoomTiming {
  actionTimeoutMs: number;
  /** a disconnected player still gets this long before auto check/fold (keeps the table moving) */
  disconnectedTimeoutMs: number;
  nextHandDelayMs: number;
  botDelayMs: [number, number];
  /** client-side all-in runout pacing per street (added to the next-hand delay); 0/undefined in tests */
  runoutStepMs?: number;
  /** how long the run-it-twice vote stays open; 0/undefined resolves immediately (tests) */
  ritVoteMs?: number;
}

export const DEFAULT_TIMING: RoomTiming = {
  actionTimeoutMs: 90_000,
  disconnectedTimeoutMs: 20_000,
  nextHandDelayMs: 6_000,
  botDelayMs: [600, 1400],
  runoutStepMs: 900,
  ritVoteMs: 10_000,
};

export interface RoomSnapshot {
  password?: string | null;
  pausedAt?: number;
  id: string;
  v: number;
  hostId: string | null;
  running: boolean;
  table: Table;
  players: { playerId: string; token: string; name: string; seat: number; acks: [string, { ok: boolean; error?: string }][] }[];
  createdAt?: number;
  lastActive?: number;
  ledger?: [string, LedgerEntry][];
  history?: ReturnType<HandRecorder["toJSON"]>;
  autoAway?: number[];
  standPending?: string[];
  pendingConfig?: TableSettings | null;
  startedAt?: number;
  blindLevel?: number;
  minPlayers?: number;
  champion?: string | null;
  squid?: SquidState | null;
  /** per-player tendencies the observe-level bots read */
  botStats?: [string, StatCounts][];
}

interface LedgerEntry {
  name: string;
  isBot: boolean;
  buyIn: number;
  rebuys: number;
  hands: number;
  handsWon: number;
  /** legacy (pre cash-out) field: stack when the player left */
  leftWith: number;
  /** total chips taken off the table by standing up / being removed */
  cashOut?: number;
  /** elimination: finishing place (1 = champion) */
  place?: number;
}

const ACK_CACHE = 256;



/** how long "back to my seat" stays available after leaving a seat */
/** a queued pre-action (过牌/弃牌 …) fires this long after the turn arrives; until then it can be cancelled */
export const PRE_ACTION_GRACE_MS = 2_000;
export const STAND_UNDO_MS = 30 * 60_000;
/** even when everyone is ready at once, the finished hand (shown cards, result) stays up this long */
export const SHOWDOWN_MIN_MS = 3_000;

export class Room {
  id: string;
  v = 0;
  hostId: string | null = null;
  running = false;
  table: Table;
  players = new Map<string, Player>();
  timing: RoomTiming;
  private pending: GameEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** public action history of the running hand (what bots read about opponents) */
  private handLog = new HandLog();
  /** per-player tendencies across this room's hands */
  botStats = new OpponentStats();
  private deadlineSeq = -1;
  private nextHandFor = -1;
  /** ready check between hands: players who pressed ready for the hand after `readyFor` */
  private ready = new Set<string>();
  private readyFor = -1;
  private handEndedAt = 0;
  private nextHandAt = 0;
  /** when the solo human paused the table (0 = running) */
  pausedAt = 0;
  /** extra pause after a hand that ended with an all-in runout (clients animate the board street by street) */
  private runoutPauseMs = 0;
  createdAt = Date.now();
  /** last state change (room garbage collection) */
  lastActive = Date.now();
  ledger = new Map<string, LedgerEntry>();
  recorder = new HandRecorder();
  /** seats put "away" automatically after timing out while disconnected */
  autoAway = new Set<number>();
  /** seat -> queued decision for that seat's next turn in this hand (one-shot) */
  preActions = new Map<number, { mode: PreAction; hand: number }>();
  /** players who asked to stand up; processed when their hand ends (can be cancelled) */
  standPending = new Set<string>();
  /** undo for leaving a seat: where the player sat and the chips taken (kept STAND_UNDO_MS) */
  /** a queued pre-action waiting out its cancel window on the current turn */
  private preGrace: { seat: number; seq: number; at: number } | null = null;
  private lastStand = new Map<string, { seat: number; stack: number; at: number }>();
  /** host settings waiting for the next hand (can be withdrawn) */
  pendingConfig: TableSettings | null = null;
  /** run-it-N vote while an all-in runout is pending */
  rit: { deadline: number; max: number; votes: Map<number, number>; voters: number[] } | null = null;
  /** blind schedule / elimination bookkeeping */
  startedAt = 0;
  blindLevel = -1;
  minPlayers = Number.POSITIVE_INFINITY;
  champion: string | null = null;
  /** optional room password, checked when a NEW player joins (resuming with a token never needs it); never broadcast */
  password: string | null = null;
  squid: SquidState | null = null;
  onChange: () => void = () => {};

  constructor(id: string, config: Partial<TableConfig> = {}, timing: RoomTiming = DEFAULT_TIMING) {
    this.id = id;
    this.timing = { ...timing }; // per-room copy: settings must not leak across rooms
    this.table = createTable({
      seats: 6, sb: 5, bb: 10, startingStack: 1000, actionTimeoutMs: timing.actionTimeoutMs,
      ritVote: true, allowRabbit: true, showEquity: true, ...config,
    });
    this.timing.actionTimeoutMs = this.table.config.actionTimeoutMs;
  }

  // ------------------------------------------------------------ persistence
  snapshot(): RoomSnapshot {
    return {
      id: this.id, v: this.v, hostId: this.hostId, running: this.running, table: this.table,
      players: [...this.players.values()].map((p) => ({ playerId: p.playerId, token: p.token, name: p.name, seat: p.seat, acks: [...p.acks] })),
      createdAt: this.createdAt, lastActive: this.lastActive, ledger: [...this.ledger], history: this.recorder.toJSON(), autoAway: [...this.autoAway],
      standPending: [...this.standPending], pendingConfig: this.pendingConfig,
      squid: this.squid, startedAt: this.startedAt, blindLevel: this.blindLevel, minPlayers: Number.isFinite(this.minPlayers) ? this.minPlayers : undefined, champion: this.champion, password: this.password, pausedAt: this.pausedAt || undefined,
      botStats: this.botStats.toJSON(),
    };
  }

  static restore(s: RoomSnapshot, timing: RoomTiming = DEFAULT_TIMING): Room {
    const r = new Room(s.id, s.table.config, timing);
    Object.assign(r, { v: s.v, hostId: s.hostId, running: s.running, table: s.table });
    // rooms saved before the ready check existed get it too (the host can still turn it off)
    if (r.table.config.readyTimeoutMs === undefined) r.table.config.readyTimeoutMs = 90_000;
    r.createdAt = s.createdAt ?? Date.now();
    r.lastActive = s.lastActive ?? Date.now();
    r.ledger = new Map(s.ledger ?? []);
    r.recorder = HandRecorder.fromJSON(s.history);
    r.autoAway = new Set(s.autoAway ?? []);
    r.standPending = new Set(s.standPending ?? []);
    r.pendingConfig = s.pendingConfig ?? null;
    r.startedAt = s.startedAt ?? 0;
    r.blindLevel = s.blindLevel ?? -1;
    r.minPlayers = s.minPlayers ?? Number.POSITIVE_INFINITY;
    r.champion = s.champion ?? null;
    r.password = s.password ?? null;
    r.pausedAt = s.pausedAt ?? 0;
    r.squid = s.squid ?? null;
    for (const p of s.players) r.players.set(p.playerId, { ...p, clients: new Set(), acks: new Map(p.acks) });
    for (const seat of r.table.seats) if (!seat.isBot) seat.connected = false;
    r.botStats = OpponentStats.fromJSON(s.botStats); // a hand running across a restart is read without its earlier actions
    if (isHandActive(r.table)) r.table.actionDeadline = 0; // force a fresh deadline
    const keep = r.lastActive;
    r.commit();
    r.lastActive = keep; // a restart is not activity
    return r;
  }

  // ------------------------------------------------------------ membership
  join(playerId: string, token: string, name: string): Player {
    let p = this.players.get(playerId);
    if (!p) {
      p = { playerId, token, name, seat: -1, clients: new Set(), acks: new Map() };
      this.players.set(playerId, p);
      if (!this.hostId) this.hostId = playerId;
      const free = this.table.seats.findIndex((s) => s.playerId === null);
      if (free >= 0) this.seatPlayer(p, free);
    }
    this.commit();
    return p;
  }

  private seatPlayer(p: Player, seat: number, carryStack?: number) {
    const s = this.table.seats[seat];
    const fresh = carryStack === undefined;
    const stack = fresh ? this.table.config.startingStack : carryStack;
    Object.assign(s, emptySeat(), { playerId: p.playerId, name: p.name, stack, connected: p.clients.size > 0 });
    p.seat = seat;
    this.ledgerRow(p.playerId, p.name, false);
    if (fresh) this.addBuyIn(p.playerId, stack, false);
  }

  attach(p: Player, c: Client) {
    p.clients.add(c);
    if (p.seat >= 0) {
      const s = this.table.seats[p.seat];
      s.connected = true;
      if (this.autoAway.delete(p.seat)) s.sittingOut = false; // back from an auto "away": deal them in again
    }
    this.commit();
  }

  detach(p: Player, c: Client) {
    p.clients.delete(c);
    if (p.clients.size === 0 && p.seat >= 0) this.table.seats[p.seat].connected = false;
    this.commit();
  }

  sit(p: Player, seat: number): string | null {
    const s = this.table.seats[seat];
    if (!s || s.playerId !== null) return "seat_taken";
    this.lastStand.delete(p.playerId); // sitting down fresh replaces any pending "back to my seat"
    let carry: number | undefined;
    if (p.seat >= 0) {
      if (this.table.seats[p.seat].inHand && isHandActive(this.table)) return "in_hand";
      carry = this.table.seats[p.seat].stack; // changing seats keeps your chips
      this.table.seats[p.seat] = emptySeat();
    }
    this.seatPlayer(p, seat, carry);
    this.commit();
    return null;
  }

  /** top up to the starting stack; only when not involved in a running hand */
  rebuy(p: Player): string | null {
    if (p.seat < 0) return "not_seated";
    const s = this.table.seats[p.seat];
    if (s.inHand && isHandActive(this.table)) return "in_hand";
    const top = this.table.config.startingStack - s.stack;
    if (top <= 0) return "stack_full";
    s.stack += top;
    this.addBuyIn(p.playerId, top, true);
    this.commit();
    return null;
  }

  private ledgerRow(id: string, name: string, isBot: boolean) {
    let r = this.ledger.get(id);
    if (!r) { r = { name, isBot, buyIn: 0, rebuys: 0, hands: 0, handsWon: 0, leftWith: 0, cashOut: 0 }; this.ledger.set(id, r); }
    r.name = name;
    return r;
  }

  private addBuyIn(id: string, amount: number, isRebuy: boolean) {
    const r = this.ledger.get(id);
    if (!r) return;
    r.buyIn += amount;
    if (isRebuy) r.rebuys++;
  }

  roomInfo(): RoomInfo {
    const seatOf = new Map(this.table.seats.flatMap((s, i) => (s.playerId ? [[s.playerId, i] as const] : [])));
    const ledger: LedgerRow[] = [...this.ledger].map(([playerId, r]) => {
      const seat = seatOf.get(playerId) ?? -1;
      // chips committed to the running hand still belong to the player until it settles
      const stack = seat >= 0 ? this.table.seats[seat].stack + this.table.seats[seat].contributed : 0;
      const cashOut = r.cashOut ?? r.leftWith ?? 0;
      const pl = this.players.get(playerId);
      return {
        playerId, name: r.name, isBot: r.isBot, seat, buyIn: r.buyIn, rebuys: r.rebuys, cashOut, stack, net: stack + cashOut - r.buyIn,
        hands: r.hands, handsWon: r.handsWon, place: r.place, rtt: pl && pl.clients.size ? pl.rtt : undefined,
      };
    });
    ledger.sort((a, b) => b.net - a.net);
    const last = this.recorder.records[this.recorder.records.length - 1];
    const c = this.table.config;
    const levels = c.blindLevels ?? [];
    const mode = c.blindMode ?? "fixed";
    const order = mode === "players" ? [...levels].sort((a, b) => b.at - a.at) : [...levels].sort((a, b) => a.at - b.at);
    const next = mode === "fixed" ? null : order[this.blindLevel + 1] ?? null;
    return {
      roomId: this.id, hostId: this.hostId, running: this.running, createdAt: this.createdAt, lastHandNo: last?.handNo ?? 0, ledger,
      pendingConfig: this.pendingConfig,
      blinds: { mode, level: this.blindLevel, next, startedAt: this.startedAt, minPlayers: Number.isFinite(this.minPlayers) ? this.minPlayers : 0 },
      spectators: [...this.players.values()].filter((p) => p.seat < 0 && p.clients.size > 0).map((p) => p.name),
      champion: this.champion,
      squid: this.squid && this.table.config.squid ? { round: this.squid.round, pending: this.squid.pending, remaining: this.squid.remaining, counts: { ...this.squid.counts } } : null,
      locked: !!this.password,
      paused: this.pausedAt,
      botStats: this.botStats.byKind(),
      between: this.readyPhase() ? {
        deadline: this.nextHandAt,
        ready: this.readySeats().filter((i) => this.ready.has(this.table.seats[i].playerId!)),
        waiting: this.readySeats().filter((i) => !this.ready.has(this.table.seats[i].playerId!)),
      } : null,
    };
  }

  history(p: Player, limit = 50, since?: number): HandRecord[] {
    return historyFor(this.recorder.records, p.playerId, Math.min(200, Math.max(1, limit)), since);
  }

  addBot(by: Player, seat: number, profileId: string): string | null {
    if (by.playerId !== this.hostId) return "not_host";
    const s = this.table.seats[seat];
    const kind = botKind(profileId);
    if (!s || s.playerId !== null) return "seat_taken";
    if (!kind) return "bad_profile";
    const id = `bot:${seat}:${Date.now()}`;
    // plain style name; a second one of the same name at this table gets a letter (激进 B)
    const base = botKindName(kind);
    const taken = new Set(this.table.seats.map((x) => x.name));
    let name = base;
    for (let k = 1; taken.has(name) && k < 26; k++) name = `${base} ${String.fromCharCode(65 + k)}`;
    Object.assign(s, emptySeat(), { playerId: id, name, stack: this.table.config.startingStack, isBot: true, profile: kind.id, connected: true });
    this.ledgerRow(id, name, true);
    this.addBuyIn(id, this.table.config.startingStack, false);
    this.commit();
    return null;
  }

  removeBot(by: Player, seat: number): string | null {
    if (by.playerId !== this.hostId) return "not_host";
    const s = this.table.seats[seat];
    if (!s?.isBot) return "not_bot";
    if (s.inHand && isHandActive(this.table)) return "in_hand";
    const row = this.ledger.get(s.playerId!);
    if (row) row.cashOut = (row.cashOut ?? row.leftWith ?? 0) + s.stack; // result stays on the scoreboard
    this.table.seats[seat] = emptySeat();
    this.commit();
    return null;
  }

  // ------------------------------------------------------------ pre-actions, stand up, settings
  setPreAction(p: Player, mode: PreAction | null): string | null {
    if (p.seat < 0) return "not_seated";
    if (mode === null) this.preActions.delete(p.seat);
    else this.preActions.set(p.seat, { mode, hand: this.table.handNo });
    this.commit(); // may fire immediately if it is already this seat's turn
    return null;
  }

  stand(p: Player): string | null {
    if (p.seat < 0) return "not_seated";
    const s = this.table.seats[p.seat];
    if (s.inHand && isHandActive(this.table)) { this.standPending.add(p.playerId); this.commit(); return null; }
    this.doStand(p);
    this.commit();
    return null;
  }

  /** once the hand is over: show one or both of your cards, or (any seated player) both cards of a bot dealt in */
  show(p: Player, which?: number[], seat?: number): string | null {
    if (p.seat < 0) return "not_seated";
    const target = seat ?? p.seat;
    if (target !== p.seat && !this.table.seats[target]?.isBot) return "not_bot";
    const cards = target === p.seat ? which ?? [0, 1] : [0, 1];
    if (!showCards(this.table, target, cards)) return "cannot_show";
    this.recorder.markShown(this.table.handNo, target, cards);
    this.extendPause();
    this.commit();
    return null;
  }

  /** after an uncontested win anyone seated may reveal the rest of the board, once per hand */
  rabbit(p: Player): string | null {
    if (p.seat < 0) return "not_seated";
    if (this.table.config.allowRabbit === false) return "not_allowed";
    if (!rabbitHunt(this.table)) return "cannot_rabbit";
    this.extendPause();
    this.commit();
    return null;
  }

  /** someone is still looking at the finished hand (showing cards / rabbit hunt): give it a moment */
  private extendPause() {
    if (this.table.street === "showdown") this.nextHandAt = Math.max(this.nextHandAt, Date.now() + 2500);
  }

  /** top up by a chosen amount (cash games only, between hands, within the max buy-in) */
  buyIn(p: Player, amount: number): string | null {
    if (p.seat < 0) return "not_seated";
    const c = this.table.config;
    if (c.format === "elimination") return "not_allowed";
    const s = this.table.seats[p.seat];
    if (s.inHand && isHandActive(this.table)) return "in_hand";
    if (amount < c.bb) return "too_small";
    if (s.stack + amount > (c.maxBuyIn ?? Number.POSITIVE_INFINITY)) return "over_max";
    s.stack += amount;
    this.addBuyIn(p.playerId, amount, true);
    this.commit();
    return null;
  }

  /** run-it-twice vote: only connected human contenders vote; unanimous decides, otherwise once */
  voteRit(p: Player, n: number): string | null {
    const r = this.rit;
    if (!r || !r.voters.includes(p.seat)) return "no_vote";
    if (n < 1 || n > r.max) return "bad_vote";
    r.votes.set(p.seat, n);
    this.commit();
    return null;
  }

  private resolveRit() {
    const t = this.table;
    if (!t.runoutPending) { this.rit = null; return; }
    const r = this.rit;
    const vals = r ? r.voters.map((s) => r.votes.get(s) ?? 1) : [1];
    const n = vals.every((x) => x === vals[0]) ? vals[0] : 1;
    this.rit = null;
    const ev = runout(t, n);
    this.track(ev);
    this.pending.push(...ev);
    this.commit();
  }

  /** squid side game after each hand: award hanging squids, settle the round when it ends */
  private squidSettle(result: HandResult) {
    const sq = this.squid!;
    const t = this.table;
    const seat = mainPotUniqueWinner(result);
    const winnerId = seat === null ? null : t.seats[seat]?.playerId ?? null;
    const stackOf = (id: string) => t.seats.find((s) => s.playerId === id)?.stack ?? 0;
    const name = (id: string) => t.seats.find((s) => s.playerId === id)?.name ?? this.ledger.get(id)?.name ?? "?";
    const { awarded, over, transfers } = squidAfterHand(sq, winnerId, t.config.squidBase ?? t.config.bb, stackOf);
    if (awarded) this.sysChat(`🦑 ${name(awarded.to)} 拿到 ${awarded.n} 只鱿鱼（共 ${sq.counts[awarded.to]}）`);
    if (over) {
      for (const tr of transfers) {
        const from = t.seats.find((s) => s.playerId === tr.from);
        const to = t.seats.find((s) => s.playerId === tr.to);
        if (!from || !to) continue;
        from.stack -= tr.amount; to.stack += tr.amount;
        this.sysChat(`🦑 结算：${name(tr.from)} → ${name(tr.to)} ${tr.amount}`);
      }
      this.sysChat(`🦑 第 ${sq.round} 轮鱿鱼结束`);
      this.squid = null; // the next hand starts a new round with whoever is dealt in
    }
  }

  /** chat line from the table itself (blind ups, eliminations, champion) */
  private sysChat(text: string) {
    const line = { from: "系统", seat: -1, text, at: Date.now() };
    this.chatLog.push(line);
    if (this.chatLog.length > 100) this.chatLog.shift();
    this.sendFx({ t: "chat", ...line });
  }

  /** undo a pending stand-up before the hand ends */
  /** undo a completed stand-up: back to the same seat (or any free one) with the same chips, cash-out reversed */
  unstand(p: Player): string | null {
    if (p.seat >= 0) return "already_seated";
    const rec = this.undoableStand(p);
    if (!rec) return "nothing_to_undo";
    const seats = this.table.seats;
    const seat = !seats[rec.seat]?.playerId ? rec.seat : seats.findIndex((s) => !s.playerId);
    if (seat < 0) return "table_full";
    const row = this.ledger.get(p.playerId);
    if (row) row.cashOut = Math.max(0, (row.cashOut ?? 0) - rec.stack);
    this.lastStand.delete(p.playerId);
    this.seatPlayer(p, seat, rec.stack);
    this.commit();
    return null;
  }

  private undoableStand(p: Player) {
    const rec = this.lastStand.get(p.playerId);
    if (!rec) return null;
    if (Date.now() - rec.at > STAND_UNDO_MS) { this.lastStand.delete(p.playerId); return null; }
    return rec;
  }

  cancelStand(p: Player): string | null {
    this.standPending.delete(p.playerId);
    this.commit();
    return null;
  }

  private doStand(p: Player) {
    if (p.seat < 0) return;
    const s = this.table.seats[p.seat];
    const row = this.ledger.get(p.playerId);
    if (row) row.cashOut = (row.cashOut ?? row.leftWith ?? 0) + s.stack; // buy-out
    this.lastStand.set(p.playerId, { seat: p.seat, stack: s.stack, at: Date.now() });
    this.preActions.delete(p.seat);
    this.autoAway.delete(p.seat);
    this.table.seats[p.seat] = emptySeat();
    p.seat = -1;
    this.standPending.delete(p.playerId);
  }

  configure(by: Player, cfg: TableSettings | null): string | null {
    if (by.playerId !== this.hostId) return "not_host";
    this.pendingConfig = cfg; // null = withdraw queued settings
    if (cfg && !isHandActive(this.table)) this.applyConfig();
    this.commit();
    return null;
  }

  private applyConfig() {
    const c = this.pendingConfig;
    if (!c) return;
    if (c.blindMode !== undefined || c.blindLevels !== undefined) this.blindLevel = -1; // new schedule starts over
    Object.assign(this.table.config, c);
    this.timing.actionTimeoutMs = c.actionTimeoutMs;
    this.pendingConfig = null;
  }

  /** what this player sees: the shared projection + their own queued choices */
  viewOf(p: Player) {
    const view = viewFor(this.table, p.seat);
    view.rit = this.rit ? { deadline: this.rit.deadline, max: this.rit.max, votes: Object.fromEntries(this.rit.votes), voters: this.rit.voters } : null;
    const pa = this.preActions.get(p.seat);
    view.preAction = pa && pa.hand === this.table.handNo ? pa.mode : null;
    const g = this.preGrace;
    view.preActionAt = g && g.seat === p.seat && g.seq === this.table.turnSeq ? g.at : null;
    view.standPending = this.standPending.has(p.playerId);
    view.standUndo = p.seat < 0 ? this.undoableStand(p)?.stack ?? null : null;
    return view;
  }

  // ------------------------------------------------------------ chat (ephemeral, rate limited, kept in a short backlog)
  chatLog: { from: string; seat: number; text: string; at: number }[] = [];

  chat(p: Player, text: string): string | null {
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
    if (!clean) return null;
    if (!this.takeToken("chat:" + p.playerId)) return null;
    const line = { from: p.name, seat: p.seat, text: clean, at: Date.now() };
    this.chatLog.push(line);
    if (this.chatLog.length > 100) this.chatLog.shift();
    this.sendFx({ t: "chat", ...line });
    return null;
  }

  // ------------------------------------------------------------ emotes / props (ephemeral, not versioned)
  private buckets = new Map<string, { tokens: number; at: number }>();

  /** token bucket per sender: bursts allowed ("连续扔"), sustained spam is dropped silently */
  private takeToken(id: string): boolean {
    const now = Date.now();
    const b = this.buckets.get(id) ?? { tokens: FX_RATE.capacity, at: now };
    b.tokens = Math.min(FX_RATE.capacity, b.tokens + ((now - b.at) / 1000) * FX_RATE.refillPerSec);
    b.at = now;
    this.buckets.set(id, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  private sendFx(msg: ServerMsg) {
    for (const p of this.players.values()) for (const c of p.clients) c.send(msg);
  }

  emote(p: Player, id: number): string | null {
    if (p.seat < 0) return "not_seated";
    if (!EMOTES.some((e) => e.id === id)) return "bad_fx";
    if (this.takeToken(p.playerId)) this.sendFx({ t: "fx", kind: "emote", from: p.seat, id });
    return null;
  }

  throwProp(p: Player, target: number, id: number): string | null {
    if (p.seat < 0) return "not_seated";
    if (target === p.seat || !this.table.seats[target]?.playerId) return "bad_target";
    if (!PROPS.some((x) => x.id === id)) return "bad_fx";
    if (!this.takeToken(p.playerId)) return null;
    this.sendFx({ t: "fx", kind: "throw", from: p.seat, to: target, id });
    this.botReact(target, p.seat);
    return null;
  }

  /** bots sometimes answer: throw something back or pull a face */
  private botReact(botSeat: number, from: number) {
    const s = this.table.seats[botSeat];
    if (!s.isBot || Math.random() > 0.3) return;
    const botId = s.playerId!;
    setTimeout(() => {
      const now = this.table.seats[botSeat];
      if (now.playerId !== botId || !this.table.seats[from]?.playerId || !this.takeToken(botId)) return;
      if (Math.random() < 0.55) {
        this.sendFx({ t: "fx", kind: "throw", from: botSeat, to: from, id: PROPS[Math.floor(Math.random() * PROPS.length)].id });
      } else {
        this.sendFx({ t: "fx", kind: "emote", from: botSeat, id: EMOTES[Math.floor(Math.random() * EMOTES.length)].id });
      }
    }, 600 + Math.random() * 900);
  }

  start(by: Player): string | null {
    if (by.playerId !== this.hostId) return "not_host";
    this.running = true;
    if (!this.startedAt) this.startedAt = Date.now();
    this.commit();
    return null;
  }

  // ------------------------------------------------------------ ready check between hands
  /** a seated, connected human who is not sitting out */
  hasActiveHuman(): boolean {
    return this.table.seats.some((s) => {
      if (!s.playerId || s.isBot || s.sittingOut) return false;
      const pl = this.players.get(s.playerId);
      return !!pl && pl.clients.size > 0;
    });
  }

  private readyPhase(): boolean {
    const t = this.table;
    return (t.config.readyTimeoutMs ?? 0) > 0 && this.running && !isHandActive(t) && t.street === "showdown" && this.readyFor === t.handNo;
  }

  /** seats the next hand waits for: seated, connected humans who are not sitting out */
  private readySeats(): number[] {
    return this.table.seats.flatMap((s, i) => {
      if (!s.playerId || s.isBot || s.sittingOut) return [];
      const pl = this.players.get(s.playerId);
      return pl && pl.clients.size > 0 ? [i] : [];
    });
  }

  setReady(p: Player, value: boolean): string | null {
    if (p.seat < 0) return "not_seated";
    if (!this.readyPhase()) return "not_between_hands";
    if (value) this.ready.add(p.playerId); else this.ready.delete(p.playerId);
    this.commit();
    return null;
  }

  setSitOut(p: Player, value: boolean) {
    if (p.seat >= 0) this.table.seats[p.seat].sittingOut = value;
    this.commit();
  }

  // ------------------------------------------------------------ actions
  submit(p: Player, reqId: string, turnSeq: number, action: Action): { ok: boolean; error?: string } {
    const cached = p.acks.get(reqId);
    if (cached) return cached; // idempotent retransmit
    const res = p.seat < 0 ? { ok: false, error: "not_seated" } : this.pausedAt ? { ok: false, error: "paused" } : this.apply(p.seat, action, turnSeq, false);
    p.acks.set(reqId, res);
    if (p.acks.size > ACK_CACHE) p.acks.delete(p.acks.keys().next().value!);
    return res;
  }

  private apply(seat: number, action: Action, turnSeq: number | undefined, auto: boolean): { ok: boolean; error?: string } {
    const r = act(this.table, seat, action, turnSeq, auto);
    if (!r.ok) return { ok: false, error: r.error };
    this.track(r.events);
    this.pending.push(...r.events);
    this.commit();
    return { ok: true };
  }

  private track(events: GameEvent[]) {
    this.recorder.onEvents(this.table, events);
    this.handLog.onEvents(this.table, events);
    for (const e of events) {
      if (e.t === "hand") {
        if (this.table.config.squid && !this.squid) {
          const ids = this.table.seats.flatMap((s) => (s.inHand && s.playerId ? [s.playerId] : []));
          if (ids.length >= 2) this.squid = newSquidRound(1, ids);
        }
        for (const s of this.table.seats) if (s.inHand && s.playerId) { const r = this.ledger.get(s.playerId); if (r) r.hands++; }
      }
      if (e.t === "result" && this.table.config.squid && this.squid) this.squidSettle(e.result);
      if (e.t === "result") {
        this.botStats.onHandEnd(this.table, this.handLog, e.result);
        const streets = events.filter((x) => x.t === "street");
        const step = this.timing.runoutStepMs ?? 0;
        this.runoutPauseMs = !e.result.byFold && streets.length > 0 && step > 0
          ? 700 + streets.length * step + (streets.some((x) => x.t === "street" && x.street === "river") ? 780 : 0)
          : 0;
        for (const seat of new Set(e.result.winners.map((w) => w.seat))) {
          const r = this.ledger.get(this.table.seats[seat].playerId ?? "");
          if (r) r.handsWon++;
        }
      }
    }
  }

  // ------------------------------------------------------------ scheduler
  /** Bump version, broadcast, persist, and (re)arm the single room timer. */
  commit() {
    this.v++;
    this.lastActive = Date.now();
    this.schedule(); // may set actionDeadline: must happen BEFORE the snapshot goes out
    this.broadcast();
    this.onChange();
  }

  private broadcast() {
    const events = this.pending;
    this.pending = [];
    const room = this.roomInfo();
    const serverTime = Date.now();
    for (const p of this.players.values()) {
      if (!p.clients.size) continue;
      const msg: ServerMsg = { t: "state", v: this.v, serverTime, view: this.viewOf(p), events, room };
      for (const c of p.clients) c.send(msg);
    }
  }

  /** latest state for one player (used on attach / resume) */
  stateFor(p: Player): ServerMsg {
    return {
      t: "state", v: this.v, serverTime: Date.now(), view: this.viewOf(p), events: [], room: this.roomInfo(),
    };
  }

  /** the only human with a seat (everyone else seated is a bot), or null */
  private soloHuman(): Player | null {
    const humans = this.table.seats.filter((s) => s.playerId && !s.isBot);
    return humans.length === 1 ? this.players.get(humans[0].playerId!) ?? null : null;
  }

  /** pause / resume: allowed only to the one human at a table of bots, like a single-player game */
  setPause(p: Player, value: boolean): string | null {
    if (value) {
      if (this.soloHuman()?.playerId !== p.playerId) return "not_solo";
      if (this.pausedAt) return null;
      this.pausedAt = Date.now();
    } else {
      if (!this.pausedAt) return null;
      this.unpause();
    }
    this.commit();
    return null;
  }

  /** resume: every pending deadline moves on by the time spent paused, so nobody loses clock */
  private unpause() {
    const dt = Date.now() - this.pausedAt;
    this.pausedAt = 0;
    const t = this.table;
    if (t.actionDeadline > 0) t.actionDeadline += dt;
    if (this.nextHandAt) this.nextHandAt += dt;
    if (this.handEndedAt) this.handEndedAt += dt;
    if (this.rit) this.rit.deadline += dt;
    if (this.preGrace) this.preGrace.at += dt;
    if (this.startedAt) this.startedAt += dt; // time-based blind levels don't advance while paused
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pausedAt) {
      if (this.soloHuman()) return; // frozen: nothing is armed until resume
      this.unpause(); // a second human sat down: a shared table cannot stay paused
    }
    const t = this.table;
    if (isHandActive(t) && t.runoutPending) {
      // run-it-N vote window (never resolved synchronously inside commit)
      if (!this.rit) {
        const voters = t.seats.flatMap((s, i) => (s.inHand && !s.folded && !s.isBot && s.connected ? [i] : []));
        this.rit = { deadline: Date.now() + (this.timing.ritVoteMs ?? 0), max: maxRuns(t), votes: new Map(), voters };
      }
      const r = this.rit;
      const done = r.voters.length === 0 || r.votes.size >= r.voters.length || (this.timing.ritVoteMs ?? 0) === 0;
      t.actionDeadline = r.deadline;
      this.arm(done ? 300 : Math.max(0, r.deadline - Date.now()), () => this.resolveRit());
      return;
    }
    if (isHandActive(t)) {
      const seat = t.seats[t.toAct];
      const seq = t.turnSeq;
      if (seat.isBot) {
        t.actionDeadline = 0; // bots have no shot clock (don't leak the previous player's)
        this.deadlineSeq = -1;
        const [a, b] = this.timing.botDelayMs;
        this.arm(a + Math.random() * (b - a), () => this.botAct(seq));
        return;
      }
      // a queued pre-action decides this turn after a short beat (so it reads as a decision, not a glitch)
      const pa = this.preActions.get(t.toAct);
      if (pa && pa.hand === t.handNo) {
        const L = legalActions(t, t.toAct)!;
        const a: Action | null =
          pa.mode === "checkFold" ? (L.canCheck ? { kind: "check" } : { kind: "fold" })
          : pa.mode === "check" ? (L.canCheck ? { kind: "check" } : null) // facing a bet: cancelled, decide manually
          : L.callAmount > 0 ? { kind: "call" } : L.canCheck ? { kind: "check" } : null;
        if (a) {
          // the queued action fires after a short window in which the player can still cancel it
          // (tap the pre-action again) or act by hand; the window shows as the turn clock
          const who = t.toAct;
          if (!this.preGrace || this.preGrace.seq !== seq) this.preGrace = { seat: who, seq, at: Date.now() + PRE_ACTION_GRACE_MS };
          const at = this.preGrace.at;
          t.actionDeadline = at;
          this.arm(Math.max(0, at - Date.now()), () => {
            if (this.table.turnSeq !== seq) return;
            this.preActions.delete(who); // one-shot
            this.preGrace = null;
            this.apply(who, a, seq, false);
          });
          return;
        }
        this.preActions.delete(t.toAct); // not applicable this turn (check-only facing a bet): decide manually
      }
      this.preGrace = null;
      const now = Date.now();
      const budget = seat.connected ? this.timing.actionTimeoutMs : this.timing.disconnectedTimeoutMs;
      // a fresh turn gets a fresh deadline; a disconnect can only shorten an existing one,
      // and reconnect churn never extends it (no stalling the table)
      if (t.actionDeadline <= 0 || this.deadlineSeq !== seq) {
        t.actionDeadline = now + budget;
        this.deadlineSeq = seq;
      } else if (!seat.connected) {
        t.actionDeadline = Math.min(t.actionDeadline, now + budget);
      }
      this.arm(Math.max(0, t.actionDeadline - now), () => this.timeout(seq));
      return;
    }
    t.actionDeadline = 0;
    // count busted players too: they are auto-rebought in nextHand(), otherwise heads-up busts deadlock
    if (!this.running || t.seats.filter((s) => s.playerId && !s.sittingOut).length < 2) return;
    // nobody is actually playing (only bots, or every human away / offline): don't deal into the void.
    // attach / sit-out changes commit() -> schedule() again, so the table resumes on its own.
    if (!this.hasActiveHuman()) return;
    // fixed start time per finished hand, so commits during the pause don't push it back
    const readyMs = t.config.readyTimeoutMs ?? 0;
    if (this.nextHandFor !== t.handNo) {
      this.nextHandFor = t.handNo;
      this.handEndedAt = Date.now();
      const wait = t.street === "showdown" && readyMs > 0;
      if (wait) { this.readyFor = t.handNo; this.ready.clear(); }
      this.nextHandAt = Date.now() + (t.street === "showdown" ? (wait ? readyMs : this.timing.nextHandDelayMs) + this.runoutPauseMs : 300);
    }
    if (this.readyPhase()) {
      // everyone we wait for is ready: go soon, but let the result (and any all-in runout) be seen first
      const seats = this.readySeats();
      if (seats.every((i) => this.ready.has(t.seats[i].playerId!))) {
        const earliest = this.handEndedAt + this.runoutPauseMs + SHOWDOWN_MIN_MS;
        this.nextHandAt = Math.min(this.nextHandAt, Math.max(Date.now() + 400, earliest));
      }
    }
    this.arm(Math.max(0, this.nextHandAt - Date.now()), () => this.nextHand());
  }

  private arm(ms: number, fn: () => void) {
    this.timer = setTimeout(() => { this.timer = null; fn(); }, ms);
  }

  private timeout(seq: number) {
    if (this.table.turnSeq !== seq || !isHandActive(this.table)) return;
    const seat = this.table.toAct;
    const s = this.table.seats[seat];
    this.apply(seat, autoAction(this.table), seq, true);
    // missed a turn while offline: mark away so later hands skip them (seat and chips are kept)
    if (!s.connected && !s.isBot && !s.sittingOut) { s.sittingOut = true; this.autoAway.add(seat); this.commit(); }
  }

  private botAct(seq: number) {
    const t = this.table;
    if (t.turnSeq !== seq || !isHandActive(t)) return;
    const i = t.toAct;
    let action: Action;
    try {
      action = botAction(t, i, this.handLog, this.botStats, (t.handNo * 7919 + t.turnSeq * 104729 + i * 31) >>> 0);
    } catch {
      action = autoAction(t);
    }
    const r = this.apply(i, action, seq, false);
    if (!r.ok) this.apply(i, autoAction(t), seq, true);
  }

  private nextHand() {
    const t = this.table;
    if (isHandActive(t) || !this.running) return;
    // busted humans get a rebuy (prototype); busted bots too
    // between hands: settings, deferred stand-ups, stale pre-actions, blind schedule, eliminations
    this.applyConfig();
    for (const id of [...this.standPending]) { const pl = this.players.get(id); if (pl) this.doStand(pl); else this.standPending.delete(id); }
    this.preActions.clear();
    const c = t.config;
    const busted = t.seats.flatMap((s, i) => (s.playerId && s.stack === 0 ? [i] : []));
    const elimination = c.format === "elimination";
    const out: number[] = [];
    for (const i of busted) {
      const s = t.seats[i];
      const row = this.ledger.get(s.playerId!);
      if (!elimination || (row && row.rebuys < (c.rebuys ?? 0))) {
        s.stack = c.startingStack;
        this.addBuyIn(s.playerId!, c.startingStack, true);
      } else out.push(i);
    }
    if (out.length) {
      // knocked out: places by chips at the start of the hand they busted in (more chips = better place)
      const rec = this.recorder.records[this.recorder.records.length - 1];
      const startOf = (i: number) => rec?.players.find((p) => p.seat === i)?.startStack ?? 0;
      const alive = t.seats.filter((s, i) => s.playerId && !out.includes(i) && s.stack > 0).length;
      out.sort((a, b) => startOf(b) - startOf(a)).forEach((i, k) => {
        const s = t.seats[i];
        const row = this.ledger.get(s.playerId!);
        if (row) row.place = alive + 1 + k;
        this.sysChat(`${s.name} 被淘汰，第 ${alive + 1 + k} 名`);
        const pl = this.players.get(s.playerId!);
        if (pl) { pl.seat = -1; this.preActions.delete(i); }
        this.autoAway.delete(i);
        t.seats[i] = emptySeat();
      });
      if (alive <= 1) {
        const champ = t.seats.find((s) => s.playerId && s.stack > 0);
        if (champ) {
          const row = this.ledger.get(champ.playerId!);
          if (row) row.place = 1;
          this.champion = champ.name;
          this.sysChat(`${champ.name} 夺冠！`);
        }
        this.running = false;
        this.commit();
        return;
      }
    }
    // blind schedule: only ever goes up
    const alive = t.seats.filter((s) => s.playerId && !s.sittingOut && s.stack > 0).length;
    this.minPlayers = Math.min(this.minPlayers, alive);
    const levels = c.blindLevels ?? [];
    if (c.blindMode && c.blindMode !== "fixed" && levels.length) {
      const order = c.blindMode === "players" ? [...levels].sort((a, b) => b.at - a.at) : [...levels].sort((a, b) => a.at - b.at);
      const minutes = (Date.now() - (this.startedAt || Date.now())) / 60000;
      let idx = -1;
      order.forEach((l, k) => { if (c.blindMode === "time" ? l.at <= minutes : l.at >= this.minPlayers) idx = k; });
      if (idx > this.blindLevel) {
        this.blindLevel = idx;
        c.sb = order[idx].sb; c.bb = order[idx].bb;
        this.sysChat(`盲注上涨到 ${c.sb}/${c.bb}`);
      }
    }
    const ev = startHand(t);
    if (!ev) return; // not enough players; the next membership change re-arms via commit()
    this.track(ev);
    this.pending.push(...ev);
    this.commit();
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
  }
}
