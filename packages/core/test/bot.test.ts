import { describe, expect, it } from "vitest";
import { PROFILES, act, createTable, decide, equity, isHandActive, legalActions, makeRng, parseCards, startHand, type Table, type Action } from "../src/index.ts";

describe("bot", () => {
  it("equity sanity: AA vs random ~ 0.85, 72o vs random ~ 0.35", () => {
    const r = makeRng(1);
    const aa = equity(parseCards("As Ah"), [], [{ aggression: 0 }], 20000, r);
    const sevenTwo = equity(parseCards("7c 2d"), [], [{ aggression: 0 }], 20000, r);
    expect(aa).toBeGreaterThan(0.83); expect(aa).toBeLessThan(0.87); // true value 0.852
    expect(sevenTwo).toBeGreaterThan(0.32); expect(sevenTwo).toBeLessThan(0.37); // true value 0.346
  });

  const botAction = (t: Table, i: number, seed: number): Action => {
    const s = t.seats[i];
    return decide({
      hole: s.hole, board: t.board, street: t.street, pot: t.seats.reduce((a, x) => a + x.contributed, 0),
      currentBet: t.currentBet, myStreetBet: s.streetBet, stack: s.stack, bb: t.config.bb, legal: legalActions(t, i)!,
      opponents: t.seats.flatMap((o, j) => (j !== i && o.inHand && !o.folded ? [{ aggression: 0 as const }] : [])),
      profile: PROFILES[s.profile ?? "balanced"], seed, iters: 120,
    });
  };

  it("always returns a legal action (2000 random spots)", () => {
    const r = makeRng(9);
    const ids = Object.keys(PROFILES);
    for (let h = 0; h < 300; h++) {
      const n = 2 + Math.floor(r() * 5);
      const t = createTable({ seats: n, sb: 5, bb: 10, startingStack: 1000, actionTimeoutMs: 1 });
      for (let i = 0; i < n; i++) Object.assign(t.seats[i], { playerId: `${i}`, stack: 20 + Math.floor(r() * 2000), isBot: true, profile: ids[i % ids.length] });
      startHand(t, (k) => Math.floor(r() * k));
      let steps = 0;
      while (isHandActive(t) && steps++ < 40) {
        const a = botAction(t, t.toAct, h * 1000 + steps);
        const res = act(t, t.toAct, a);
        expect(res.ok, JSON.stringify({ a, legal: legalActions(t, t.toAct) })).toBe(true);
      }
    }
  });

  it("beats a random player heads-up (chip-EV over 400 hands)", () => {
    const r = makeRng(3);
    let botNet = 0;
    for (let h = 0; h < 400; h++) {
      const t = createTable({ seats: 2, sb: 5, bb: 10, startingStack: 1000, actionTimeoutMs: 1 });
      Object.assign(t.seats[0], { playerId: "bot", stack: 1000, isBot: true, profile: "balanced" });
      Object.assign(t.seats[1], { playerId: "rnd", stack: 1000 });
      t.dealer = h % 2 === 0 ? 1 : 0; // alternate button
      startHand(t, (k) => Math.floor(r() * k));
      while (isHandActive(t)) {
        if (t.toAct === 0) act(t, 0, botAction(t, 0, h * 31 + t.turnSeq));
        else {
          const L = legalActions(t, 1)!;
          const opts: Action[] = [L.canCheck ? { kind: "check" } : { kind: "call" }];
          if (L.canFold) opts.push({ kind: "fold" });
          if (L.canRaise) opts.push({ kind: "raise", to: L.minRaiseTo });
          act(t, 1, opts[Math.floor(r() * opts.length)]);
        }
      }
      botNet += t.seats[0].stack - 1000;
    }
    // report bb/100; a random opponent should lose clearly
    const bbPer100 = (botNet / 10) / 4;
    console.log({ botNet, bbPer100 });
    expect(botNet).toBeGreaterThan(0);
  });
});
