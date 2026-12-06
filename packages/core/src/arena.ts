// Self-play strength test with duplicate dealing: every deck is played n times, the hero taking
// each seat once while the field fills the rest, so card luck largely cancels out. Each rotation
// keeps its own room-like session (opponent stats) across decks, the way a real room would.
// Agents: any bot kind id (see botkind.ts) or a scripted sparring partner "script:<name>".
import { makeRng } from "./bot.ts";
import { botAction } from "./botplay.ts";
import { classIndex } from "./botpro.ts";
import { OpponentStats } from "./botstats.ts";
import { evaluate } from "./evaluator.ts";
import { type Action, type Table, act, createTable, isHandActive, legalActions, startHand } from "./game.ts";
import { HandLog } from "./handlog.ts";
import { PREFLOP_PCT } from "./preflop-table.ts";

export const SCRIPTS = ["script:station", "script:nit", "script:maniac", "script:random"] as const;

function scriptAction(id: string, t: Table, seat: number, rnd: () => number): Action {
  const L = legalActions(t, seat)!;
  const s = t.seats[seat];
  const passive: Action = L.canCheck ? { kind: "check" } : { kind: "call" };
  const fold: Action = L.canCheck ? { kind: "check" } : { kind: "fold" };
  const raise = (to: number): Action => (L.canRaise ? { kind: "raise", to: Math.min(L.maxRaiseTo, Math.max(L.minRaiseTo, Math.round(to))) } : passive);
  const pot = t.seats.reduce((a, x) => a + x.contributed, 0);
  switch (id) {
    case "script:station": // calls everything, never raises, never folds
      return passive;
    case "script:maniac": // raises most of the time, otherwise calls
      return rnd() < 0.55 ? raise(t.currentBet + pot) : passive;
    case "script:nit": { // only continues with strong hands, folds to pressure otherwise
      if (t.street === "preflop") {
        const pct = PREFLOP_PCT[classIndex(s.hole[0], s.hole[1])];
        if (pct > 0.93) return raise(Math.max(3 * t.currentBet, 2.5 * t.config.bb));
        if (pct > 0.85) return passive;
        return fold;
      }
      const cat = evaluate([...s.hole, ...t.board]) >> 20;
      if (cat >= 2) return raise(t.currentBet + 0.66 * pot);
      if (cat === 1 && L.callAmount <= 0.5 * pot) return passive;
      return fold;
    }
    default: { // random legal action
      const opts: Action[] = [passive];
      if (L.canFold) opts.push({ kind: "fold" });
      if (L.canRaise) opts.push({ kind: "raise", to: L.minRaiseTo });
      return opts[Math.floor(rnd() * opts.length)];
    }
  }
}

export interface Session { stats: OpponentStats; log: HandLog }
export const newSession = (): Session => ({ stats: new OpponentStats(), log: new HandLog() });

/** Play one hand from fresh stacks; returns each seat's net chips. */
export function playHand(agents: readonly string[], ids: readonly string[], deckSeed: number, sess: Session, opt: { bb?: number; stackBb?: number } = {}): number[] {
  const bb = opt.bb ?? 10, stack = (opt.stackBb ?? 100) * bb, n = agents.length;
  const t = createTable({ seats: n, sb: bb / 2, bb, startingStack: stack, actionTimeoutMs: 60_000 });
  agents.forEach((a, i) => Object.assign(t.seats[i], { playerId: ids[i], name: ids[i], stack, isBot: !a.startsWith("script:"), profile: a.startsWith("script:") ? null : a, connected: true }));
  t.dealer = n - 1; // startHand moves the button one seat on: seat 0 deals
  const deck = makeRng(deckSeed);
  const ev = startHand(t, (k) => Math.floor(deck() * k))!;
  sess.log.onEvents(t, ev);
  const rnd = makeRng(deckSeed ^ 0x5bd1e995);
  let guard = 0;
  while (isHandActive(t) && guard++ < 200) {
    const i = t.toAct;
    const a = agents[i].startsWith("script:")
      ? scriptAction(agents[i], t, i, rnd)
      : botAction(t, i, sess.log, sess.stats, (deckSeed * 7919 + t.turnSeq * 104729 + i * 31) >>> 0);
    const r = act(t, i, a);
    if (!r.ok) throw new Error(`illegal ${agents[i]} ${JSON.stringify(a)} ${r.error}`);
    sess.log.onEvents(t, r.events);
    const res = r.events.find((e) => e.t === "result");
    if (res && res.t === "result") sess.stats.onHandEnd(t, sess.log, res.result);
  }
  const startRes = ev.find((e) => e.t === "result"); // hand settled during the blinds (tiny stacks)
  if (startRes && startRes.t === "result") sess.stats.onHandEnd(t, sess.log, startRes.result);
  return t.seats.map((s) => s.stack - stack);
}

/**
 * Duplicate match: for each deck the hero sits in every seat once (field elsewhere).
 * Returns the hero's net per deck in big blinds, summed over the n rotations.
 */
export function duplicate(hero: string, field: string, players: number, deckSeeds: readonly number[], sessions?: Session[], opt: { bb?: number; stackBb?: number } = {}): number[] {
  const bb = opt.bb ?? 10;
  const sess = sessions ?? Array.from({ length: players }, newSession);
  return deckSeeds.map((seed) => {
    let net = 0;
    for (let r = 0; r < players; r++) {
      const agents = Array.from({ length: players }, (_, i) => (i === r ? hero : field));
      let v = 0;
      const ids = agents.map((_, i) => (i === r ? "H" : `V${v++}`));
      net += playHand(agents, ids, seed, sess[r], opt)[r] / bb;
    }
    return net;
  });
}

export interface Summary { decks: number; hands: number; bbPer100: number; se: number; lo: number; hi: number }

/** bb/100 with a normal-approximation 95% interval over per-deck results (decks are independent). */
export function summarize(perDeck: readonly number[], handsPerDeck: number): Summary {
  const n = perDeck.length;
  const mean = perDeck.reduce((a, b) => a + b, 0) / n;
  const varr = perDeck.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1);
  const scale = 100 / handsPerDeck;
  const se = Math.sqrt(varr / n) * scale;
  const m = mean * scale;
  return { decks: n, hands: n * handsPerDeck, bbPer100: m, se, lo: m - 1.96 * se, hi: m + 1.96 * se };
}
