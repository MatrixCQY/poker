import { describe, expect, it } from "vitest";
import { type Card, parseCards, evaluate, buildPots, awardPots, createTable, startHand, act, legalActions,
  totalChips, isHandActive, type Table, categoryOf } from "../src/index.ts";

// ---------- independent naive reference evaluator (5 cards, then best of C(7,5)) ----------
function naive5(cs: Card[]): number {
  const ranks = cs.map((c) => c >> 2).sort((a, b) => b - a);
  const flush = cs.every((c) => (c & 3) === (cs[0] & 3));
  const uniq = [...new Set(ranks)];
  let straightTop = -1;
  if (uniq.length === 5 && ranks[0] - ranks[4] === 4) straightTop = ranks[0];
  if (uniq.join() === "12,3,2,1,0") straightTop = 3;
  const groups = uniq.map((r) => [ranks.filter((x) => x === r).length, r]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const shape = groups.map((g) => g[0]).join("");
  const ks = groups.map((g) => g[1]);
  let cat: number;
  if (straightTop >= 0 && flush) return (8 << 20) | (straightTop << 16);
  if (shape === "41") cat = 7;
  else if (shape === "32") cat = 6;
  else if (flush) cat = 5;
  else if (straightTop >= 0) return (4 << 20) | (straightTop << 16);
  else if (shape === "311") cat = 3;
  else if (shape === "221") cat = 2;
  else if (shape === "2111") cat = 1;
  else cat = 0;
  let v = cat << 20;
  ks.forEach((k, i) => (v |= k << (16 - 4 * i)));
  return v;
}
function naiveBest(cs: Card[]): number {
  let best = -1;
  for (let a = 0; a < cs.length; a++) for (let b = a + 1; b < cs.length; b++) {
    const five = cs.filter((_, i) => i !== a && i !== b);
    if (cs.length === 7) best = Math.max(best, naive5(five));
  }
  return best;
}
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 0x1_0000_0000; };
}

