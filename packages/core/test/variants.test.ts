// Optional rules that match / exceed the desktop build: run it twice/three times, BB ante,
// multiple big blinds, rabbit hunt, partial show, auto-muck, settings validation.
import { describe, expect, it } from "vitest";
import {
  act, createTable, isHandActive, legalActions, makeRng, maxRuns, rabbitHunt, runout, showCards, startHand,
  totalChips, validateSettings, viewFor, type Action, type Table, type TableConfig,
} from "../src/index.ts";

function table(stacks: number[], extra: Partial<TableConfig> = {}, bb = 10): Table {
  const t = createTable({ seats: stacks.length, sb: bb / 2, bb, startingStack: 1000, actionTimeoutMs: 1, ...extra });
  stacks.forEach((s, i) => Object.assign(t.seats[i], { playerId: `p${i}`, name: `p${i}`, stack: s }));
  return t;
}
const det = (seed: number) => { const r = makeRng(seed); return (n: number) => Math.floor(r() * n); };
const shove = (t: Table) => { while (isHandActive(t) && !t.runoutPending) { const L = legalActions(t, t.toAct)!; act(t, t.toAct, L.canRaise ? { kind: "raise", to: L.maxRaiseTo } : L.callAmount ? { kind: "call" } : { kind: "check" }); } };

describe("run it twice / three times", () => {
  it("pauses for the vote, splits every pot by run, conserves chips, never reuses a card", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const t = table([500, 800, 1200], { ritVote: true });
      const chips = totalChips(t);
      startHand(t, det(seed));
      shove(t);
      expect(t.runoutPending).toBe(true);
      expect(t.toAct).toBe(-1);
      const n = 1 + (seed % 3);
      expect(maxRuns(t)).toBe(3);
      runout(t, n);
      expect(t.street).toBe("showdown");
      expect(totalChips(t)).toBe(chips);
      const r = t.lastResult!;
      const pot = r.pots.reduce((a, p) => a + p.amount, 0);
      expect(r.winners.reduce((a, w) => a + w.amount, 0)).toBe(pot);
      if (n > 1) {
        expect(r.runs).toHaveLength(n);
        for (const run of r.runs!) expect(run.board).toHaveLength(5);
        const used = [...t.seats.flatMap((s) => s.hole), ...r.runs!.flatMap((x) => x.board.slice(0))];
        // boards share nothing beyond what was already on the table (preflop all-in: nothing)
        expect(new Set(used).size).toBe(used.length);
        // each run's winnings add up to that run's share of the pots
        const perRun = r.runs!.map((x) => x.winners.reduce((a, w) => a + w.amount, 0));
        expect(perRun.reduce((a, b) => a + b, 0)).toBe(pot);
      }
    }
  });

  it("without the vote option it runs once immediately (previous behaviour)", () => {
    const t = table([500, 500]);
    startHand(t, det(3));
    shove(t);
    expect(t.street).toBe("showdown");
    expect(t.lastResult!.runs).toBeUndefined();
  });

  it("shows contenders' cards to everyone while the vote is open", () => {
    const t = table([500, 500, 500], { ritVote: true });
    startHand(t, det(4));
    shove(t);
    const v = viewFor(t, -1); // a spectator
    expect(v.runoutPending).toBe(true);
    for (const s of v.seats) if (s.inHand && !s.folded) expect(s.hole?.length).toBe(2);
  });
});

