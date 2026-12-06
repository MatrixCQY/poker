// Prototype bot: Monte-Carlo equity vs action-weighted ranges -> per-candidate chip EV with a
// fold-equity model -> category-normalised softmax mix with personality multipliers.
// Simplified port of the architecture recovered in poker_re/notes/AI_REPORT.md
// (no response tree / model-risk penalty yet).
import type { Card } from "./cards.ts";
import { evaluate } from "./evaluator.ts";
import type { Action, Legal, Street } from "./game.ts";

export interface BotProfile {
  id: string;
  name: string;
  openingWidth: number;
  aggression: number;
  bluff: number;
  largeBet: number;
  defense: number;
}

// parameter values taken from the reverse-engineered BotProfiles (see poker_re/notes/bot_profiles.md)
export const PROFILES: Record<string, BotProfile> = {
  "tight-aggressive": { id: "tight-aggressive", name: "稳健", openingWidth: -0.07, aggression: 0.85, bluff: 0.7, largeBet: 0.85, defense: 0.85 },
  "tight-passive": { id: "tight-passive", name: "保守", openingWidth: -0.08, aggression: 0.65, bluff: 0.25, largeBet: 0.8, defense: 1.15 },
  "loose-aggressive": { id: "loose-aggressive", name: "激进", openingWidth: 0.07, aggression: 1.2, bluff: 1.3, largeBet: 1.2, defense: 1.12 },
  balanced: { id: "balanced", name: "均衡", openingWidth: 0, aggression: 1, bluff: 1, largeBet: 1, defense: 1 },
  adaptive: { id: "adaptive", name: "观察", openingWidth: 0.02, aggression: 1.03, bluff: 1.05, largeBet: 0.95, defense: 1.04 },
};

/** xorshift32 in [0,1); bots don't need crypto randomness, they need speed + reproducibility */
export function makeRng(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 0x1_0000_0000; };
}

/** Chen formula (Bill Chen), normalised to ~[0,1]. */
export function preflopScore(hole: readonly Card[]): number {
  const [a, b] = hole;
  const ra = a >> 2, rb = b >> 2;
  const hi = Math.max(ra, rb), lo = Math.min(ra, rb);
  const val = (r: number) => (r === 12 ? 10 : r === 11 ? 8 : r === 10 ? 7 : r === 9 ? 6 : (r + 2) / 2);
  let s = val(hi);
  if (hi === lo) s = Math.max(5, s * 2);
  if ((a & 3) === (b & 3)) s += 2;
  const gap = hi - lo - 1;
  if (hi !== lo) {
    s -= gap <= 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
    if (gap <= 1 && hi < 10) s += 1;
  }
  return Math.min(1, Math.max(0, (Math.ceil(s) + 1) / 21));
}

