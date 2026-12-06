// Public action history of the current hand, rebuilt from GameEvents. Bots read opponents
// from it (they never see hidden cards); the stats tracker reads it when the hand ends.
import type { ActionKind, GameEvent, Street, Table } from "./game.ts";

export interface ActRec {
  seat: number;
  street: Street;
  kind: ActionKind;
  /** street bet after the action */
  to: number;
  /** chips put in by this action */
  amount: number;
  /** chips this seat had to add to call before acting (0 = could check) */
  facing: number;
  /** pot (all chips committed this hand) before the action */
  potBefore: number;
  /** full bets/raises on this street before the action (preflop: raises above the big blind) */
  raiseNo: number;
  /** seats still to act after this one on the street when it acted, among those not folded or all-in */
  behind: number;
}

export class HandLog {
  handNo = -1;
  dealer = -1;
  acts: ActRec[] = [];
  /** playerId per seat at the start of the hand (null = not dealt in) */
  ids: (string | null)[] = [];
  /** seats still contesting when each postflop street began */
  sawStreet: Partial<Record<Street, number[]>> = {};
  private street: Street = "preflop";
  private bets: number[] = [];
  private cur = 0;
  private pot = 0;
  private raises = 0;

  onEvents(t: Table, events: readonly GameEvent[]) {
    for (const e of events) {
      if (e.t === "hand") {
        this.handNo = e.handNo; this.dealer = e.dealer; this.acts = []; this.sawStreet = {};
        this.ids = t.seats.map((s) => (s.inHand ? s.playerId : null));
        this.street = "preflop"; this.bets = t.seats.map(() => 0); this.cur = 0; this.pot = 0; this.raises = 0;
      } else if (e.t === "blind") {
        this.pot += e.amount;
        if (e.kind !== "ante") { this.bets[e.seat] += e.amount; this.cur = Math.max(this.cur, this.bets[e.seat]); }
      } else if (e.t === "act") {
        const behind = this.behindOf(t, e.seat);
        this.acts.push({
          seat: e.seat, street: this.street, kind: e.kind, to: e.to, amount: e.amount,
          facing: Math.max(0, this.cur - this.bets[e.seat]), potBefore: this.pot, raiseNo: this.raises, behind,
        });
        this.pot += e.amount;
        this.bets[e.seat] = e.to;
        if (e.kind === "raise" && e.to > this.cur) { this.cur = e.to; this.raises++; }
      } else if (e.t === "street" && e.street !== "showdown") {
        this.street = e.street; this.bets = t.seats.map(() => 0); this.cur = 0; this.raises = 0;
        this.sawStreet[e.street] = t.seats.flatMap((s, i) => (s.inHand && !s.folded ? [i] : []));
      }
    }
  }

  /** seats after `seat` (clockwise) that have not acted on this street yet and can still act */
  private behindOf(t: Table, seat: number): number {
    const acted = new Set(this.acts.filter((a) => a.street === this.street).map((a) => a.seat));
    let n = 0;
    for (let k = 1; k < t.seats.length; k++) {
      const j = (seat + k) % t.seats.length;
      const s = t.seats[j];
      if (s.inHand && !s.folded && !s.allIn && !acted.has(j)) n++;
    }
    return n;
  }

  /** strongest voluntary action of a seat this hand: 0 none/check, 1 call, 2 bet/raise (the normal bot's input) */
  aggression(seat: number): 0 | 1 | 2 {
    let lv: 0 | 1 | 2 = 0;
    for (const a of this.acts) if (a.seat === seat) lv = Math.max(lv, a.kind === "raise" ? 2 : a.kind === "call" ? 1 : 0) as 0 | 1 | 2;
    return lv;
  }
}
