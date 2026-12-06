import { expect, it } from "vitest";
import { HandRecorder, act, createTable, historyFor, isHandActive, legalActions, makeRng, startHand, type Action } from "../src/index.ts";

it("hand records are zero-sum, internally consistent and private", () => {
  const r = makeRng(11);
  const t = createTable({ seats: 5, sb: 5, bb: 10, startingStack: 500, actionTimeoutMs: 1 });
  for (let i = 0; i < 5; i++) Object.assign(t.seats[i], { playerId: `p${i}`, name: `p${i}`, stack: 500 });
  const rec = new HandRecorder();
  for (let h = 0; h < 400; h++) {
    for (const s of t.seats) if (s.stack === 0) s.stack = 500;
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
  expect(rec.records.length).toBe(300); // capped
  for (const hr of rec.records) {
    expect(hr.players.reduce((a, p) => a + p.net, 0)).toBe(0);
    expect(hr.players.reduce((a, p) => a + p.won, 0)).toBe(hr.pot);
    expect(hr.players.reduce((a, p) => a + p.invested, 0)).toBe(hr.pot);
    for (const p of hr.players) {
      expect(p.startStack - p.invested + p.won).toBe(p.endStack);
      // actions add up to what the player invested (blinds + bets - refunds)
      const put = hr.actions.filter((a) => a.seat === p.seat).reduce((a, x) => a + (x.kind === "refund" ? -x.amount : x.amount), 0);
      expect(put).toBe(p.invested);
    }
    expect(hr.actions[0].kind).toBe("sb");
    expect(hr.actions[1].kind).toBe("bb");
  }
  // privacy: viewer p0 sees own cards always, others only when revealed
  for (const hr of historyFor(rec.records, "p0", 300)) {
    for (const p of hr.players) {
      if (p.playerId === "p0") expect(p.hole.length).toBe(2);
      else expect(p.hole.length).toBe(p.revealed ? 2 : 0);
    }
  }
});