describe("blinds and antes", () => {
  it("BB ante is dead money from the big blind, 3+ players only", () => {
    const t = table([1000, 1000, 1000], { anteBb: 1 });
    const ev = startHand(t, det(5))!;
    const ante = ev.find((e) => e.t === "blind" && e.kind === "ante");
    expect(ante).toBeTruthy();
    const bbSeat = (ante as { seat: number }).seat;
    expect(t.seats[bbSeat].contributed).toBe(20); // 10 BB + 10 ante
    expect(t.seats[bbSeat].streetBet).toBe(10); // the ante is not a live bet
    expect(t.currentBet).toBe(10);
    const hu = table([1000, 1000], { anteBb: 1 });
    expect(startHand(hu, det(5))!.some((e) => e.t === "blind" && e.kind === "ante")).toBe(false);
  });

  it("two big blinds: both post, action starts after the second", () => {
    const t = table([1000, 1000, 1000, 1000], { bigBlindCount: 2 });
    const ev = startHand(t, det(6))!;
    const bbs = ev.filter((e) => e.t === "blind" && e.kind === "bb") as { seat: number }[];
    expect(bbs).toHaveLength(2);
    expect(t.toAct).toBe((bbs[1].seat + 1) % 4);
  });

  it("fuzz: random antes / multiple BBs / run-it-N keep chips conserved and hands terminating", () => {
    const r = makeRng(77);
    for (let h = 0; h < 1500; h++) {
      const n = 2 + Math.floor(r() * 6);
      const t = table(Array.from({ length: n }, () => 5 + Math.floor(r() * 600)), {
        anteBb: Math.floor(r() * 3), bigBlindCount: 1 + Math.floor(r() * 3), ritVote: r() < 0.5, muckLosers: r() < 0.3,
      });
      const chips = totalChips(t);
      startHand(t, det(h + 9));
      let steps = 0;
      while (isHandActive(t)) {
        if (t.runoutPending) { runout(t, 1 + Math.floor(r() * 3)); continue; }
        const L = legalActions(t, t.toAct)!;
        const opts: Action[] = [L.canCheck ? { kind: "check" } : { kind: "call" }];
        if (L.canFold) opts.push({ kind: "fold" });
        if (L.canRaise) opts.push({ kind: "raise", to: L.minRaiseTo }, { kind: "raise", to: L.maxRaiseTo });
        expect(act(t, t.toAct, opts[Math.floor(r() * opts.length)]).ok).toBe(true);
        expect(totalChips(t)).toBe(chips);
        expect(++steps).toBeLessThan(500);
      }
      expect(totalChips(t)).toBe(chips);
    }
  });
});

describe("after the hand", () => {
  it("rabbit hunt reveals the rest of the board without changing the result", () => {
    const t = table([1000, 1000, 1000]);
    startHand(t, det(8));
    while (isHandActive(t)) act(t, t.toAct, legalActions(t, t.toAct)!.canCheck ? { kind: "check" } : { kind: "fold" });
    const before = JSON.stringify(t.lastResult!.winners);
    expect(rabbitHunt(t)).toBe(true);
    expect(t.lastResult!.rabbit).toHaveLength(5);
    expect(JSON.stringify(t.lastResult!.winners)).toBe(before);
    expect(rabbitHunt(t)).toBe(false); // once per hand
  });

  it("a player can show just one card", () => {
    const t = table([1000, 1000]);
    startHand(t, det(9));
    const folder = t.toAct;
    act(t, folder, { kind: "fold" });
    const winner = t.lastResult!.winners[0].seat;
    expect(showCards(t, winner, [1])).toBe(true);
    const seen = viewFor(t, folder).seats[winner].hole!;
    expect(seen[0]).toBeNull();
    expect(seen[1]).toBe(t.seats[winner].hole[1]);
  });

  it("auto-muck hides losing hands at showdown", () => {
    for (let seed = 1; seed < 40; seed++) {
      const t = table([500, 500, 500], { muckLosers: true });
      startHand(t, det(seed));
      shove(t);
      const r = t.lastResult!;
      const winners = new Set(r.winners.map((w) => w.seat));
      for (const i of r.revealed) expect(winners.has(i)).toBe(true);
      for (const i of r.mucked ?? []) {
        expect(viewFor(t, (i + 1) % 3).seats[i].hole === null || (i + 1) % 3 === i).toBe(true);
        expect(r.handNames[i]).toBeUndefined();
      }
    }
  });
});

it("validateSettings rejects bad host input", () => {
  const ok = { sb: 5, bb: 10, startingStack: 1000, actionTimeoutMs: 20000 };
  expect(validateSettings(ok)).toBeNull();
  expect(validateSettings({ ...ok, sb: 20 })).not.toBeNull();
  expect(validateSettings({ ...ok, startingStack: 50 })).not.toBeNull();
  expect(validateSettings({ ...ok, anteBb: 12 })).not.toBeNull();
  expect(validateSettings({ ...ok, rebuys: 4 })).not.toBeNull();
  expect(validateSettings({ ...ok, minBuyIn: 2000 })).not.toBeNull();
  expect(validateSettings({ ...ok, blindMode: "players", blindLevels: [{ at: 1, sb: 5, bb: 10 }] })).not.toBeNull();
  expect(validateSettings({ ...ok, blindMode: "time", blindLevels: [{ at: 0, sb: 5, bb: 10 }, { at: 30, sb: 10, bb: 20 }] })).toBeNull();
});
