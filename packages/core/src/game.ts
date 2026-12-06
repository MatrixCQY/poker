// No-limit hold'em table state machine. Pure & deterministic given the deck:
// the server owns the only mutable copy; clients only ever receive projections (view.ts).
import { type Card, freshDeck, shuffle, secureInt } from "./cards.ts";
import { bestFive, evaluate, handName } from "./evaluator.ts";
import { awardPots, buildPots, type Pot } from "./pots.ts";

export type Street = "idle" | "preflop" | "flop" | "turn" | "river" | "showdown";
export type ActionKind = "fold" | "check" | "call" | "raise";
export interface Action { kind: ActionKind; /** total street bet after raising (raise only) */ to?: number }

export interface Seat {
  playerId: string | null;
  name: string;
  stack: number;
  isBot: boolean;
  profile: string | null;
  sittingOut: boolean;
  connected: boolean;
  // ---- per hand ----
  inHand: boolean;
  hole: Card[];
  folded: boolean;
  allIn: boolean;
  streetBet: number;
  contributed: number;
  acted: boolean;
  /** raiseSeq at the time this seat last acted; equal to table.raiseSeq => raise option closed */
  actedAtRaise: number;
  lastAction: string | null;
}

export interface BlindLevel {
  /** time mode: minutes since the game started; players mode: applies once this many (or fewer) remain */
  at: number;
  sb: number;
  bb: number;
}

export interface TableConfig {
  seats: number;
  sb: number;
  bb: number;
  /** default buy-in when sitting down, and the auto top-up amount */
  startingStack: number;
  actionTimeoutMs: number;
  // ---- optional rules (all default to the classic game) ----
  /** big-blind ante in multiples of the BB, paid by the big blind when >= 3 are dealt in; 0 = off */
  anteBb?: number;
  /** consecutive seats posting a full big blind (1 = normal, desktop build allows up to 11) */
  bigBlindCount?: number;
  /** pause before an all-in runout so players can vote to run it once / twice / three times */
  ritVote?: boolean;
  /** losers at showdown keep their cards hidden (TDA 16 style auto-muck) */
  muckLosers?: boolean;
  /** after a hand won uncontested, players may reveal the rest of the board ("rabbit hunt") */
  allowRabbit?: boolean;
  /** allow the client-side hand-strength / equity hint */
  showEquity?: boolean;
  /** cash game top-up limits (manual buy-ins must keep the stack within [min, max]) */
  minBuyIn?: number;
  maxBuyIn?: number;
  /** cash = rebuy freely; elimination = limited rebuys, busted players are knocked out */
  format?: "cash" | "elimination";
  /** elimination: rebuys allowed per player (0..3) */
  rebuys?: number;
  /** blind increases: fixed, by elapsed time, or by players remaining (only ever go up) */
  blindMode?: "fixed" | "time" | "players";
  blindLevels?: BlindLevel[];
  /** squid side game (desktop "KPC Squid") and its base price per squid (default: 1 BB) */
  squid?: boolean;
  squidBase?: number;
  /**
   * between hands, wait until every connected seated player pressed "ready" (bots always are);
   * this is the longest wait before the next hand starts anyway. 0 / undefined = no wait (short fixed pause)
   */
  readyTimeoutMs?: number;
  /** real-money value of 1000 chips (e.g. 25 = "1000 chips is 25 yuan"), shown as $ when players switch to it; 0 / unset = off */
  cashPer1000?: number;
}

/** Everything a host may change (seat count is fixed at creation). */
export type TableSettings = Omit<TableConfig, "seats">;

export interface RunResult {
  board: Card[];
  winners: { seat: number; amount: number; potIndex: number }[];
  handNames: Record<number, string>;
  bestCards: Record<number, Card[]>;
}

