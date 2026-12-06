import { expect, it } from "vitest";
import { newSquidRound, squidAfterHand, squidPrice } from "../src/index.ts";

it("price doubles at 3, 5 and 7 squids", () => {
  expect([1, 2, 3, 4, 5, 6, 7, 8].map((h) => squidPrice(h, 10))).toEqual([10, 10, 20, 20, 40, 40, 80, 80]);
});

it("awards hanging squids to the unique main-pot winner, then one per hand; carries over otherwise", () => {
  const s = newSquidRound(1, ["a", "b", "c"]); // 6 squids
  expect(s.remaining).toBe(6);
  expect(s.pending).toBe(2);
  squidAfterHand(s, null, 10, () => 1000); // no unique winner: the 2 stay on the pot
  expect(s.pending).toBe(2);
  squidAfterHand(s, "a", 10, () => 1000);
  expect(s.counts.a).toBe(2);
  expect(s.pending).toBe(1);
  expect(s.remaining).toBe(4);
});

it("settles when only one player has none: zero-sum, never more than the payer has", () => {
  const s = newSquidRound(1, ["a", "b", "c"]);
  squidAfterHand(s, "a", 10, () => 1000); // a: 2
  const stacks: Record<string, number> = { a: 1000, b: 1000, c: 15 };
  const r = squidAfterHand(s, "b", 10, (id) => stacks[id]); // b: 1 -> only c has none -> round over
  expect(r.over).toBe(true);
  const paid = r.transfers.filter((t) => t.from === "c").reduce((x, t) => x + t.amount, 0);
  expect(paid).toBeLessThanOrEqual(15); // capped by c's stack
  const got = r.transfers.reduce((x, t) => x + t.amount, 0);
  expect(got).toBe(paid); // zero-sum: everything c paid went to holders
});
