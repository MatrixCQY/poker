// One entry point for "a bot is to act": picks the algorithm by the seat's bot kind.
// Used by the server room and by the arena (self-play strength test), so both run the same code.
import { decide } from "./bot.ts";
import { botKind } from "./botkind.ts";
import { decidePro } from "./botpro.ts";
import type { OpponentStats } from "./botstats.ts";
import { type Action, type Table, autoAction, legalActions } from "./game.ts";
import type { HandLog } from "./handlog.ts";

export function botAction(t: Table, seat: number, log: HandLog, stats: OpponentStats | null, seed: number): Action {
  const s = t.seats[seat];
  const legal = legalActions(t, seat);
  if (!legal) return autoAction(t);
  const kind = botKind(s.profile) ?? botKind("normal:balanced")!;
  if (kind.level === "pro" || kind.level === "observe") {
    const a = decidePro(t, seat, log, {
      profile: kind.style, seed,
      tendencies: kind.level === "observe" && stats ? (id) => stats.tendencies(id) : undefined,
    });
    if (a) return a;
  }
  const sameHand = log.handNo === t.handNo;
  return decide({
    hole: s.hole, board: t.board, street: t.street, pot: t.seats.reduce((a, x) => a + x.contributed, 0),
    currentBet: t.currentBet, myStreetBet: s.streetBet, stack: s.stack, bb: t.config.bb, legal,
    opponents: t.seats.flatMap((o, j) => (j !== seat && o.inHand && !o.folded ? [{ aggression: sameHand ? log.aggression(j) : 0 }] : [])),
    profile: kind.style, seed,
    ...(kind.level === "novice" ? { iters: 60, tempScale: 6 } : {}),
  });
}