export interface HandResult {
  handNo: number;
  pots: Pot[];
  /** total won per seat and pot (summed over all runs) */
  winners: { seat: number; amount: number; potIndex: number }[];
  /** run it twice/three times: one entry per board (absent for a single run) */
  runs?: RunResult[];
  /** rabbit hunt: the rest of the board, for show only (never affects the result) */
  rabbit?: Card[];
  /** contenders who mucked (muckLosers) */
  mucked?: number[];
  /** seats whose cards are revealed (showdown contenders) */
  revealed: number[];
  handNames: Record<number, string>;
  /** best five cards per showdown contender (highlighting) */
  bestCards?: Record<number, Card[]>;
  byFold: boolean;
}

export interface Table {
  config: TableConfig;
  seats: Seat[];
  handNo: number;
  dealer: number;
  street: Street;
  board: Card[];
  deck: Card[];
  toAct: number;
  currentBet: number;
  minRaise: number;
  raiseSeq: number;
  /** bet level after the last full raise this street (short all-ins accumulate against it) */
  fullLevel?: number;
  /** seat that posted the big blind last hand (heads-up transition rule) */
  lastBigBlind?: number;
  /** seats that chose to show cards after the hand: seat -> hole card indices shown */
  shownCards?: Record<number, number[]>;
  /** all-in with cards to come and a vote pending (see runout()) */
  runoutPending?: boolean;
  /** increments every time the turn moves; clients echo it so stale actions are rejected */
  turnSeq: number;
  actionDeadline: number;
  lastResult: HandResult | null;
}

export type GameEvent =
  | { t: "hand"; handNo: number; dealer: number; /** stacks before blinds, per seat */ stacks: number[] }
  | { t: "blind"; seat: number; amount: number; kind?: "sb" | "bb" | "ante" }
  | { t: "runoutPending"; maxRuns: number }
  | { t: "runs"; count: number }
  | { t: "act"; seat: number; kind: ActionKind; amount: number; to: number; allIn: boolean; auto?: boolean }
  | { t: "street"; street: Street; board: Card[] }
  | { t: "refund"; seat: number; amount: number }
  | { t: "result"; result: HandResult };

export type ActError = "hand_not_active" | "not_your_turn" | "stale_turn" | "invalid_action" | "invalid_amount";

export function emptySeat(): Seat {
  return {
    playerId: null, name: "", stack: 0, isBot: false, profile: null, sittingOut: false, connected: false,
    inHand: false, hole: [], folded: false, allIn: false, streetBet: 0, contributed: 0,
    acted: false, actedAtRaise: -1, lastAction: null,
  };
}

export function createTable(config: TableConfig): Table {
  return {
    config, seats: Array.from({ length: config.seats }, emptySeat), handNo: 0, dealer: -1,
    street: "idle", board: [], deck: [], toAct: -1, currentBet: 0, minRaise: config.bb,
    raiseSeq: 0, turnSeq: 0, actionDeadline: 0, lastResult: null,
  };
}

// ---------------------------------------------------------------- helpers
const n = (t: Table) => t.seats.length;

function nextSeat(t: Table, from: number, pred: (s: Seat, i: number) => boolean): number {
  for (let k = 1; k <= n(t); k++) {
    const i = (from + k + n(t)) % n(t);
    if (pred(t.seats[i], i)) return i;
  }
  return -1;
}

export const canPlayNextHand = (s: Seat) => s.playerId !== null && !s.sittingOut && s.stack > 0;
const contesting = (s: Seat) => s.inHand && !s.folded;
const canAct = (s: Seat) => s.inHand && !s.folded && !s.allIn;

export const totalChips = (t: Table) => t.seats.reduce((a, s) => a + s.stack + s.contributed, 0);
export const potTotal = (t: Table) => t.seats.reduce((a, s) => a + s.contributed, 0);
export const isHandActive = (t: Table) => t.street !== "idle" && t.street !== "showdown";

