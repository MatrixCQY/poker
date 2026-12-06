// 5-7 card hold'em evaluator, single pass counting (no C(7,5) enumeration).
// Strength = cat << 20 | k1 << 16 | k2 << 12 | k3 << 8 | k4 << 4 | k5   (ranks 0..12 fit 4 bits)
// Bigger number = better hand, so comparison is plain integer comparison.
import type { Card } from "./cards.ts";

export const Cat = {
  HighCard: 0, Pair: 1, TwoPair: 2, Trips: 3, Straight: 4,
  Flush: 5, FullHouse: 6, Quads: 7, StraightFlush: 8,
} as const;

export const CAT_NAMES = ["高牌", "一对", "两对", "三条", "顺子", "同花", "葫芦", "四条", "同花顺"];

const pack = (cat: number, k1 = 0, k2 = 0, k3 = 0, k4 = 0, k5 = 0): number =>
  (cat << 20) | (k1 << 16) | (k2 << 12) | (k3 << 8) | (k4 << 4) | k5;

const WHEEL = (1 << 12) | 0b1111; // A,2,3,4,5

/** Highest straight top rank in a 13-bit rank mask, or -1. Wheel returns 3 (five-high). */
export function straightHigh(mask: number): number {
  for (let h = 12; h >= 4; h--) {
    const w = 0b11111 << (h - 4);
    if ((mask & w) === w) return h;
  }
  return (mask & WHEEL) === WHEEL ? 3 : -1;
}

/** Top `n` set bits of mask as ranks, descending. */
function topRanks(mask: number, n: number, out: number[] = []): number[] {
  for (let r = 12; r >= 0 && out.length < n; r--) if (mask & (1 << r)) out.push(r);
  return out;
}

export function evaluate(cards: readonly Card[]): number {
  const counts = new Array<number>(13).fill(0);
  const suitMask = [0, 0, 0, 0];
  const suitCnt = [0, 0, 0, 0];
  let rankMask = 0;
  for (const c of cards) {
    const r = c >> 2, s = c & 3;
    counts[r]++;
    suitMask[s] |= 1 << r;
    suitCnt[s]++;
    rankMask |= 1 << r;
  }

  let flushSuit = -1;
  for (let s = 0; s < 4; s++) if (suitCnt[s] >= 5) flushSuit = s;
  if (flushSuit >= 0) {
    const sf = straightHigh(suitMask[flushSuit]);
    if (sf >= 0) return pack(Cat.StraightFlush, sf);
  }

  let quad = -1, trip = -1, trip2 = -1, pair = -1, pair2 = -1;
  for (let r = 12; r >= 0; r--) {
    const n = counts[r];
    if (n === 4 && quad < 0) quad = r;
    else if (n === 3) { if (trip < 0) trip = r; else if (trip2 < 0) trip2 = r; }
    else if (n === 2) { if (pair < 0) pair = r; else if (pair2 < 0) pair2 = r; }
  }

  if (quad >= 0) {
    const k = topRanks(rankMask & ~(1 << quad), 1);
    return pack(Cat.Quads, quad, k[0]);
  }
  if (trip >= 0) {
    const fhPair = Math.max(trip2, pair);
    if (fhPair >= 0) return pack(Cat.FullHouse, trip, fhPair);
  }
  if (flushSuit >= 0) {
    const k = topRanks(suitMask[flushSuit], 5);
    return pack(Cat.Flush, k[0], k[1], k[2], k[3], k[4]);
  }
  const st = straightHigh(rankMask);
  if (st >= 0) return pack(Cat.Straight, st);
  if (trip >= 0) {
    const k = topRanks(rankMask & ~(1 << trip), 2);
    return pack(Cat.Trips, trip, k[0], k[1]);
  }
  if (pair >= 0 && pair2 >= 0) {
    const k = topRanks(rankMask & ~(1 << pair) & ~(1 << pair2), 1);
    return pack(Cat.TwoPair, pair, pair2, k[0]);
  }
  if (pair >= 0) {
    const k = topRanks(rankMask & ~(1 << pair), 3);
    return pack(Cat.Pair, pair, k[0], k[1], k[2]);
  }
  const k = topRanks(rankMask, 5);
  return pack(Cat.HighCard, k[0], k[1], k[2], k[3], k[4]);
}

export const categoryOf = (strength: number): number => strength >> 20;
export const handName = (strength: number): string => CAT_NAMES[strength >> 20];

/** The five cards that make the best hand (for showdown highlighting). C(n,5) <= 21: showdown only. */
export function bestFive(cards: readonly Card[]): Card[] {
  if (cards.length <= 5) return [...cards];
  let best = -1;
  let pick: Card[] = [];
  const n = cards.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++)
    for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
      const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
      const v = evaluate(five);
      if (v > best) { best = v; pick = five; }
    }
  return pick;
}
