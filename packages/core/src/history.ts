// Hand history (牌谱) + session ledger (买入 / 补码 / 盈亏), built server-side from game events.
import type { Card } from "./cards.ts";
import type { GameEvent, Street, Table } from "./game.ts";

export interface HandAction {
  street: Street;
  seat: number;
  kind: "sb" | "bb" | "ante" | "fold" | "check" | "call" | "raise" | "refund";
  /** chips added by this action (refund: chips returned) */
  amount: number;
  /** street bet after the action */
  to: number;
  allIn: boolean;
  auto: boolean;
}

export interface HandPlayer {
  seat: number;
  playerId: string;
  name: string;
  isBot: boolean;
  startStack: number;
  endStack: number;
  invested: number;
  won: number;
  net: number;
  folded: boolean;
  /** stored for everyone; stripped by historyFor() unless revealed or own */
  hole: Card[];
  revealed: boolean;
  /** hole card indices shown voluntarily after the hand */
  shown?: number[];
  mucked?: boolean;
  handName: string | null;
}

export interface HandRecord {
  handNo: number;
  startedAt: number;
  endedAt: number;
  dealer: number;
  sb: number;
  bb: number;
  board: Card[];
  /** run it twice / three times: every board (boards[0] === board) */
  boards?: Card[][];
  pot: number;
  byFold: boolean;
  players: HandPlayer[];
  actions: HandAction[];
}

export interface LedgerRow {
  playerId: string;
  name: string;
  isBot: boolean;
  seat: number;
  buyIn: number;
  rebuys: number;
  /** chips taken off the table when standing up (buy-out) */
  cashOut: number;
  stack: number;
  /** stack + cashOut - buyIn */
  net: number;
  hands: number;
  handsWon: number;
  /** elimination: finishing place */
  place?: number;
  /** connection latency reported by the player's client (ms) */
  rtt?: number;
}

export class HandRecorder {
  records: HandRecord[] = [];
  dirtyHands = new Set<number>();
  private cur: HandRecord | null = null;
  private street: Street = "preflop";
  max = 300;

  /** call AFTER the table has been mutated by the events */
  onEvents(t: Table, events: GameEvent[]) {
    for (const e of events) {
      switch (e.t) {
        case "hand":
          this.street = "preflop";
          this.cur = {
            handNo: e.handNo, startedAt: Date.now(), endedAt: 0, dealer: e.dealer, sb: t.config.sb, bb: t.config.bb,
            board: [], pot: 0, byFold: false, actions: [],
            players: t.seats.flatMap((s, i) => s.inHand ? [{
              seat: i, playerId: s.playerId!, name: s.name, isBot: s.isBot,
              // stack before blinds (from the event: the hand may already be settled by now)
              startStack: e.stacks?.[i] ?? s.stack + s.contributed, endStack: 0, invested: 0, won: 0, net: 0,
              folded: false, hole: [...s.hole], revealed: false, handName: null,
            }] : []),
          };
          break;
        case "blind":
          this.push({ street: "preflop", seat: e.seat, kind: e.kind ?? (this.cur?.actions.length ? "bb" : "sb"), amount: e.amount, to: e.kind === "ante" ? 0 : e.amount, allIn: t.seats[e.seat].allIn, auto: false });
          break;
        case "act":
          this.push({ street: this.street, seat: e.seat, kind: e.kind, amount: e.amount, to: e.to, allIn: e.allIn, auto: !!e.auto });
          break;
        case "refund":
          this.push({ street: this.street, seat: e.seat, kind: "refund", amount: e.amount, to: 0, allIn: false, auto: false });
          break;
        case "street":
          this.street = e.street;
          if (this.cur) this.cur.board = [...e.board];
          break;
        case "result": {
          const r = this.cur;
          if (!r) break;
          r.endedAt = Date.now();
          r.byFold = e.result.byFold;
          r.pot = e.result.pots.reduce((a, p) => a + p.amount, 0);
          r.board = [...t.board];
          if (e.result.runs) r.boards = e.result.runs.map((x) => [...x.board]);
          for (const p of r.players) {
            p.won = e.result.winners.filter((w) => w.seat === p.seat).reduce((a, w) => a + w.amount, 0);
            p.endStack = t.seats[p.seat].stack;
            p.net = p.endStack - p.startStack;
            p.invested = p.won - p.net;
            p.folded = t.seats[p.seat].folded;
            p.revealed = e.result.revealed.includes(p.seat);
            if (e.result.mucked?.includes(p.seat)) p.mucked = true;
            p.handName = e.result.handNames[p.seat] ?? null;
          }
          this.records.push(r);
          this.dirtyHands.add(r.handNo);
          if (this.records.length > this.max) {
            const dropped = this.records.shift();
            if (dropped) this.dirtyHands.delete(dropped.handNo);
          }
          this.cur = null;
          break;
        }
      }
    }
  }

  /** a player showed cards after the hand ended: make them visible in that hand's record too */
  markShown(handNo: number, seat: number, which: number[]) {
    const r = this.records.find((x) => x.handNo === handNo);
    const p = r?.players.find((x) => x.seat === seat);
    if (p) {
      p.shown = [...new Set([...(p.shown ?? []), ...which])].sort();
      this.dirtyHands.add(handNo);
    }
  }

  /** persistence: includes the in-progress hand so a restart mid-hand keeps its record */
  toJSON() { return { records: this.records, cur: this.cur, street: this.street }; }
  static fromJSON(d: { records: HandRecord[]; cur: HandRecord | null; street: Street } | undefined): HandRecorder {
    const r = new HandRecorder();
    if (d) { r.records = d.records; r.cur = d.cur; r.street = d.street; }
    return r;
  }

  private push(a: HandAction) {
    this.cur?.actions.push(a);
  }
}

/** What `viewerId` may see: own hole cards always, others only if shown down. Newest first. */
export function historyFor(records: readonly HandRecord[], viewerId: string | null, limit = 50, sinceHandNo?: number): HandRecord[] {
  const src = sinceHandNo !== undefined ? records.filter((r) => r.handNo > sinceHandNo) : records;
  return src.slice(-limit).reverse().map((r) => ({
    ...r,
    players: r.players.map((p) => ({
      ...p,
      hole: p.revealed || p.playerId === viewerId ? p.hole : p.shown?.length ? p.hole.map((c, k) => (p.shown!.includes(k) ? c : -1)) : [],
    })),
  }));
}