/** Validate host settings (shared by server + client forms). Returns an error message or null. */
export function validateSettings(c: TableSettings): string | null {
  const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
  if (!int(c.bb, 2, 1e9) || !int(c.sb, 1, 1e9) || c.sb > c.bb) return "盲注无效：小盲需 ≥1 且 ≤ 大盲";
  if (!int(c.startingStack, 1, 1e12) || c.startingStack < 10 * c.bb) return "买入至少 10 个大盲";
  if (!int(c.actionTimeoutMs, 5000, 600000)) return "行动时限 5–600 秒";
  if (c.anteBb !== undefined && !int(c.anteBb, 0, 11)) return "前注倍数 0–11";
  if (c.bigBlindCount !== undefined && !int(c.bigBlindCount, 1, 11)) return "大盲个数 1–11";
  if (c.minBuyIn !== undefined && (!int(c.minBuyIn, 1, 1e12) || c.minBuyIn < c.bb)) return "最小买入至少 1 个大盲";
  if (c.maxBuyIn !== undefined && (!int(c.maxBuyIn, 1, 1e12) || c.maxBuyIn < (c.minBuyIn ?? c.bb))) return "最大买入不能小于最小买入";
  if (c.minBuyIn !== undefined && c.startingStack < c.minBuyIn) return "默认买入不能低于最小买入";
  if (c.maxBuyIn !== undefined && c.startingStack > c.maxBuyIn) return "默认买入不能高于最大买入";
  if (c.format !== undefined && c.format !== "cash" && c.format !== "elimination") return "赛制无效";
  if (c.rebuys !== undefined && !int(c.rebuys, 0, 3)) return "重购次数 0–3";
  if (c.blindMode !== undefined && c.blindMode !== "fixed" && c.blindMode !== "time" && c.blindMode !== "players") return "涨盲方式无效";
  if (c.blindLevels !== undefined) {
    if (!Array.isArray(c.blindLevels) || c.blindLevels.length > 30) return "涨盲表最多 30 档";
    for (const l of c.blindLevels) {
      if (!l || !int(l.at, 0, 100000) || !int(l.bb, 2, 1e9) || !int(l.sb, 1, 1e9) || l.sb > l.bb) return "涨盲表中有无效的一档";
    }
    if (c.blindMode === "players" && c.blindLevels.some((l) => l.at < 2 || l.at > 10)) return "按人数涨盲：人数需在 2–10";
  }
  if (c.squidBase !== undefined && !int(c.squidBase, 1, 1e9)) return "鱿鱼单价至少 1";
  if (c.cashPer1000 !== undefined && !(typeof c.cashPer1000 === "number" && Number.isFinite(c.cashPer1000) && c.cashPer1000 >= 0
    && c.cashPer1000 <= 1_000_000 && Math.abs(c.cashPer1000 * 100 - Math.round(c.cashPer1000 * 100)) < 1e-6)) return "现钱换算需为 0–1000000 的数，最多两位小数";
  if (c.readyTimeoutMs !== undefined && !(c.readyTimeoutMs === 0 || int(c.readyTimeoutMs, 5000, 600_000))) return "准备等待需为 0 或 5–600 秒";
  for (const k of ["ritVote", "muckLosers", "allowRabbit", "showEquity", "squid"] as const) {
    if (c[k] !== undefined && typeof c[k] !== "boolean") return `${k} 应为开关`;
  }
  return null;
}

/** seats clockwise starting left of the button (odd-chip / showdown order) */
function orderFromButton(t: Table): number[] {
  return Array.from({ length: n(t) }, (_, k) => (t.dealer + 1 + k) % n(t));
}

// ---------------------------------------------------------------- legal actions
export interface Legal {
  canFold: boolean;
  canCheck: boolean;
  callAmount: number;
  canRaise: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
}

export function legalActions(t: Table, i: number): Legal | null {
  if (!isHandActive(t) || t.toAct !== i) return null;
  const s = t.seats[i];
  const toCall = Math.min(t.currentBet - s.streetBet, s.stack);
  const maxTo = s.streetBet + s.stack;
  const othersCanAct = t.seats.some((o, j) => j !== i && canAct(o));
  const canRaise = maxTo > t.currentBet && s.actedAtRaise !== t.raiseSeq && othersCanAct;
  return {
    canFold: toCall > 0,
    canCheck: toCall === 0,
    callAmount: toCall,
    canRaise,
    minRaiseTo: Math.min(t.currentBet + t.minRaise, maxTo),
    maxRaiseTo: maxTo,
  };
}

