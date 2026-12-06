// Regressions for bugs found by the feature-gap audit (docs/feature_gap.md).
import { expect, it } from "vitest";
import { HandRecorder, act, createTable, legalActions, parseClientMsg, startHand, type Table } from "../src/index.ts";

function table(stacks: number[], bb = 10): Table {
  const t = createTable({ seats: stacks.length, sb: bb / 2, bb, startingStack: 1000, actionTimeoutMs: 1 });
  stacks.forEach((s, i) => Object.assign(t.seats[i], { playerId: `p${i}`, name: `p${i}`, stack: s }));
  return t;
}
const fixed = () => (n: number) => n - 1; // deterministic deck

it("rejects unknown action kinds instead of skipping the player", () => {
  const t = table([1000, 1000, 1000]);
  startHand(t, fixed());
  const who = t.toAct;
  // @ts-expect-error deliberately invalid
  expect(act(t, who, { kind: "bogus" })).toEqual({ ok: false, error: "invalid_action" });
  expect(t.toAct).toBe(who);
  expect(parseClientMsg({ t: "act", reqId: "x", turnSeq: 1, action: { kind: "bogus" } })).toBeNull();
  expect(parseClientMsg({ t: "act", reqId: "x", turnSeq: 1, action: { kind: "raise", to: 1.5 } })).toBeNull();
  expect(parseClientMsg({ t: "sit", seat: 99 })).toBeNull();
  expect(parseClientMsg({ t: "hello", name: "x".repeat(500) })).toBeNull();
  expect(parseClientMsg({ t: "act", reqId: "x", turnSeq: 1, action: { kind: "call" } })).toEqual({ t: "act", reqId: "x", turnSeq: 1, action: { kind: "call" } });
});

it("several short all-ins that add up to a full raise re-open the action (TDA 44)", () => {
  // 4 players; button=0, sb=1, bb=2, UTG=3. Make it a postflop spot by playing preflop out first.
  const t = table([2000, 2000, 2000, 2000]);
  startHand(t, fixed());
  // everyone calls preflop, BB checks
  while (t.street === "preflop") {
    const L = legalActions(t, t.toAct)!;
    act(t, t.toAct, L.canCheck ? { kind: "check" } : { kind: "call" });
  }
  expect(t.street).toBe("flop");
  const order: number[] = [];
  // first to act bets 100 (full bet, min raise becomes 100)
  const a = t.toAct; order.push(a);
  act(t, a, { kind: "raise", to: 100 });
  // next two are short: all-in to 150, then all-in to 210
  const b = t.toAct; t.seats[b].stack = 150; act(t, b, { kind: "raise", to: 150 });
  expect(t.seats[b].allIn).toBe(true);
  const c = t.toAct; t.seats[c].stack = 210; act(t, c, { kind: "raise", to: 210 });
  expect(t.seats[c].allIn).toBe(true);
  // last player calls; back to the original bettor who now faces +110 >= 100 -> may raise again
  const d = t.toAct; act(t, d, { kind: "call" });
  expect(t.toAct).toBe(a);
  expect(legalActions(t, a)!.callAmount).toBe(110);
  expect(legalActions(t, a)!.canRaise).toBe(true);
});

it("a single short all-in still does NOT re-open the action", () => {
  const t = table([2000, 2000, 2000]);
  startHand(t, fixed());
  while (t.street === "preflop") {
    const L = legalActions(t, t.toAct)!;
    act(t, t.toAct, L.canCheck ? { kind: "check" } : { kind: "call" });
  }
  const a = t.toAct;
  act(t, a, { kind: "raise", to: 100 });
  const b = t.toAct; t.seats[b].stack = 150; act(t, b, { kind: "raise", to: 150 });
  const c = t.toAct; act(t, c, { kind: "call" });
  expect(t.toAct).toBe(a);
  expect(legalActions(t, a)!.canRaise).toBe(false);
});

it("going from 3-handed to heads-up never makes the last big blind post it again (TDA 33)", () => {
  const t = table([1000, 1000, 1000]);
  startHand(t, fixed()); // dealer 0, sb 1, bb 2
  expect(t.lastBigBlind).toBe(2);
  // end the hand: everyone folds to the BB
  while (t.street !== "showdown") act(t, t.toAct, legalActions(t, t.toAct)!.canCheck ? { kind: "check" } : { kind: "fold" });
  // seat 0 (the button) leaves -> heads-up between 1 and 2
  t.seats[0].playerId = null; t.seats[0].stack = 0;
  startHand(t, fixed());
  const bb = t.lastBigBlind;
  expect(bb).not.toBe(2);
  expect(t.dealer).toBe(2); // last hand's BB gets the button (= SB heads-up)
});

it("hand record is correct when the hand settles inside startHand (both all-in from the blinds)", () => {
  const t = table([5, 10]); // SB 5 and BB 10: both all-in posting blinds
  const rec = new HandRecorder();
  rec.onEvents(t, startHand(t, fixed())!);
  expect(t.street).toBe("showdown");
  const hr = rec.records[0];
  expect(hr.players.map((p) => p.startStack).sort((x, y) => x - y)).toEqual([5, 10]);
  expect(hr.players.reduce((s, p) => s + p.net, 0)).toBe(0);
  for (const p of hr.players) {
    expect(p.net).toBe(p.endStack - p.startStack);
    expect(p.startStack - p.invested + p.won).toBe(p.endStack);
  }
});
