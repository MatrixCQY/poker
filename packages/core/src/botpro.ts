// "Pro" / "observe" bot. Same family as bot.ts (Monte-Carlo chip EV + softmax mix), but it reads
// opponents properly:
//  1. Ranges: every opponent starts from all 1326 combos; each public action multiplies a
//     likelihood (Bayesian update, actions multiply instead of keeping only the strongest).
//     Preflop the likelihood depends on the hand's all-in strength percentile, the raise count and
//     how many players were still behind; postflop on the hand's strength percentile on that
//     street's board plus a draw bonus, and on the bet size.
//  2. Common random numbers: one batch of (opponent hands, runout) samples is drawn once and every
//     candidate action is scored on the same batch, so EV differences have far less noise.
//  3. Shallow tree per candidate: hero bets -> each opponent folds / calls / re-raises
//     (defending roughly the minimum-defence share of its range, split by price) -> facing a
//     re-raise hero calls or folds, decided once over all samples (no peeking at sampled cards).
//     Checking includes the chance that a later opponent bets and hero then calls or folds.
//  4. Mix: softmax over EV with category normalisation, style multipliers, and a postflop cap on
//     pure bluff frequency that grows with draws / blockers and shrinks with more opponents.
// The observe level passes per-opponent tendencies (botstats.ts) that shift those ranges and
// defence rates; the pro level uses population averages for everyone.
import type { BotProfile } from "./bot.ts";
import { makeRng } from "./bot.ts";
import { DEFEND, POPULATION, type Tendencies } from "./botstats.ts";
import type { Card } from "./cards.ts";
import { Cat, evaluate, straightHigh } from "./evaluator.ts";
import { type Action, type Street, type Table, legalActions } from "./game.ts";
import type { ActRec, HandLog } from "./handlog.ts";
import { PREFLOP_PCT } from "./preflop-table.ts";

// ------------------------------------------------------------------ combos
const NC = 1326;
const CA = new Uint8Array(NC), CB = new Uint8Array(NC);
{
  let k = 0;
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) { CA[k] = a; CB[k] = b; k++; }
}

export function classIndex(a: Card, b: Card): number {
  const ra = a >> 2, rb = b >> 2;
  const hi = Math.max(ra, rb), lo = Math.min(ra, rb);
  if (hi === lo) return hi * 13 + hi;
  return (a & 3) === (b & 3) ? hi * 13 + lo : lo * 13 + hi;
}

const PRE = new Float64Array(NC);
for (let k = 0; k < NC; k++) PRE[k] = PREFLOP_PCT[classIndex(CA[k], CB[k])];

const sig = (x: number) => 1 / (1 + Math.exp(-x));
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

// ------------------------------------------------------------------ hand features
/** Rough chance a draw gets there by the river (flush / open-ended / gutshot), 0 when no draw or already made. */
export function drawScore(a: Card, b: Card, board: readonly Card[]): number {
  const n = board.length;
  if (n < 3 || n >= 5) return 0;
  const suits = [0, 0, 0, 0];
  let mask = 0, boardMask = 0;
  for (const c of board) { suits[c & 3]++; mask |= 1 << (c >> 2); boardMask |= 1 << (c >> 2); }
  suits[a & 3]++; suits[b & 3]++;
  mask |= (1 << (a >> 2)) | (1 << (b >> 2));
  let fd = false;
  for (let s = 0; s < 4; s++) {
    if (suits[s] >= 5) return 0; // flush made
    if (suits[s] === 4 && ((a & 3) === s || (b & 3) === s)) fd = true;
  }
  let outs = 0;
  if (straightHigh(mask) < 0) {
    for (let r = 0; r < 13; r++) {
      if (mask & (1 << r)) continue;
      if (straightHigh(mask | (1 << r)) >= 0 && straightHigh(boardMask | (1 << r)) < 0) outs++;
    }
  } else return fd ? (n === 3 ? 0.35 : 0.195) : 0;
  const flop = n === 3;
  const f = fd ? (flop ? 0.35 : 0.195) : 0;
  const s = outs >= 2 ? (flop ? 0.315 : 0.17) : outs === 1 ? (flop ? 0.165 : 0.09) : 0;
  return 1 - (1 - f) * (1 - s);
}