// ---------------------------------------------------------------- hand lifecycle
function put(t: Table, i: number, amount: number) {
  const s = t.seats[i];
  const a = Math.min(amount, s.stack);
  s.stack -= a;
  s.streetBet += a;
  s.contributed += a;
  if (s.stack === 0) s.allIn = true;
  return a;
}

export function startHand(t: Table, randInt: (n: number) => number = secureInt): GameEvent[] | null {
  const eligible = t.seats.filter(canPlayNextHand).length;
  if (eligible < 2 || isHandActive(t)) return null;
  for (const s of t.seats) {
    Object.assign(s, {
      inHand: canPlayNextHand(s), hole: [], folded: false, allIn: false, streetBet: 0, contributed: 0,
      acted: false, actedAtRaise: -1, lastAction: null,
    });
  }
  t.handNo++;
  t.dealer = nextSeat(t, t.dealer < 0 ? -1 : t.dealer, (s) => s.inHand);
  const headsUp = eligible === 2;
  // going heads-up must not make the previous big blind post the big blind again (TDA 33):
  // in heads-up the button posts the SB, so hand the button to last hand's BB instead.
  if (headsUp && t.lastBigBlind !== undefined && t.seats[t.lastBigBlind]?.inHand
      && nextSeat(t, t.dealer, (s) => s.inHand) === t.lastBigBlind) {
    t.dealer = t.lastBigBlind;
  }
  t.board = [];
  t.deck = shuffle(freshDeck(), randInt);
  t.lastResult = null;
  t.shownCards = {};
  t.runoutPending = false;
  t.street = "preflop";
  t.currentBet = t.config.bb;
  t.minRaise = t.config.bb;
  t.fullLevel = t.config.bb;
  t.raiseSeq = 1;

  // stacks before blinds: the hand record needs them even if the hand settles inside startHand
  const ev: GameEvent[] = [{ t: "hand", handNo: t.handNo, dealer: t.dealer, stacks: t.seats.map((s) => s.stack) }];
  const sb = headsUp ? t.dealer : nextSeat(t, t.dealer, (s) => s.inHand);
  const bb = nextSeat(t, sb, (s) => s.inHand);
  t.lastBigBlind = bb;
  ev.push({ t: "blind", seat: sb, amount: put(t, sb, t.config.sb), kind: "sb" });
  // one or more consecutive big blinds (never the small blind again)
  const bbCount = headsUp ? 1 : Math.max(1, Math.min(t.config.bigBlindCount ?? 1, eligible - 1));
  const posters = [bb];
  while (posters.length < bbCount) posters.push(nextSeat(t, posters[posters.length - 1], (s) => s.inHand));
  for (const seat of posters) ev.push({ t: "blind", seat, amount: put(t, seat, t.config.bb), kind: "bb" });
  // big-blind ante: dead money from the big blind (BB first, ante from what is left), 3+ players only
  const anteBb = t.config.anteBb ?? 0;
  if (anteBb > 0 && eligible >= 3) {
    const s = t.seats[bb];
    const a = Math.min(s.stack, t.config.bb * anteBb);
    if (a > 0) {
      s.stack -= a; s.contributed += a;
      if (s.stack === 0) s.allIn = true;
      ev.push({ t: "blind", seat: bb, amount: a, kind: "ante" });
    }
  }

  // deal two cards each, one at a time starting left of the button
  for (let r = 0; r < 2; r++) {
    for (const i of orderFromButton(t)) if (t.seats[i].inHand) t.seats[i].hole.push(t.deck.pop()!);
  }
  // first to act = next seat after the (last) big blind that still has a decision
  progress(t, ev, posters[posters.length - 1]);
  return ev;
}

