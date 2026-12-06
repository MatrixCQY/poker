import { describe, expect, it } from "vitest";
import { duplicate, newSession, summarize } from "../src/arena.ts";
import {
  HandLog, OpponentStats, act, allBotKinds, botAction, botKind, botKindName, botTag, createTable, isHandActive, makeRng, startHand,
} from "../src/index.ts";

describe("bot kinds", () => {
  it("parses ids, keeps old saves working, rejects junk", () => {
    expect(allBotKinds()).toHaveLength(13);
    expect(botKind("novice")?.level).toBe("novice");
    expect(botKind("pro:tight-aggressive")).toMatchObject({ id: "pro:tight-aggressive", level: "pro" });
    expect(botKind("loose-aggressive")).toMatchObject({ id: "normal:loose-aggressive", level: "normal" }); // pre-levels save
    expect(botKind("adaptive")).toMatchObject({ id: "observe:balanced", level: "observe" }); // retired style
    for (const bad of ["", "pro", "pro:adaptive", "novice:balanced", "god:balanced", "x".repeat(40)]) expect(botKind(bad)).toBeNull();
    expect(botKindName(botKind("observe:tight-passive")!)).toBe("保守");
    expect(botKindName(botKind("novice")!)).toBe("新手");
    expect(["novice", "normal:balanced", "pro:balanced", "observe:balanced", "bogus", null].map(botTag)).toEqual(["L0", "L1", "L2", "L3", "AI", "AI"]);
  });

  it("every kind always returns a legal action (random tables, all streets)", () => {
    const r = makeRng(17);
    const kinds = allBotKinds();
    const stats = new OpponentStats();
    for (let h = 0; h < 160; h++) {
      const n = 2 + Math.floor(r() * 5);
      const t = createTable({ seats: n, sb: 5, bb: 10, startingStack: 1000, actionTimeoutMs: 60_000 });
      for (let i = 0; i < n; i++) Object.assign(t.seats[i], { playerId: `p${i}`, stack: 30 + Math.floor(r() * 2500), isBot: true, profile: kinds[(h + i) % kinds.length] });
      const log = new HandLog();
      log.onEvents(t, startHand(t, (k) => Math.floor(r() * k)) ?? []);
      let steps = 0;
      while (isHandActive(t) && steps++ < 60) {
        const a = botAction(t, t.toAct, log, stats, h * 1000 + steps);
        const res = act(t, t.toAct, a);
        expect(res.ok, `${t.seats[t.toAct]?.profile} ${JSON.stringify(a)}`).toBe(true);
        if (res.ok) {
          log.onEvents(t, res.events);
          const fin = res.events.find((e) => e.t === "result");
          if (fin && fin.t === "result") stats.onHandEnd(t, log, fin.result);
        }
      }
      expect(isHandActive(t)).toBe(false);
    }
  });
});

describe("arena (duplicate self-play)", () => {
  const seeds = (n: number, base = 1) => Array.from({ length: n }, (_, k) => (base * 1_000_003 + k * 2_654_435_761) >>> 0);

  it("a bot against itself nets exactly zero on every deck", () => {
    for (const k of ["pro:balanced", "normal:loose-aggressive"]) {
      expect(duplicate(k, k, 2, seeds(60)).every((x) => Math.abs(x) < 1e-9)).toBe(true);
    }
  });

  // fixed seeds: deterministic, the 95% interval is part of the claim
  it("strength order holds heads-up: pro > normal > novice", () => {
    const pro = summarize(duplicate("pro:balanced", "normal:balanced", 2, seeds(500, 2)), 2);
    expect(pro.lo).toBeGreaterThan(0);
    const normal = summarize(duplicate("normal:balanced", "novice", 2, seeds(1200, 3)), 2);
    expect(normal.lo).toBeGreaterThan(0);
  }, 60_000);

  it("observe wins more than pro against a calling station (same decks)", () => {
    const s = seeds(600, 4);
    const obs = duplicate("observe:balanced", "script:station", 2, s, [newSession(), newSession()]);
    const pro = duplicate("pro:balanced", "script:station", 2, s, [newSession(), newSession()]);
    const diff = summarize(obs.map((x, i) => x - pro[i]), 2);
    expect(diff.lo).toBeGreaterThan(0);
  }, 60_000);
});

describe("opponent stats", () => {
  it("shrinks toward the population and measures defence against bet size", () => {
    const st = new OpponentStats();
    expect(st.tendencies("nobody").vpip).toBeCloseTo(0.28);
    st.map.set("caller", { hands: 300, vpip: 270, pfr: 15, tbOpp: 50, tb: 1, ftbOpp: 200, ftb: 0, ftbExp: 60, postOpp: 400, postAgg: 10, sawFlop: 250, wtsd: 200 });
    const c = st.tendencies("caller");
    expect(c.vpip).toBeGreaterThan(0.85);
    expect(c.defense).toBeGreaterThan(1.3); // never folds where 30% folds were expected
    st.map.set("new", { hands: 3, vpip: 3, pfr: 3, tbOpp: 0, tb: 0, ftbOpp: 1, ftb: 1, ftbExp: 0.3, postOpp: 2, postAgg: 2, sawFlop: 1, wtsd: 0 });
    const n = st.tendencies("new");
    expect(n.vpip).toBeLessThan(0.45); // 3 hands barely move the estimate
    expect(n.defense).toBeGreaterThan(0.9);
  });
});