/**
 * Effective strength of every combo on a board, in [0,1]: percentile of its current hand value
 * among the combos that do not collide with `dead`, nudged up by draws. Colliding combos get -1.
 */
function boardStrength(board: readonly Card[], dead: Uint8Array): Float64Array {
  const val = new Int32Array(NC).fill(-1);
  const idx: number[] = [];
  const cards = [0, 0, ...board];
  for (let k = 0; k < NC; k++) {
    if (dead[CA[k]] || dead[CB[k]]) continue;
    cards[0] = CA[k]; cards[1] = CB[k];
    val[k] = evaluate(cards);
    idx.push(k);
  }
  idx.sort((x, y) => val[x] - val[y]);
  const out = new Float64Array(NC).fill(-1);
  const m = idx.length;
  for (let i = 0; i < m;) {
    let j = i;
    while (j + 1 < m && val[idx[j + 1]] === val[idx[i]]) j++;
    const pct = ((i + j) / 2 + 0.5) / m;
    for (let q = i; q <= j; q++) {
      const k = idx[q];
      const made = val[k] >> 20;
      const d = made >= Cat.Straight ? 0 : drawScore(CA[k], CB[k], board);
      out[k] = pct + (1 - pct) * d;
    }
    i = j + 1;
  }
  return out;
}

// ------------------------------------------------------------------ action likelihoods
/** P(this action | combo strength x), up to a constant. */
function likelihood(a: ActRec, x: number, td: Tendencies): number {
  if (a.kind === "check" && a.street === "preflop") return 1;
  if (a.street === "preflop") {
    if (a.kind === "raise") {
      const width = a.raiseNo === 0 ? clamp(td.pfr * (2.4 - 0.3 * Math.min(a.behind, 5)), 0.05, 0.75)
        : a.raiseNo === 1 ? clamp(td.threeBet * 1.2, 0.025, 0.4) : 0.035;
      return 0.01 + 0.99 * sig((x - (1 - width)) / 0.04);
    }
    if (a.kind === "call") {
      if (a.raiseNo === 0) { // limp / complete
        const lo = 1 - clamp(td.vpip * 1.4, 0.1, 0.95);
        return 0.02 + sig((x - lo) / 0.06) * (1 - 0.8 * sig((x - (1 - td.pfr)) / 0.04));
      }
      const odds = clamp(a.potBefore / (1.5 * Math.max(1, a.facing)), 0.6, 2.2);
      const w3 = a.raiseNo === 1 ? td.threeBet : 0.035;
      const wc = clamp(Math.max(0.02, td.vpip - td.pfr) * (a.raiseNo === 1 ? 1 : 0.45) * odds, 0.03, 0.55);
      return 0.01 + sig((x - (1 - w3 - wc)) / 0.05) * (1 - 0.7 * sig((x - (1 - w3)) / 0.03));
    }
    return 1;
  }
  if (a.kind === "raise") {
    const inc = a.amount - a.facing;
    const ratio = inc / Math.max(1, a.potBefore + a.facing);
    const thr = clamp(0.52 + 0.18 * Math.min(ratio, 1.5) + 0.1 * a.raiseNo - (td.postAgg - 0.3) * 0.3, 0.4, 0.95);
    const bluff = clamp(0.62 * td.bluff - 0.04 * a.raiseNo, 0.02, 0.45);
    return (x < 0.3 ? bluff : 0.03) + sig((x - thr) / 0.06);
  }
  if (a.kind === "call") {
    const ratio = a.facing / Math.max(1, a.potBefore);
    const thr = clamp(0.15 + 0.55 * ratio / (1 + ratio) - Math.max(0, td.defense - 1) * 0.4, 0.05, 0.85);
    return 0.02 + sig((x - thr) / 0.07) * (1 - 0.5 * sig((x - 0.93) / 0.03));
  }
  if (a.kind === "check") return 1 - 0.6 * sig((x - (0.8 - (td.postAgg - 0.3) * 0.4)) / 0.06);
  return 1;
}

// ------------------------------------------------------------------ decision
export interface ProOptions {
  profile: BotProfile;
  seed: number;
  /** tendencies per opponent playerId (observe level); undefined = population averages */
  tendencies?: (playerId: string | null) => Tendencies;
  samples?: number;
}