export function act(t: Table, i: number, a: Action, turnSeq?: number, auto = false): { ok: true; events: GameEvent[] } | { ok: false; error: ActError } {
  if (!isHandActive(t)) return { ok: false, error: "hand_not_active" };
  if (t.toAct !== i) return { ok: false, error: "not_your_turn" };
  if (turnSeq !== undefined && turnSeq !== t.turnSeq) return { ok: false, error: "stale_turn" };
  const L = legalActions(t, i)!;
  const s = t.seats[i];
  const ev: GameEvent[] = [];
  const before = s.streetBet;

  switch (a.kind) {
    case "fold":
      if (L.canCheck) return { ok: false, error: "invalid_action" }; // never fold for free
      s.folded = true;
      break;
    case "check":
      if (!L.canCheck) return { ok: false, error: "invalid_action" };
      break;
    case "call":
      if (L.callAmount === 0) return { ok: false, error: "invalid_action" };
      put(t, i, L.callAmount);
      break;
    case "raise": {
      const to = a.to ?? -1;
      if (!L.canRaise) return { ok: false, error: "invalid_action" };
      if (!Number.isInteger(to) || to > L.maxRaiseTo || to <= t.currentBet) return { ok: false, error: "invalid_amount" };
      if (to < L.minRaiseTo && to !== L.maxRaiseTo) return { ok: false, error: "invalid_amount" };
      const inc = to - t.currentBet;
      const full = t.fullLevel ?? 0;
      if (inc >= t.minRaise) {
        // full raise: re-opens action and sets the new minimum raise size
        t.minRaise = inc; t.raiseSeq++; t.fullLevel = to;
      } else if (to - full >= t.minRaise) {
        // several short all-ins that together add up to a full raise also re-open action (TDA 44)
        t.raiseSeq++; t.fullLevel = to;
      }
      t.currentBet = to;
      put(t, i, to - s.streetBet);
      for (const o of t.seats) if (o !== s && canAct(o)) o.acted = false;
      break;
    }
    default:
      return { ok: false, error: "invalid_action" }; // never trust the wire
  }
  s.acted = true;
  s.actedAtRaise = t.raiseSeq;
  s.lastAction = a.kind === "raise" && s.allIn ? "allin" : a.kind;
  ev.push({ t: "act", seat: i, kind: a.kind, amount: s.streetBet - before, to: s.streetBet, allIn: s.allIn, ...(auto ? { auto } : {}) });
  progress(t, ev, i);
  return { ok: true, events: ev };
}

/** Default action when a player times out / is disconnected: check if free, else fold. */
export function autoAction(t: Table): Action {
  const L = legalActions(t, t.toAct);
  return L?.canCheck ? { kind: "check" } : { kind: "fold" };
}

function refundUncalled(t: Table, ev: GameEvent[]) {
  let top = -1, second = 0;
  t.seats.forEach((s, i) => {
    if (!s.inHand) return;
    if (top < 0 || s.streetBet > t.seats[top].streetBet) {
      if (top >= 0) second = Math.max(second, t.seats[top].streetBet);
      top = i;
    } else second = Math.max(second, s.streetBet);
  });
  if (top < 0) return;
  const extra = t.seats[top].streetBet - second;
  if (extra > 0) {
    const s = t.seats[top];
    s.streetBet -= extra; s.contributed -= extra; s.stack += extra;
    if (s.stack > 0) s.allIn = false;
    ev.push({ t: "refund", seat: top, amount: extra });
  }
}

function roundComplete(t: Table): boolean {
  return t.seats.every((s) => !canAct(s) || (s.acted && s.streetBet === t.currentBet));
}

