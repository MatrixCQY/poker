// Hand review (step replay) and personal statistics.
import { describe, expect, it } from "vitest";
import {
  HandRecorder, act, computeStats, createTable, isHandActive, legalActions, makeRng, pct, positions, replaySteps, startHand,
  type Action, type HandAction, type HandRecord,
} from "../src/index.ts";

function playRandom(seed: number, hands: number, cfg: Record<string, unknown> = {}) {
  const r = makeRng(seed);
  const t = createTable({ seats: 6, sb: 5, bb: 10, startingStack: 400, actionTimeoutMs: 1, ...cfg });
  for (let i = 0; i < 6; i++) Object.assign(t.seats[i], { playerId: `p${i}`, name: `p${i}`, stack: 400 });
  const rec = new HandRecorder();
  rec.max = hands;
  for (let h = 0; h < hands; h++) {
    for (const s of t.seats) if (s.stack === 0) s.stack = 400;
    rec.onEvents(t, startHand(t, (k) => Math.floor(r() * k))!);
    while (isHandActive(t)) {
      const L = legalActions(t, t.toAct)!;
      const opts: Action[] = [L.canCheck ? { kind: "check" } : { kind: "call" }];
      if (L.canFold) opts.push({ kind: "fold" });
      if (L.canRaise) opts.push({ kind: "raise", to: L.minRaiseTo }, { kind: "raise", to: L.maxRaiseTo });
      const res = act(t, t.toAct, opts[Math.floor(r() * opts.length)]);
      if (res.ok) rec.onEvents(t, res.events);
    }
  }
  return rec.records;
}