describe("evaluator", () => {
  it("matches naive best-of-21 on 20k random 7-card hands", () => {
    const r = rng(42);
    for (let k = 0; k < 20000; k++) {
      const deck = Array.from({ length: 52 }, (_, i) => i);
      for (let i = 51; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
      const seven = deck.slice(0, 7);
      expect(evaluate(seven)).toBe(naiveBest(seven));
    }
  });
  it("orders known hands", () => {
    const e = (s: string) => evaluate(parseCards(s));
    expect(e("As Ks Qs Js Ts 2c 3d")).toBeGreaterThan(e("Ah Ad Ac As Kd 2c 3d")); // royal > quads
    expect(e("5c 4d 3h 2s Ac Kd Kh")).toBeLessThan(e("6c 5d 4h 3s 2c Kd Kh")); // wheel < six-high
    expect(categoryOf(e("5c 4d 3h 2s Ac Kd Kh"))).toBe(4);
    expect(e("Ah Ad Kc Kd Qs Qh 2c")).toBe(e("Ah Ad Kc Kd Qs 3h 2c")); // 3rd pair only plays as kicker
    expect(e("Ah Ad Ac Kd Kh Ks 2c")).toBeGreaterThan(e("Ah Ad Ac Qd Qh Qs Kc")); // AAAKK > AAAQQ
  });
});

describe("pots", () => {
  it("splits main and side pots with dead money", () => {
    // A all-in 50, B 200, C 200, D folded after putting 30
    const pots = buildPots([50, 200, 200, 30], [false, false, false, true]);
    expect(pots).toEqual([{ amount: 180, eligible: [0, 1, 2] }, { amount: 300, eligible: [1, 2] }]);
    const w = awardPots(pots, (s) => [100, 5, 5, 0][s], [1, 2, 3, 0]);
    expect(w).toEqual([{ seat: 0, amount: 180, potIndex: 0 }, { seat: 1, amount: 150, potIndex: 1 }, { seat: 2, amount: 150, potIndex: 1 }]);
  });
  it("gives odd chip to first winner left of button", () => {
    const w = awardPots([{ amount: 101, eligible: [0, 2] }], () => 1, [2, 0, 1]);
    expect(w.find((x) => x.seat === 2)!.amount).toBe(51);
  });
});

function table(stacks: number[], bb = 10): Table {
  const t = createTable({ seats: stacks.length, sb: bb / 2, bb, startingStack: 1000, actionTimeoutMs: 1000 });
  stacks.forEach((s, i) => Object.assign(t.seats[i], { playerId: `p${i}`, name: `p${i}`, stack: s }));
  return t;
}
const det = (seed: number) => { const r = rng(seed); return (n: number) => Math.floor(r() * n); };

describe("game", () => {
  it("heads-up: button posts SB and acts first preflop, last postflop", () => {
    const t = table([1000, 1000]);
    startHand(t, det(1));
    expect(t.dealer).toBe(0);
    expect(t.seats[0].streetBet).toBe(5);
    expect(t.toAct).toBe(0);
    expect(act(t, 0, { kind: "call" }).ok).toBe(true);
    expect(t.toAct).toBe(1); // BB option
    expect(act(t, 1, { kind: "check" }).ok).toBe(true);
    expect(t.street).toBe("flop");
    expect(t.toAct).toBe(1); // BB first postflop
  });

  it("rejects stale turnSeq and out-of-turn actions", () => {
    const t = table([1000, 1000, 1000]);
    startHand(t, det(2));
    const seq = t.turnSeq;
    expect(act(t, (t.toAct + 1) % 3, { kind: "fold" })).toEqual({ ok: false, error: "not_your_turn" });
    expect(act(t, t.toAct, { kind: "fold" }, seq - 1)).toEqual({ ok: false, error: "stale_turn" });
    expect(act(t, t.toAct, { kind: "fold" }, seq).ok).toBe(true);
  });

  it("incomplete all-in raise does not re-open raising for players who already acted", () => {
    // 3 players: dealer=0 (btn), 1=sb, 2=bb. Seat 1 is short.
    const t = table([1000, 1000, 1000]);
    startHand(t, det(3));
    expect(t.toAct).toBe(0);
    act(t, 0, { kind: "raise", to: 100 }); // btn raises to 100 (inc 90)
    t.seats[1].stack = 45; // make SB short: total possible = 5 + 45 = 50 -> can't even call
    // rebuild a cleaner scenario: let SB call all-in 50 (< 100) then BB calls; nothing re-opens
    act(t, 1, { kind: "call" });
    expect(t.seats[1].allIn).toBe(true);
    act(t, 2, { kind: "call" });
    expect(t.street).toBe("flop");

    // incomplete raise case on flop: seat 2 bets 100, btn (seat 0) calls, seat ... use a fresh table
    const u = table([1000, 1000, 1000]);
    startHand(u, det(4));
    act(u, 0, { kind: "raise", to: 100 }); // full raise
    u.seats[1].stack = 125; // SB total = 130 -> all-in raise to 130 is only +30 (< min 90)
    expect(act(u, 1, { kind: "raise", to: 130 }).ok).toBe(true);
    expect(u.seats[1].allIn).toBe(true);
    // BB has not acted since the last full raise -> may re-raise
    expect(legalActions(u, 2)!.canRaise).toBe(true);
    act(u, 2, { kind: "call" });
    // button already acted at this raise level and faces only an incomplete raise -> call/fold only
    expect(u.toAct).toBe(0);
    expect(legalActions(u, 0)!.canRaise).toBe(false);
    expect(legalActions(u, 0)!.callAmount).toBe(30);
  });

  it("refunds an uncalled bet", () => {
    const t = table([1000, 300]);
    startHand(t, det(5));
    act(t, 0, { kind: "raise", to: 1000 }); // btn shoves 1000, BB has only 300
    act(t, 1, { kind: "call" });
    expect(isHandActive(t)).toBe(false);
    expect(totalChips(t)).toBe(1300);
    // only 300 was contested: pot = 600, and the 700 above BB's stack went back to the button
    expect(t.lastResult!.pots.reduce((a, p) => a + p.amount, 0)).toBe(600);
    expect(t.seats[0].stack).toBeGreaterThanOrEqual(700);
  });

  it("fuzz: 3000 random hands conserve chips and always terminate", () => {
    const r = rng(7);
    for (let h = 0; h < 3000; h++) {
      const players = 2 + Math.floor(r() * 7);
      const t = table(Array.from({ length: players }, () => 1 + Math.floor(r() * 400)), 10);
      const chips = totalChips(t);
      startHand(t, det(h + 100));
      let steps = 0;
      while (isHandActive(t)) {
        const L = legalActions(t, t.toAct)!;
        const opts: Parameters<typeof act>[2][] = [];
        if (L.canFold) opts.push({ kind: "fold" });
        if (L.canCheck) opts.push({ kind: "check" });
        if (L.callAmount > 0) opts.push({ kind: "call" });
        if (L.canRaise) {
          opts.push({ kind: "raise", to: L.minRaiseTo }, { kind: "raise", to: L.maxRaiseTo });
          const mid = L.minRaiseTo + Math.floor(r() * (L.maxRaiseTo - L.minRaiseTo + 1));
          opts.push({ kind: "raise", to: mid });
        }
        const res = act(t, t.toAct, opts[Math.floor(r() * opts.length)]);
        expect(res.ok).toBe(true);
        for (const s of t.seats) expect(s.stack).toBeGreaterThanOrEqual(0);
        expect(totalChips(t)).toBe(chips);
        expect(++steps).toBeLessThan(500);
      }
      expect(totalChips(t)).toBe(chips);
      expect(t.seats.every((s) => s.contributed === 0 && s.streetBet === 0)).toBe(true);
      // everything that went into the pots was paid out
      const paid = t.lastResult!.winners.reduce((a, w) => a + w.amount, 0);
      expect(paid).toBe(t.lastResult!.pots.reduce((a, p) => a + p.amount, 0));
    }
  });
});