function progress(t: Table, ev: GameEvent[], from: number) {
  if (t.seats.filter(contesting).length === 1) return finishByFold(t, ev);
  if (!roundComplete(t)) {
    t.toAct = nextSeat(t, from, (s) => canAct(s) && (!s.acted || s.streetBet < t.currentBet));
    t.turnSeq++;
    return;
  }
  // betting round over
  refundUncalled(t, ev);
  for (const s of t.seats) { s.streetBet = 0; s.acted = false; s.actedAtRaise = -1; }
  t.currentBet = 0;
  t.minRaise = t.config.bb;
  t.raiseSeq = 0;
  t.fullLevel = 0;
  const bettingPossible = () => t.seats.filter(canAct).length >= 2;
  // all-in with cards to come: optionally stop here and let the table vote how many times to run it
  if (!bettingPossible() && t.board.length < 5 && t.config.ritVote && maxRuns(t) >= 2) {
    t.runoutPending = true;
    t.toAct = -1;
    t.turnSeq++;
    ev.push({ t: "runoutPending", maxRuns: maxRuns(t) });
    return;
  }
  while (t.street !== "river") {
    dealStreet(t, ev);
    if (bettingPossible()) {
      t.toAct = nextSeat(t, t.dealer, canAct);
      t.turnSeq++;
      return;
    }
  }
  showdown(t, ev);
}

/** How many complete boards the remaining deck can still produce (burns included), capped at 3. */
export function maxRuns(t: Table): number {
  const need = t.board.length === 0 ? 8 : t.board.length === 3 ? 4 : t.board.length === 4 ? 2 : 0;
  if (need === 0) return 1;
  return Math.max(1, Math.min(3, Math.floor(t.deck.length / need)));
}

/** Resolve a pending all-in runout: deal the rest of the board `runs` times and split every pot by run. */
export function runout(t: Table, runs: number): GameEvent[] {
  if (!t.runoutPending) return [];
  t.runoutPending = false;
  const ev: GameEvent[] = [];
  const n = Math.max(1, Math.min(maxRuns(t), Math.floor(runs) || 1));
  ev.push({ t: "runs", count: n });
  if (n === 1) {
    while (t.street !== "river") dealStreet(t, ev);
    showdown(t, ev);
    return ev;
  }
  const base = [...t.board];
  const boards: Card[][] = [];
  for (let r = 0; r < n; r++) {
    const b = [...base];
    while (b.length < 5) {
      t.deck.pop(); // burn
      const cnt = b.length === 0 ? 3 : 1;
      for (let k = 0; k < cnt; k++) b.push(t.deck.pop()!);
    }
    boards.push(b);
  }
  // animate the first board street by street; the others arrive with the result
  for (const [street, len] of [["flop", 3], ["turn", 4], ["river", 5]] as const) {
    if (len > base.length) ev.push({ t: "street", street, board: boards[0].slice(0, len) });
  }
  t.board = boards[0];
  t.street = "river";
  showdown(t, ev, boards);
  return ev;
}

/** Rabbit hunt after an uncontested win: reveal what the board would have been (display only). */
export function rabbitHunt(t: Table): boolean {
  const r = t.lastResult;
  if (t.street !== "showdown" || !r || !r.byFold || r.rabbit || t.board.length >= 5) return false;
  const b = [...t.board];
  while (b.length < 5) {
    t.deck.pop();
    const cnt = b.length === 0 ? 3 : 1;
    for (let k = 0; k < cnt; k++) b.push(t.deck.pop()!);
  }
  r.rabbit = b.slice(t.board.length);
  return true;
}

function dealStreet(t: Table, ev: GameEvent[]) {
  const next: Record<string, Street> = { preflop: "flop", flop: "turn", turn: "river" };
  t.street = next[t.street];
  t.deck.pop(); // burn
  const cnt = t.street === "flop" ? 3 : 1;
  for (let k = 0; k < cnt; k++) t.board.push(t.deck.pop()!);
  ev.push({ t: "street", street: t.street, board: [...t.board] });
}