describe("replaySteps", () => {
  for (const [label, cfg] of [["plain", {}], ["with BB ante", { anteBb: 1 }]] as const) {
    it(`conserves chips at every step and ends on the recorded stacks (${label})`, () => {
      const records = playRandom(label.length * 7 + 3, 250, cfg);
      // the sample must contain the hard cases: antes, and all-in runouts (streets dealt with no action)
      if ("anteBb" in cfg) expect(records.some((h) => h.actions.some((a) => a.kind === "ante"))).toBe(true);
      expect(records.some((h) => !h.byFold && h.board.length === 5 && !h.actions.some((a) => a.street === "river"))).toBe(true);
      for (const h of records) {
        const steps = replaySteps(h, "p0");
        const total = h.players.reduce((a, p) => a + p.startStack, 0);
        let boardLen = 0;
        for (const s of steps) {
          expect(s.seats.reduce((a, x) => a + x.stack + x.bet, 0) + s.pot).toBe(total);
          expect(s.board.length).toBeGreaterThanOrEqual(boardLen); // the board only grows
          boardLen = s.board.length;
          for (const x of s.seats) expect(x.stack).toBeGreaterThanOrEqual(0);
        }
        const last = steps[steps.length - 1];
        expect(last.street).toBe("showdown");
        for (const p of h.players) expect(last.seats.find((x) => x.seat === p.seat)!.stack).toBe(p.endStack);
        // one step per non-blind action, plus deal, plus each street dealt, plus the result
        const acts = h.actions.filter((a) => a.kind !== "sb" && a.kind !== "bb" && a.kind !== "ante").length;
        const streets = steps.filter((s) => s.actionIndex < 0).length;
        expect(steps.length).toBe(acts + streets);
        // privacy: an opponent's cards appear only on the result step, and only if the record has them
        for (const s of steps.slice(0, -1)) for (const x of s.seats) if (x.seat !== h.players.find((p) => p.playerId === "p0")?.seat) expect(x.hole).toEqual([]);
      }
    });
  }

  it("marks hero decisions, streets and the result as key points", () => {
    const h = playRandom(5, 60).find((x) => x.board.length === 5 && x.actions.some((a) => a.seat === 0 && a.kind !== "sb" && a.kind !== "bb"))!;
    const steps = replaySteps(h, "p0");
    const heroSeat = h.players.find((p) => p.playerId === "p0")!.seat;
    for (const s of steps) {
      if (s.actionIndex >= 0) expect(s.key).toBe(s.actor === heroSeat && h.actions[s.actionIndex].kind !== "refund" && !h.actions[s.actionIndex].auto);
      else expect(s.key).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- hand-written records with known answers

const A = (street: HandAction["street"], seat: number, kind: HandAction["kind"], amount = 0, to = 0): HandAction =>
  ({ street, seat, kind, amount, to, allIn: false, auto: false });

function record(over: Partial<HandRecord> & Pick<HandRecord, "actions">, nets: number[], dealer = 0, n = 4): HandRecord {
  return {
    handNo: 1, startedAt: 0, endedAt: 1, dealer, sb: 5, bb: 10, board: [0, 5, 10, 15, 20], pot: 0, byFold: true,
    players: Array.from({ length: n }, (_, s) => ({
      seat: s, playerId: `p${s}`, name: `p${s}`, isBot: false, startStack: 1000, endStack: 1000 + nets[s], invested: 0,
      won: Math.max(0, nets[s]), net: nets[s], folded: false, hole: [], revealed: false, handName: null,
    })),
    ...over,
  };
}

describe("positions", () => {
  it("names 6-max, full ring and heads-up seats", () => {
    const six = record({ actions: [A("preflop", 1, "sb", 5, 5), A("preflop", 2, "bb", 10, 10)] }, [0, 0, 0, 0, 0, 0], 0, 6);
    expect(Object.fromEntries(positions(six))).toEqual({ 0: "BTN", 1: "SB", 2: "BB", 3: "LJ", 4: "HJ", 5: "CO" });
    const nine = record({ actions: [A("preflop", 1, "sb", 5, 5), A("preflop", 2, "bb", 10, 10)] }, Array(9).fill(0), 0, 9);
    expect([...positions(nine).entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]))
      .toEqual(["BTN", "SB", "BB", "UTG", "UTG+1", "UTG+2", "LJ", "HJ", "CO"]);
    const hu = record({ actions: [A("preflop", 0, "sb", 5, 5), A("preflop", 1, "bb", 10, 10)] }, [0, 0], 0, 2);
    expect(Object.fromEntries(positions(hu))).toEqual({ 0: "SB", 1: "BB" });
  });
});

describe("computeStats", () => {
  // hand 1: hero (p3, CO) opens, BB 3-bets, hero calls, BB c-bets the flop, hero folds
  const h1 = record({
    endedAt: 1,
    actions: [
      A("preflop", 1, "sb", 5, 5), A("preflop", 2, "bb", 10, 10),
      A("preflop", 3, "raise", 30, 30), A("preflop", 0, "fold"), A("preflop", 1, "fold"),
      A("preflop", 2, "raise", 80, 90), A("preflop", 3, "call", 60, 90),
      A("flop", 2, "raise", 100, 100), A("flop", 3, "fold"),
    ],
  }, [0, -5, 95, -90]);
  // hand 2: hero (p3) is BB, CO opens, hero 3-bets, CO calls; hero c-bets, CO folds
  const h2 = record({
    endedAt: 2, dealer: 3,
    actions: [
      A("preflop", 0, "sb", 5, 5), A("preflop", 3, "bb", 10, 10),
      A("preflop", 1, "raise", 30, 30), A("preflop", 2, "fold"), A("preflop", 0, "fold"),
      A("preflop", 3, "raise", 90, 100), A("preflop", 1, "call", 70, 100),
      A("flop", 3, "raise", 120, 120), A("flop", 1, "fold"),
    ],
  }, [-5, -100, 0, 105]);
  const s = computeStats([{ hand: h2, heroId: "p3" }, { hand: h1, heroId: "p3" }]);

  it("counts preflop frequencies", () => {
    expect(s.hands).toBe(2);
    expect(s.vpip).toEqual({ n: 2, d: 2 });
    expect(s.pfr).toEqual({ n: 2, d: 2 });
    expect(s.threeBet).toEqual({ n: 1, d: 1 }); // only hand 2 faced exactly one raise
    expect(s.foldTo3Bet).toEqual({ n: 0, d: 1 }); // hand 1: opened, faced a 3-bet, called
  });
  it("counts c-bets from both sides", () => {
    expect(s.cbet).toEqual({ n: 1, d: 1 });
    expect(s.foldToCbet).toEqual({ n: 1, d: 1 });
    expect(s.streets.flop.bet).toBe(1);
    expect(s.streets.flop.fold).toBe(1);
  });
  it("adds up money in BB, in hand order, with a confidence interval", () => {
    expect(s.net).toBe(15);
    expect(s.netBB).toBeCloseTo(1.5);
    expect(s.curve.map((c) => c.total)).toEqual([-9, 1.5]); // sorted by endedAt: h1 then h2
    expect(s.bb100).toBeCloseTo(75);
    // sample sd of {-9, 10.5} = 13.789; half-width = 1.96 * 13.789 * 100 / sqrt(2)
    expect(s.bb100Ci).toBeCloseTo((1.96 * Math.sqrt(((-9 - 0.75) ** 2 + (10.5 - 0.75) ** 2) / 1) * 100) / Math.sqrt(2), 6);
    expect(s.positions.CO.hands).toBe(1);
    expect(s.positions.BB.netBB).toBeCloseTo(10.5);
    expect(s.biggestWin?.net).toBe(105);
    expect(s.biggestLoss?.net).toBe(-90);
    expect(pct(s.wwsf)).toBe(0.5);
  });
});
