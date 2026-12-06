// Plain-text hand history export (导出牌谱).
import { describe, expect, it } from "vitest";
import {
  HandRecorder, act, createTable, handText, handsText, historyFor, isHandActive, legalActions, makeRng, parseCards, startHand,
  type Action, type HandAction, type HandRecord,
} from "../src/index.ts";

const A = (street: HandAction["street"], seat: number, kind: HandAction["kind"], amount = 0, to = 0, allIn = false): HandAction =>
  ({ street, seat, kind, amount, to, allIn, auto: false });

describe("handText", () => {
  it("writes a known hand exactly", () => {
    // 3 players: hero (p0) on the button opens, SB folds, BB calls; BB check-raises the flop all-in, hero calls
    const h: HandRecord = {
      handNo: 7, startedAt: 0, endedAt: 0, dealer: 0, sb: 5, bb: 10,
      board: parseCards("Ah 7c 2d Ks 3s"), pot: 405, byFold: false,
      players: [
        { seat: 0, playerId: "p0", name: "小明", isBot: false, startStack: 1000, endStack: 1205, invested: 200, won: 405, net: 205, folded: false, hole: parseCards("As Kd"), revealed: true, handName: "两对" },
        { seat: 1, playerId: "p1", name: "bot1", isBot: true, startStack: 500, endStack: 495, invested: 5, won: 0, net: -5, folded: true, hole: [], revealed: false, handName: null },
        { seat: 2, playerId: "p2", name: "阿强", isBot: false, startStack: 200, endStack: 0, invested: 200, won: 0, net: -200, folded: false, hole: parseCards("7h 7d"), revealed: true, handName: "三条" },
      ],
      actions: [
        A("preflop", 1, "sb", 5, 5), A("preflop", 2, "bb", 10, 10),
        A("preflop", 0, "raise", 30, 30), A("preflop", 1, "fold"), A("preflop", 2, "call", 20, 30),
        A("flop", 2, "check"), A("flop", 0, "raise", 40, 40), A("flop", 2, "raise", 170, 170, true), A("flop", 0, "call", 130, 170),
      ],
    };
    const text = handText(h, "p0", "ABCD").split("\n");
    expect(text.slice(1)).toEqual([
      "Button: Seat 0",
      "Seat 0: Hero (小明) [BTN] — 1000 chips",
      "Seat 1: bot1 [SB, bot] — 500 chips",
      "Seat 2: 阿强 [BB] — 200 chips",
      "*** HOLE CARDS ***",
      "Dealt to Hero [As Kd]",
      "bot1: posts small blind 5",
      "阿强: posts big blind 10",
      "Hero: raises 20 to 30",
      "bot1: folds",
      "阿强: calls 20",
      "*** FLOP *** [Ah 7c 2d] (pot 65)",
      "阿强: checks",
      "Hero: bets 40",
      "阿强: raises 130 to 170 and is all-in",
      "Hero: calls 130",
      "*** TURN *** [Ah 7c 2d] [Ks] (pot 405)",
      "*** RIVER *** [Ah 7c 2d Ks] [3s] (pot 405)",
      "*** SHOWDOWN ***",
      "Hero: shows [As Kd] (两对)",
      "阿强: shows [7h 7d] (三条)",
      "*** SUMMARY ***",
      "Total pot 405",
      "Board [Ah 7c 2d Ks 3s]",
      "Seat 0: Hero won 405 with 两对 · net +205 (+20.5 BB)",
      "Seat 1: bot1 folded · net -5 (-0.5 BB)",
      "Seat 2: 阿强 had [7h 7d] · net -200 (-20 BB)",
    ]);
    expect(text[0]).toMatch(/^Hand #7 · Room ABCD · No-Limit Hold'em 5\/10 · \d{4}-\d\d-\d\d \d\d:\d\d$/);
  });

  it("covers every action of random hands, deals each street once and leaks no hidden card", () => {
    const r = makeRng(11);
    const t = createTable({ seats: 5, sb: 5, bb: 10, startingStack: 300, actionTimeoutMs: 1, anteBb: 1 });
    for (let i = 0; i < 5; i++) Object.assign(t.seats[i], { playerId: `p${i}`, name: `p${i}`, stack: 300 });
    const rec = new HandRecorder();
    for (let n = 0; n < 200; n++) {
      for (const s of t.seats) if (s.stack === 0) s.stack = 300;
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
    // what the client holds for p0: other players' cards only when shown down
    const seen = historyFor(rec.records, "p0", 200);
    for (const h of seen) {
      const text = handText(h, "p0");
      expect(text).not.toMatch(/undefined|NaN|null/);
      const lines = text.split("\n");
      const body = lines.slice(lines.indexOf("*** HOLE CARDS ***"), lines.indexOf("*** SUMMARY ***"));
      const actionLines = body.filter((l) => /: (posts|folds|checks|calls|bets|raises)|^Uncalled bet/.test(l));
      expect(actionLines.length).toBe(h.actions.length);
      for (const st of ["FLOP", "TURN", "RIVER"]) expect(body.filter((l) => l.startsWith(`*** ${st} ***`)).length).toBeLessThanOrEqual(1);
      if (!h.byFold) expect(body.some((l) => l.startsWith("*** RIVER ***"))).toBe(true);
      // and no card is printed that the record does not contain
      const known = new Set([...h.board, ...h.players.flatMap((p) => p.hole)].filter((c) => c >= 0));
      const printed = [...text.matchAll(/\b([2-9TJQKA][cdhs])\b/g)].map((m) => m[1]);
      for (const c of printed) expect([...known].some((k) => "23456789TJQKA"[k >> 2] + "cdhs"[k & 3] === c)).toBe(true);
    }
    expect(handsText(seen.slice(0, 3).map((h) => ({ hand: h, heroId: "p0" }))).split("\n\n\n").length).toBe(3);
  });
});
