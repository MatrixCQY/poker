export interface Pot {
  amount: number;
  /** seat indices allowed to win this pot */
  eligible: number[];
}

/**
 * Split total contributions into main + side pots.
 * Levels are the distinct contribution amounts of players still contesting (not folded);
 * folded players' chips are dead money that fill the layers they reached.
 */
export function buildPots(contrib: readonly number[], folded: readonly boolean[]): Pot[] {
  const levels = [...new Set(contrib.filter((c, i) => c > 0 && !folded[i]))].sort((a, b) => a - b);
  const pots: Pot[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const c of contrib) amount += Math.min(c, level) - Math.min(c, prev);
    const eligible = contrib.flatMap((c, i) => (!folded[i] && c >= level ? [i] : []));
    const last = pots[pots.length - 1];
    if (last && last.eligible.length === eligible.length && last.eligible.every((e, k) => e === eligible[k])) {
      last.amount += amount;
    } else if (amount > 0) {
      pots.push({ amount, eligible });
    }
    prev = level;
  }
  // dead money above the highest contender level (only possible with odd fold sequences)
  const leftover = contrib.reduce((s, c) => s + Math.max(0, c - prev), 0);
  if (leftover > 0) {
    if (pots.length) pots[pots.length - 1].amount += leftover;
    else pots.push({ amount: leftover, eligible: contrib.flatMap((_, i) => (folded[i] ? [] : [i])) });
  }
  return pots;
}

/**
 * Award each pot to the best eligible strength(s). Odd chips go to the winner closest
 * to the left of the button (`order` = seats in clockwise order starting left of button).
 */
export function awardPots(
  pots: readonly Pot[],
  strength: (seat: number) => number,
  order: readonly number[],
): { seat: number; amount: number; potIndex: number }[] {
  const out: { seat: number; amount: number; potIndex: number }[] = [];
  pots.forEach((pot, potIndex) => {
    let best = -1;
    let winners: number[] = [];
    for (const s of pot.eligible) {
      const v = strength(s);
      if (v > best) { best = v; winners = [s]; } else if (v === best) winners.push(s);
    }
    winners.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const share = Math.floor(pot.amount / winners.length);
    let rem = pot.amount - share * winners.length;
    for (const w of winners) {
      out.push({ seat: w, amount: share + (rem > 0 ? 1 : 0), potIndex });
      if (rem > 0) rem--;
    }
  });
  return out;
}