function endHand(t: Table, ev: GameEvent[], result: HandResult) {
  for (const w of result.winners) t.seats[w.seat].stack += w.amount;
  for (const s of t.seats) { s.contributed = 0; s.streetBet = 0; }
  t.street = "showdown";
  t.toAct = -1;
  t.turnSeq++;
  t.lastResult = result;
  ev.push({ t: "result", result });
}

function finishByFold(t: Table, ev: GameEvent[]) {
  refundUncalled(t, ev);
  const winner = t.seats.findIndex(contesting);
  const amount = potTotal(t);
  endHand(t, ev, {
    handNo: t.handNo, pots: [{ amount, eligible: [winner] }], winners: [{ seat: winner, amount, potIndex: 0 }],
    revealed: [], handNames: {}, byFold: true,
  });
}

function showdown(t: Table, ev: GameEvent[], boards: Card[][] = [t.board]) {
  const contrib = t.seats.map((s) => s.contributed);
  const folded = t.seats.map((s) => !contesting(s));
  const pots = buildPots(contrib, folded);
  const R = boards.length;
  const runs: RunResult[] = boards.map((board, r) => {
    const strength = new Map<number, number>();
    const handNames: Record<number, string> = {};
    const bestCards: Record<number, Card[]> = {};
    t.seats.forEach((s, i) => {
      if (!contesting(s)) return;
      const v = evaluate([...s.hole, ...board]);
      strength.set(i, v);
      handNames[i] = handName(v);
      bestCards[i] = bestFive([...s.hole, ...board]);
    });
    // each run plays for its share of every pot; the shares add up exactly (no chip created or lost)
    const share = pots.map((p) => ({ amount: Math.floor((p.amount * (r + 1)) / R) - Math.floor((p.amount * r) / R), eligible: p.eligible }));
    return { board, winners: awardPots(share, (i) => strength.get(i) ?? -1, orderFromButton(t)), handNames, bestCards };
  });
  // merge per-run wins into totals per (seat, pot)
  const total = new Map<string, { seat: number; amount: number; potIndex: number }>();
  for (const run of runs) for (const w of run.winners) {
    const k = `${w.seat}:${w.potIndex}`;
    const cur = total.get(k);
    if (cur) cur.amount += w.amount; else total.set(k, { ...w });
  }
  const winners = [...total.values()].filter((w) => w.amount > 0);
  const contenders = t.seats.flatMap((s, i) => (contesting(s) ? [i] : []));
  const winnerSeats = new Set(winners.map((w) => w.seat));
  const mucked = t.config.muckLosers ? contenders.filter((i) => !winnerSeats.has(i)) : [];
  const revealed = contenders.filter((i) => !mucked.includes(i));
  const first = runs[0];
  endHand(t, ev, {
    handNo: t.handNo, pots, winners, revealed,
    // mucked hands stay private: no hand names / best cards for them
    handNames: Object.fromEntries(Object.entries(first.handNames).filter(([i]) => !mucked.includes(Number(i)))),
    bestCards: Object.fromEntries(Object.entries(first.bestCards).filter(([i]) => !mucked.includes(Number(i)))),
    byFold: false,
    ...(R > 1 ? { runs: runs.map((r) => ({ ...r, handNames: Object.fromEntries(Object.entries(r.handNames).filter(([i]) => !mucked.includes(Number(i)))), bestCards: Object.fromEntries(Object.entries(r.bestCards).filter(([i]) => !mucked.includes(Number(i)))) })) } : {}),
    ...(mucked.length ? { mucked } : {}),
  });
}

/** After a hand, a player who was dealt in may voluntarily show one or both hole cards. */
export function showCards(t: Table, seat: number, which: number[] = [0, 1]): boolean {
  const s = t.seats[seat];
  if (t.street !== "showdown" || !s?.inHand || s.hole.length === 0) return false;
  const idx = which.filter((i) => Number.isInteger(i) && i >= 0 && i < s.hole.length);
  if (!idx.length) return false;
  t.shownCards ??= {};
  t.shownCards[seat] = [...new Set([...(t.shownCards[seat] ?? []), ...idx])].sort();
  return true;
}
