// Per-player tendencies counted across hands in one room (observe-level bots read them).
// Every rate is shrunk toward a population mean with a Beta prior (empirical-Bayes style):
//   estimate = (k + m*mu) / (n + m)
// so a player with 5 hands looks almost average, one with 300 hands looks like himself.
import { botKind } from "./botkind.ts";
import { evaluate } from "./evaluator.ts";
import type { HandResult, Table } from "./game.ts";
import type { HandLog } from "./handlog.ts";

export interface StatCounts {
  /** bot kind id when the player is a bot (for "show stats when picking a bot") */
  kind?: string;
  hands: number;
  vpip: number;
  pfr: number;
  /** faced exactly one raise preflop (3-bet chance) / re-raised */
  tbOpp: number;
  tb: number;
  /** faced a postflop bet / folded to it */
  ftbOpp: number;
  ftb: number;
  /** folds a minimum-defence opponent would have made against the same bet sizes (sum of probabilities) */
  ftbExp?: number;
  /** postflop decisions / bets+raises among them */
  postOpp: number;
  postAgg: number;
  sawFlop: number;
  wtsd: number;
  /** showdowns after betting/raising postflop / of those, shown with a weak hand (bluff evidence) */
  aggSd?: number;
  aggSdWeak?: number;
}

export interface Tendencies {
  vpip: number;
  pfr: number;
  threeBet: number;
  foldToBet: number;
  /**
   * postflop continue rate relative to what the bet sizes called for (1 = as expected, <1 folds
   * too much, >1 calls too much); sizing-aware, unlike the raw fold-to-bet rate
   */
  defense: number;
  postAgg: number;
  /** share of postflop aggression that turns out to be a bluff at showdown */
  bluff: number;
}

/** population means (online low/mid stakes ballpark) and prior strength in hands */
export const POPULATION: Tendencies = { vpip: 0.28, pfr: 0.18, threeBet: 0.07, foldToBet: 0.45, defense: 1, postAgg: 0.3, bluff: 0.25 };

/** opponents are modelled to continue this much above the minimum-defence share (botpro.ts uses the same) */
export const DEFEND = 1.3;
/** fold probability a minimum-defence player has against a bet of `facing` into `potBefore` (bet included) */
export const expectedFold = (facing: number, potBefore: number) => 1 - Math.min(0.98, (1 - Math.min(1, facing / Math.max(1, potBefore))) * DEFEND);
const PRIOR_M = 15;

const zero = (): StatCounts => ({ hands: 0, vpip: 0, pfr: 0, tbOpp: 0, tb: 0, ftbOpp: 0, ftb: 0, postOpp: 0, postAgg: 0, sawFlop: 0, wtsd: 0 });
const shrink = (k: number, n: number, mu: number, m = PRIOR_M) => (k + m * mu) / (n + m);

/** weak at showdown: no pair, or a pair below the top board card */
function weakHand(hole: readonly number[], board: readonly number[]): boolean {
  const v = evaluate([...hole, ...board]);
  const cat = v >> 20;
  if (cat === 0) return true;
  if (cat !== 1) return false;
  return ((v >> 16) & 15) < Math.max(...board.map((c) => c >> 2));
}

export class OpponentStats {
  map = new Map<string, StatCounts>();

  /** call once per finished hand, with the table as the result left it */
  onHandEnd(t: Table, log: HandLog, result: HandResult) {
    log.ids.forEach((id, seat) => {
      if (!id) return;
      let c = this.map.get(id);
      if (!c) { c = zero(); this.map.set(id, c); }
      const s = t.seats[seat];
      if (s?.isBot && s.profile) c.kind = botKind(s.profile)?.id ?? s.profile; // old saves hold bare style ids
      c.hands++;
      const mine = log.acts.filter((a) => a.seat === seat);
      const pre = mine.filter((a) => a.street === "preflop");
      if (pre.some((a) => a.kind === "call" || a.kind === "raise")) c.vpip++;
      if (pre.some((a) => a.kind === "raise")) c.pfr++;
      const chance = pre.find((a) => a.raiseNo === 1);
      if (chance) { c.tbOpp++; if (chance.kind === "raise") c.tb++; }
      for (const a of mine) {
        if (a.street === "preflop") continue;
        c.postOpp++;
        if (a.kind === "raise") c.postAgg++;
        if (a.facing > 0) { c.ftbOpp++; c.ftbExp = (c.ftbExp ?? 0) + expectedFold(a.facing, a.potBefore); if (a.kind === "fold") c.ftb++; }
      }
      if (log.sawStreet.flop?.includes(seat)) {
        c.sawFlop++;
        if (!result.byFold && s?.inHand && !s.folded) c.wtsd++;
      }
      if (!result.byFold && result.revealed.includes(seat) && t.board.length === 5 && mine.some((a) => a.street !== "preflop" && a.kind === "raise")) {
        c.aggSd = (c.aggSd ?? 0) + 1;
        if (weakHand(s.hole, t.board)) c.aggSdWeak = (c.aggSdWeak ?? 0) + 1;
      }
    });
  }

  tendencies(id: string | null | undefined): Tendencies {
    const c = id ? this.map.get(id) : undefined;
    if (!c) return POPULATION;
    return {
      vpip: shrink(c.vpip, c.hands, POPULATION.vpip),
      pfr: shrink(c.pfr, c.hands, POPULATION.pfr),
      threeBet: shrink(c.tb, c.tbOpp, POPULATION.threeBet),
      foldToBet: shrink(c.ftb, c.ftbOpp, POPULATION.foldToBet),
      defense: (c.ftbOpp - c.ftb + PRIOR_M) / (c.ftbOpp - (c.ftbExp ?? c.ftbOpp * 0.45) + PRIOR_M),
      postAgg: shrink(c.postAgg, c.postOpp, POPULATION.postAgg),
      bluff: shrink(c.aggSdWeak ?? 0, c.aggSd ?? 0, POPULATION.bluff, 8),
    };
  }

  /** raw rates of every bot kind seen in this room: kind -> hands, VPIP, PFR */
  byKind(): Record<string, { hands: number; vpip: number; pfr: number }> {
    const out: Record<string, { hands: number; vpip: number; pfr: number }> = {};
    for (const c of this.map.values()) {
      if (!c.kind) continue;
      const o = (out[c.kind] ??= { hands: 0, vpip: 0, pfr: 0 });
      o.hands += c.hands; o.vpip += c.vpip; o.pfr += c.pfr;
    }
    for (const o of Object.values(out)) { o.vpip = o.hands ? o.vpip / o.hands : 0; o.pfr = o.hands ? o.pfr / o.hands : 0; }
    return out;
  }

  toJSON(): [string, StatCounts][] { return [...this.map]; }
  static fromJSON(j: [string, StatCounts][] | undefined): OpponentStats {
    const s = new OpponentStats();
    for (const [k, v] of j ?? []) s.map.set(k, v);
    return s;
  }
}