export interface OpponentInfo {
  /** strongest voluntary action this hand: 0 none/check, 1 call, 2 bet/raise */
  aggression: 0 | 1 | 2;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

function rangeWeight(hole: readonly Card[], o: OpponentInfo): number {
  if (o.aggression === 0) return 1;
  const thr = o.aggression === 2 ? 0.55 : 0.38;
  return 0.04 + 0.96 * sigmoid((preflopScore(hole) - thr) / 0.06);
}

/** Hero equity vs opponents drawn from action-weighted ranges (rejection sampling). */
export function equity(hole: readonly Card[], board: readonly Card[], opps: readonly OpponentInfo[], iters: number, rnd: () => number): number {
  const dead = new Set<number>([...hole, ...board]);
  const live = Array.from({ length: 52 }, (_, i) => i).filter((c) => !dead.has(c));
  let total = 0;
  for (let it = 0; it < iters; it++) {
    const deck = live.slice();
    let top = deck.length;
    const draw = () => { const j = Math.floor(rnd() * top); const c = deck[j]; deck[j] = deck[--top]; deck[top] = c; return c; };
    const oppHands: Card[][] = [];
    for (const o of opps) {
      let h: Card[] = [];
      for (let tries = 0; tries < 12; tries++) {
        const save = top;
        h = [draw(), draw()];
        if (rnd() < rangeWeight(h, o) || tries === 11) break;
        top = save; // put both back (they are still in deck positions top..top+1)
      }
      oppHands.push(h);
    }
    const b = board.slice();
    while (b.length < 5) b.push(draw());
    const me = evaluate([...hole, ...b]);
    let best = me, ties = 1, lost = false;
    for (const h of oppHands) {
      const v = evaluate([...h, ...b]);
      if (v > best) { lost = true; break; }
      if (v === best) ties++;
    }
    if (!lost) total += 1 / ties;
  }
  return total / iters;
}

export interface BotInput {
  hole: Card[];
  board: Card[];
  street: Street;
  pot: number; // all chips committed this hand incl. current street bets
  currentBet: number;
  myStreetBet: number;
  stack: number;
  bb: number;
  legal: Legal;
  opponents: OpponentInfo[]; // contenders other than me
  profile: BotProfile;
  seed: number;
  iters?: number;
  /** softmax temperature multiplier (novice plays looser, more random) */
  tempScale?: number;
}

interface Cand { action: Action; cat: "fold" | "passive" | "raise"; ev: number; w: number }

export function decide(inp: BotInput): Action {
  const rnd = makeRng(inp.seed);
  const { legal: L, profile: P, bb } = inp;
  const nOpp = Math.max(1, inp.opponents.length);
  let eq = equity(inp.hole, inp.board, inp.opponents, inp.iters ?? 600, rnd);
  if (inp.street === "preflop") eq += P.openingWidth * 0.3;

  const realize = inp.street === "river" ? 1 : 0.85;
  const cands: Cand[] = [];
  if (L.canFold) cands.push({ action: { kind: "fold" }, cat: "fold", ev: 0, w: 1 });
  if (L.canCheck) cands.push({ action: { kind: "check" }, cat: "passive", ev: eq * inp.pot * realize, w: 1 });
  if (L.callAmount > 0) {
    const c = L.callAmount;
    cands.push({ action: { kind: "call" }, cat: "passive", ev: eq * realize * (inp.pot + c) - c, w: P.defense });
  }
  if (L.canRaise) {
    const targets = new Set<number>();
    if (inp.street === "preflop") {
      targets.add(inp.currentBet <= bb ? Math.round(2.5 * bb) : 3 * inp.currentBet);
      if (inp.stack + inp.myStreetBet < 25 * bb) targets.add(L.maxRaiseTo);
    } else {
      const potAfterCall = inp.pot + L.callAmount;
      for (const f of [0.5, 0.75, 1]) targets.add(inp.currentBet + Math.round(f * potAfterCall));
      targets.add(L.maxRaiseTo);
    }
    for (const raw of targets) {
      const to = Math.min(L.maxRaiseTo, Math.max(L.minRaiseTo, raw));
      const add = to - inp.myStreetBet; // chips I put in now
      const raiseBy = to - inp.currentBet; // what a caller must add on top
      const ratio = raiseBy / Math.max(bb, inp.pot);
      const foldEach = Math.min(0.85, 0.12 + 0.55 * sigmoid((ratio - 0.55) / 0.3));
      const foldAll = Math.pow(foldEach, nOpp);
      const eqCalled = Math.max(0, eq * 0.82); // callers are stronger than average
      const ev = foldAll * inp.pot + (1 - foldAll) * (eqCalled * (inp.pot + add + raiseBy) - add);
      let w = P.aggression;
      if (eq < 0.45) w *= P.bluff; // bluff / semi-bluff
      if (raiseBy > 0.8 * inp.pot) w *= P.largeBet;
      cands.push({ action: { kind: "raise", to }, cat: "raise", ev, w });
    }
  }
  if (cands.length === 1) return cands[0].action;

  // softmax over EV with a temperature that scales with the pot
  const best = Math.max(...cands.map((c) => c.ev));
  const T = Math.max(0.15 * bb, 0.05 * inp.pot) * (inp.tempScale ?? 1);
  for (const c of cands) c.w *= Math.exp((c.ev - best) / T);
  // category normalisation: many raise sizes must not inflate total raise frequency
  const cats = new Map<string, Cand[]>();
  for (const c of cands) cats.set(c.cat, [...(cats.get(c.cat) ?? []), c]);
  const catMass = [...cats.values()].map((cs) => Math.max(...cs.map((c) => c.w)));
  const Z = catMass.reduce((a, b) => a + b, 0);
  let u = rnd() * Z;
  let k = 0;
  for (const cs of cats.values()) {
    if (u <= catMass[k] || k === cats.size - 1) {
      const inner = cs.reduce((a, c) => a + c.w, 0);
      let v = rnd() * inner;
      for (const c of cs) { if ((v -= c.w) <= 0) return c.action; }
      return cs[cs.length - 1].action;
    }
    u -= catMass[k++];
  }
  return cands[cands.length - 1].action;
}