interface Opp {
  seat: number;
  canAct: boolean;
  stack: number;
  streetBet: number;
  /** still to act after hero on this street (matters when hero checks) */
  later: boolean;
  td: Tendencies;
  /** defence multiplier vs population */
  tight: number;
  cum: Float64Array;
  combos: Int32Array;
  rin: Float64Array;
}

interface Cand { action: Action; cat: "fold" | "passive" | "raise"; ev: number; w: number; bluff: boolean; large: boolean }

const STREET_LEN: Partial<Record<Street, number>> = { flop: 3, turn: 4, river: 5 };

export function decidePro(t: Table, seat: number, log: HandLog, opt: ProOptions): Action | null {
  const L = legalActions(t, seat);
  if (!L) return null;
  const me = t.seats[seat];
  const hole = me.hole;
  const board = t.board;
  const street = t.street;
  const bb = t.config.bb;
  const P = t.seats.reduce((a, s) => a + s.contributed, 0);
  const hb = me.streetBet, cur = t.currentBet, S = me.stack;
  const rnd = makeRng(opt.seed);
  const P0 = opt.profile;

  const dead = new Uint8Array(52);
  for (const c of hole) dead[c] = 1;
  for (const c of board) dead[c] = 1;

  // strength tables per street seen so far (combos colliding with hero / board are -1)
  const tables: Partial<Record<Street, Float64Array>> = { preflop: PRE };
  const tableFor = (st: Street): Float64Array => {
    if (!tables[st]) tables[st] = boardStrength(board.slice(0, STREET_LEN[st] ?? 0), dead);
    return tables[st]!;
  };
  const xNow = street === "preflop" ? PRE : tableFor(street);

  // ---- opponent ranges
  const sameHand = log.handNo === t.handNo;
  const opps: Opp[] = [];
  t.seats.forEach((s, j) => {
    if (j === seat || !s.inHand || s.folded) return;
    const td = opt.tendencies?.(s.playerId) ?? POPULATION;
    const w = new Float64Array(NC);
    for (let k = 0; k < NC; k++) w[k] = dead[CA[k]] || dead[CB[k]] ? 0 : 1;
    if (sameHand) {
      for (const a of log.acts) {
        if (a.seat !== j) continue;
        const xs = a.street === "preflop" ? PRE : tableFor(a.street);
        for (let k = 0; k < NC; k++) if (w[k] > 0) w[k] *= likelihood(a, Math.max(0, xs[k]), td);
      }
    }
    const combos: number[] = [];
    for (let k = 0; k < NC; k++) if (w[k] > 1e-12) combos.push(k);
    combos.sort((x, y) => xNow[x] - xNow[y]);
    const cum = new Float64Array(combos.length);
    const rin = new Float64Array(NC);
    let tot = 0;
    for (let i = 0; i < combos.length; i++) { tot += w[combos[i]]; cum[i] = tot; }
    for (let i = 0; i < combos.length; i++) rin[combos[i]] = (cum[i] - w[combos[i]] / 2) / tot;
    // VPIP says how often a player enters; once he has entered voluntarily his range is already
    // narrowed above, so scaling his defence again would count the same evidence twice
    const entered = sameHand && log.acts.some((a) => a.seat === j && a.street === "preflop" && (a.kind === "call" || a.kind === "raise"));
    // over-callers are punished in full (bluffing less costs little); over-folders only cautiously,
    // since fold counts come mostly from spots where that player's range was weak anyway
    const tight = street !== "preflop" ? clamp(td.defense >= 1 ? td.defense : Math.pow(td.defense, 0.35), 0.4, 2.5)
      : entered ? 1 : clamp(td.vpip / POPULATION.vpip, 0.4, 2.5);
    opps.push({
      seat: j, canAct: !s.allIn, stack: s.stack, streetBet: s.streetBet, later: !s.allIn && !s.acted,
      td, tight, cum, combos: Int32Array.from(combos), rin,
    });
  });
  const nO = opps.length;
  if (nO === 0 || opps.some((o) => o.combos.length === 0)) return null;

  // ---- common samples: opponent combos + runout
  const N = opt.samples ?? (nO <= 2 ? 500 : nO <= 4 ? 360 : 240);
  const heroV = new Int32Array(N);
  const oppV = new Int32Array(N * nO);
  const oppR = new Float64Array(N * nO);
  const stamp = new Int32Array(52);
  let ns = 0;
  const full = [0, 0, 0, 0, 0, 0, 0];
  outer: for (let s = 0; s < N * 3 && ns < N; s++) {
    const id = s + 1;
    for (const c of hole) stamp[c] = id;
    for (const c of board) stamp[c] = id;
    for (let j = 0; j < nO; j++) {
      const o = opps[j];
      const tot = o.cum[o.cum.length - 1];
      let k = -1;
      for (let tries = 0; tries < 30; tries++) {
        const u = rnd() * tot;
        let lo = 0, hi = o.cum.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (o.cum[mid] < u) lo = mid + 1; else hi = mid; }
        const cand = o.combos[lo];
        if (stamp[CA[cand]] !== id && stamp[CB[cand]] !== id) { k = cand; break; }
      }
      if (k < 0) continue outer;
      stamp[CA[k]] = id; stamp[CB[k]] = id;
      oppR[ns * nO + j] = o.rin[k];
      oppV[ns * nO + j] = k; // temporarily the combo index
    }
    const b = board.slice();
    while (b.length < 5) { const c = Math.floor(rnd() * 52); if (stamp[c] !== id) { stamp[c] = id; b.push(c); } }
    for (let i = 0; i < 5; i++) full[2 + i] = b[i];
    full[0] = hole[0]; full[1] = hole[1];
    heroV[ns] = evaluate(full);
    for (let j = 0; j < nO; j++) {
      const k = oppV[ns * nO + j];
      full[0] = CA[k]; full[1] = CB[k];
      oppV[ns * nO + j] = evaluate(full);
    }
    ns++;
  }
  if (ns < 40) return null;

  /** hero's share of the pot against the opponents in `mask` (bit j = opps[j]) for sample s */
  const share = (s: number, mask: number): number => {
    const h = heroV[s];
    let ties = 1;
    for (let j = 0; j < nO; j++) {
      if (!(mask & (1 << j))) continue;
      const v = oppV[s * nO + j];
      if (v > h) return 0;
      if (v === h) ties++;
    }
    return 1 / ties;
  };
  const allMask = (1 << nO) - 1;
  const allInMask = opps.reduce((m, o, j) => (o.canAct ? m : m | (1 << j)), 0);

  // position (postflop order starts left of the button): hero acts last => in position
  const order = (i: number) => (i - t.dealer - 1 + t.seats.length) % t.seats.length;
  const ip = opps.every((o) => order(o.seat) < order(seat));
  const R = street === "river" ? 1 : clamp((ip ? 1 : 0.88) - 0.04 * (nO - 1), 0.7, 1);

  let eqHero = 0;
  for (let s = 0; s < ns; s++) eqHero += share(s, allMask);
  eqHero /= ns;

  const cands: Cand[] = [];
  const add = (action: Action, cat: Cand["cat"], ev: number, bluff = false, large = false) => cands.push({ action, cat, ev, w: 1, bluff, large });
  if (L.canFold) add({ kind: "fold" }, "fold", 0);

  // ---- check
  if (L.canCheck) {
    const later = opps.map((o, j) => (o.later ? j : -1)).filter((j) => j >= 0);
    const bet = Math.max(bb, Math.round(0.6 * P));
    const callB = Math.min(bet, S);
    let noBet = 0, callSum = 0;
    for (let s = 0; s < ns; s++) {
      const sh = share(s, allMask);
      let pNone = 1;
      for (const j of later) {
        const o = opps[j];
        const r = oppR[s * nO + j];
        const agg = (o.td.postAgg - 0.3) * 0.5;
        const pb = clamp(0.85 * sig((r - (0.62 - agg)) / 0.07) + (r < 0.25 ? 0.9 * o.td.bluff : 0), 0, 0.97);
        pNone *= 1 - pb;
      }
      noBet += pNone * R * sh * P;
      callSum += (1 - pNone) * ((callB >= S ? 1 : R) * sh * (P + bet + callB) - callB);
    }
    add({ kind: "check" }, "passive", (noBet + Math.max(0, callSum)) / ns);
  }

  // ---- call
  if (L.callAmount > 0) {
    const c = L.callAmount;
    const r = c >= S || opps.every((o) => !o.canAct || o.stack === 0) ? 1 : R;
    let sum = 0;
    for (let s = 0; s < ns; s++) sum += r * share(s, allMask) * (P + c);
    add({ kind: "call" }, "passive", sum / ns - c);
  }

  // ---- raises
  if (L.canRaise) {
    const targets = new Set<number>();
    const effStack = Math.min(hb + S, Math.max(...opps.map((o) => o.streetBet + o.stack)));
    if (street === "preflop") {
      const raised = cur > bb;
      if (!raised) {
        const limpers = sameHand ? log.acts.filter((a) => a.street === "preflop" && a.kind === "call" && a.raiseNo === 0).length : 0;
        targets.add(Math.round((2.5 + limpers) * bb));
      } else {
        const callers = sameHand ? log.acts.filter((a) => a.street === "preflop" && a.kind === "call" && a.raiseNo >= 1).length : 0;
        targets.add(Math.round(cur * (ip ? 3 : 3.6) + callers * cur));
      }
      if (effStack <= 30 * bb || cur >= 0.3 * effStack) targets.add(L.maxRaiseTo);
    } else if (cur === 0) {
      for (const f of [0.33, 0.66, 1]) targets.add(Math.max(bb, Math.round(f * P)));
      targets.add(L.maxRaiseTo);
    } else {
      for (const f of [0.7, 1.05]) targets.add(cur + Math.round(f * (P + L.callAmount)));
      targets.add(L.maxRaiseTo);
    }
    const seen = new Set<number>();
    const resp = opps.map((o, j) => (o.canAct ? j : -1)).filter((j) => j >= 0);
    const evalRaise = (X: number, defend: number): number => {
      const addC = X - hb;
      const heroAllIn = X >= hb + S;
      // price each responder must pay; minimum-defence split weighted toward the cheapest callers
      const bj = opps.map((o) => Math.min(X - o.streetBet, o.stack));
      const alpha = addC / (P + addC);
      const inv = resp.map((j) => Math.pow(1 / Math.max(1, bj[j]), 3));
      const invSum = inv.reduce((a, b) => a + b, 0) || 1;
      const cont = new Float64Array(nO);
      resp.forEach((j, i) => { cont[j] = clamp((1 - Math.pow(alpha, inv[i] / invSum)) * opps[j].tight * defend, 0.01, 0.98); });
      const nr = resp.length;
      let evSum = 0, rcSum = 0, rfSum = 0;
      const pc = new Float64Array(nO), pr = new Float64Array(nO);
      for (let s = 0; s < ns; s++) {
        let pAllFold = 1, pNoRaise = 1, prSum = 0;
        for (const j of resp) {
          const r = oppR[s * nO + j];
          pc[j] = sig((r - (1 - cont[j])) / 0.05);
          pr[j] = opps[j].stack > bj[j] ? pc[j] * sig((r - (1 - 0.3 * cont[j])) / 0.04) : 0;
          pAllFold *= 1 - pc[j];
          pNoRaise *= 1 - pr[j];
          prSum += pr[j];
        }
        // everyone who can respond folds: hero takes the pot (all-in opponents still see a showdown)
        if (allInMask === 0) evSum += pAllFold * P;
        // call subsets without a re-raise (allFold included when someone is already all in)
        for (let sub = 0; sub < 1 << nr; sub++) {
          if (sub === 0 && allInMask === 0) continue;
          let prob = 1, mask = allInMask, potAdd = 0, cover = 0;
          for (let i = 0; i < nr; i++) {
            const j = resp[i];
            if (sub & (1 << i)) { prob *= pc[j] - pr[j]; mask |= 1 << j; potAdd += bj[j]; cover = Math.max(cover, opps[j].streetBet + bj[j] - hb); }
            else prob *= 1 - pc[j];
          }
          if (prob < 1e-9) continue;
          for (let j = 0; j < nO; j++) if (allInMask & (1 << j)) cover = Math.max(cover, opps[j].streetBet - hb);
          const put = Math.min(addC, Math.max(0, cover));
          const allIn = heroAllIn || resp.every((j, i) => !(sub & (1 << i)) || bj[j] >= opps[j].stack);
          evSum += prob * ((allIn ? 1 : R) * share(s, mask) * (P + put + potAdd) - put);
        }
        // someone re-raises: hero answers once for all samples (call vs fold, summed below)
        if (prSum > 0) {
          const pAny = 1 - pNoRaise;
          for (const j of resp) {
            if (pr[j] <= 0) continue;
            const o = opps[j];
            const cap = o.streetBet + o.stack;
            let rTo = Math.min(cap, Math.round(2.8 * X));
            if (rTo > 0.6 * cap) rTo = cap;
            const matched = Math.min(rTo, hb + S);
            const extra = Math.max(0, matched - X);
            const allIn = heroAllIn || matched >= hb + S || matched >= cap;
            const pot = P + (X + extra - hb) + (matched - o.streetBet);
            const wgt = pAny * pr[j] / prSum;
            rcSum += wgt * ((allIn ? 1 : R) * share(s, allInMask | (1 << j)) * pot - (addC + extra));
            rfSum += wgt * -addC;
          }
        }
      }
      const facingForced = heroAllIn; // nothing left to decide after a re-raise
      return (evSum + (facingForced ? rcSum : Math.max(rcSum, rfSum))) / ns;
    };
    // model risk: opponents may defend more than assumed; deep stacks lean toward that worst case
    const depth = clamp((effStack / bb - 15) / 40, 0, 1);
    for (const raw of targets) {
      const X = Math.min(L.maxRaiseTo, Math.max(L.minRaiseTo, raw));
      if (seen.has(X)) continue;
      seen.add(X);
      const ev = evalRaise(X, DEFEND);
      const worst = evalRaise(X, DEFEND * 1.6);
      add({ kind: "raise", to: X }, "raise", ev - depth * 0.6 * Math.max(0, ev - worst), eqHero < 0.4, X - cur > 0.8 * P);
    }
  }
  if (cands.length === 1) return cands[0].action;

  // ---- mix
  const best = Math.max(...cands.map((c) => c.ev));
  const T = Math.max(0.1 * bb, 0.02 * P);
  for (const c of cands) {
    c.w = Math.exp((c.ev - best) / T);
    if (c.action.kind === "call") c.w *= P0.defense;
    if (c.cat === "raise") {
      c.w *= P0.aggression;
      if (c.bluff) c.w *= P0.bluff;
      if (c.large) c.w *= P0.largeBet;
    }
  }
  const cats = new Map<string, Cand[]>();
  for (const c of cands) cats.set(c.cat, [...(cats.get(c.cat) ?? []), c]);
  const mass = new Map<string, number>();
  for (const [k, cs] of cats) mass.set(k, Math.max(...cs.map((c) => c.w)));
  // postflop pure-bluff cap: more draw / blocker -> more room, more opponents -> less
  if (street !== "preflop" && eqHero < 0.4 && mass.has("raise")) {
    const d = drawScore(hole[0], hole[1], board);
    const blk = blocker(hole, board);
    const cap = clamp(0.25 + 0.4 * d + 0.15 * blk - 0.07 * (nO - 1), 0.1, 0.7);
    const Z = [...mass.values()].reduce((a, b) => a + b, 0);
    const r = mass.get("raise")! / Z;
    if (r > cap) {
      const rest = Z - mass.get("raise")!;
      mass.set("raise", rest > 0 ? (cap / (1 - cap)) * rest : mass.get("raise")!);
    }
  }
  const Z = [...mass.values()].reduce((a, b) => a + b, 0);
  let u = rnd() * Z;
  for (const [k, cs] of cats) {
    const m = mass.get(k)!;
    if (u <= m || k === [...cats.keys()].at(-1)) {
      const inner = cs.reduce((a, c) => a + c.w, 0);
      let v = rnd() * inner;
      for (const c of cs) if ((v -= c.w) <= 0) return c.action;
      return cs[cs.length - 1].action;
    }
    u -= m;
  }
  return cands[cands.length - 1].action;
}

/** 1 when hero holds the ace of a suit with 3+ cards on board (or a card pairing the top board card), else 0..0.5 */
function blocker(hole: readonly Card[], board: readonly Card[]): number {
  const suits = [0, 0, 0, 0];
  for (const c of board) suits[c & 3]++;
  for (const c of hole) if (c >> 2 === 12 && suits[c & 3] >= 3) return 1;
  const top = Math.max(...board.map((c) => c >> 2));
  return hole.some((c) => c >> 2 === top) ? 0.5 : 0;
}
