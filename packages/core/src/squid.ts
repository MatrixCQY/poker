// Squid side game (modelled on the desktop build's KpcSquid* classes):
//  - a round has (participants + 3) squids; each hand hangs min(2, remaining) on the pot,
//    after the first award only 1 per hand; no unique main-pot winner -> the squids carry over;
//  - run-it-twice: only the first board counts;
//  - the round settles when exactly one participant has none, or none are left: every holder collects
//    holding x price(holding) from every participant without a squid (zero-sum).
// Assumption (documented): price starts at `base` (default 1 BB) and doubles at 3, 5 and 7 squids,
// matching the desktop's firstDoubleAt/secondDoubleAt/thirdDoubleAt defaults; the desktop's base value
// lives in a prefab we could not read.
import type { HandResult } from "./game.ts";

export interface SquidState {
  round: number;
  participants: string[]; // playerIds
  counts: Record<string, number>;
  remaining: number;
  pending: number; // hanging on the current pot
  awardedThisRound: boolean;
}

export const SQUID_DOUBLE_AT = [3, 5, 7];
export const squidPrice = (holding: number, base: number) => base * 2 ** SQUID_DOUBLE_AT.filter((x) => holding >= x).length;

export function newSquidRound(round: number, participants: string[]): SquidState {
  const total = participants.length + 3;
  return { round, participants, counts: Object.fromEntries(participants.map((p) => [p, 0])), remaining: total, pending: Math.min(2, total), awardedThisRound: false };
}

/** The unique winner of the main pot (first board when run more than once), or null. */
export function mainPotUniqueWinner(r: HandResult): number | null {
  const winners = r.runs?.length ? r.runs[0].winners : r.winners;
  const seats = [...new Set(winners.filter((w) => w.potIndex === 0 && w.amount > 0).map((w) => w.seat))];
  return seats.length === 1 ? seats[0] : null;
}

/**
 * Apply a finished hand. Returns the award (if any) and, when the round ends, the transfers
 * (from -> to, amount) that the caller applies to stacks.
 */
export function squidAfterHand(s: SquidState, winnerId: string | null, base: number, stackOf: (id: string) => number) {
  let awarded: { to: string; n: number } | null = null;
  if (winnerId && s.participants.includes(winnerId) && s.pending > 0) {
    s.counts[winnerId] = (s.counts[winnerId] ?? 0) + s.pending;
    s.remaining -= s.pending;
    awarded = { to: winnerId, n: s.pending };
    s.awardedThisRound = true;
    s.pending = Math.min(1, s.remaining);
  } else if (!winnerId && s.pending === 0) {
    s.pending = Math.min(s.awardedThisRound ? 1 : 2, s.remaining);
  }
  const zeros = s.participants.filter((p) => (s.counts[p] ?? 0) === 0);
  const over = s.remaining <= 0 || zeros.length <= 1;
  const transfers: { from: string; to: string; amount: number }[] = [];
  if (over && s.participants.length >= 2) {
    const left = new Map(s.participants.map((p) => [p, stackOf(p)]));
    for (const holder of s.participants) {
      const h = s.counts[holder] ?? 0;
      if (h === 0) continue;
      for (const z of zeros) {
        const owed = h * squidPrice(h, base);
        const pay = Math.min(owed, left.get(z) ?? 0); // can't pay more than they have
        if (pay > 0) { transfers.push({ from: z, to: holder, amount: pay }); left.set(z, (left.get(z) ?? 0) - pay); }
      }
    }
  }
  return { awarded, over, transfers };
}
