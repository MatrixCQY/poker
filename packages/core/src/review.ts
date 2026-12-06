// Hand review (手牌复盘) and personal statistics (个人数据), computed from HandRecords.
// Pure functions: the client runs them on hands fetched from the server (and cached on the device).
import { type Card } from "./cards.ts";
import { CAT_NAMES, categoryOf, evaluate } from "./evaluator.ts";
import type { HandAction, HandRecord } from "./history.ts";

// ------------------------------------------------------------------ replay

export interface ReplaySeat {
  seat: number;
  name: string;
  isBot: boolean;
  stack: number;
  /** chips in front of the player on the current street */
  bet: number;
  folded: boolean;
  allIn: boolean;
  /** visible hole cards at this step (-1 = unknown card of a partially shown hand) */
  hole: Card[];
  /** what this player did last on the current street, for the seat label */
  label: string | null;
  won: number;
}

export interface ReplayStep {
  street: "preflop" | "flop" | "turn" | "river" | "showdown";
  board: Card[];
  /** chips collected in the middle (excludes bets still in front of players) */
  pot: number;
  seats: ReplaySeat[];
  /** index into HandRecord.actions this step applied, -1 for deal / street / result steps */
  actionIndex: number;
  actor: number | null;
  /** short description shown under the table */
  text: string;
  /** hero decisions, new streets and the result: what 上/下个关键点 jumps between */
  key: boolean;
}

const BOARD_AT = { preflop: 0, flop: 3, turn: 4, river: 5 } as const;
const STREET_CN = { preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌", showdown: "结算" } as const;
const isBlind = (a: HandAction) => a.kind === "sb" || a.kind === "bb" || a.kind === "ante";

/**
 * Rebuild the table after every action. Step 0 is "blinds posted"; each later step applies one action,
 * a street change collects the bets and deals the board, the last step settles the hand.
 */
export function replaySteps(h: HandRecord, heroId: string | null): ReplayStep[] {
  const seats: ReplaySeat[] = h.players.map((p) => ({
    seat: p.seat, name: p.name, isBot: p.isBot, stack: p.startStack, bet: 0, folded: false, allIn: false,
    hole: p.playerId === heroId ? p.hole : [], label: null, won: 0,
  }));
  const at = (seat: number) => seats.find((s) => s.seat === seat)!;
  const name = (seat: number) => at(seat).name;
  const hero = h.players.find((p) => p.playerId === heroId)?.seat ?? -1;
  let pot = 0;
  let street = "preflop" as ReplayStep["street"]; // widened: deal() reassigns it inside a closure
  const steps: ReplayStep[] = [];
  const snap = (actionIndex: number, actor: number | null, text: string, key: boolean) => steps.push({
    street, board: street === "showdown" ? h.board : h.board.slice(0, BOARD_AT[street]), pot,
    seats: seats.map((s) => ({ ...s, hole: [...s.hole] })), actionIndex, actor, text, key,
  });
  const collect = () => { for (const s of seats) { pot += s.bet; s.bet = 0; s.label = null; } };
  const deal = (to: "flop" | "turn" | "river") => {
    collect();
    street = to;
    snap(-1, null, STREET_CN[to], true);
  };

  let i = 0;
  // blinds and antes form the starting picture
  for (; i < h.actions.length && isBlind(h.actions[i]); i++) {
    const a = h.actions[i]; const s = at(a.seat);
    s.stack -= a.amount;
    if (a.kind === "ante") pot += a.amount; else { s.bet += a.amount; s.label = a.kind === "sb" ? "小盲" : "大盲"; }
    if (a.allIn) s.allIn = true;
  }
  snap(-1, null, `发牌 · 盲注 ${h.sb}/${h.bb}`, true);

  for (; i < h.actions.length; i++) {
    const a = h.actions[i];
    if (a.street !== street && a.street in BOARD_AT && a.kind !== "refund") {
      // deal every street up to this one (a street can pass with no actions only when all-in, handled below)
      for (const st of ["flop", "turn", "river"] as const) if (BOARD_AT[st] > BOARD_AT[street as "preflop"] && BOARD_AT[st] <= BOARD_AT[a.street as "flop"]) deal(st);
    }
    const s = at(a.seat);
    const facing = Math.max(...seats.map((x) => x.bet));
    let text = "";
    switch (a.kind) {
      case "fold": s.folded = true; s.label = "弃牌"; text = `${s.name} 弃牌`; break;
      case "check": s.label = "过牌"; text = `${s.name} 过牌`; break;
      case "call": s.stack -= a.amount; s.bet += a.amount; s.label = a.allIn ? "全下" : "跟注"; text = `${s.name} 跟注 ${a.amount}`; break;
      case "raise": {
        s.stack -= a.amount; s.bet += a.amount;
        const verb = facing === 0 ? "下注" : "加注到";
        s.label = a.allIn ? "全下" : facing === 0 ? "下注" : "加注";
        text = `${s.name} ${a.allIn ? "全下" : verb} ${a.to}`;
        break;
      }
      case "refund": s.stack += a.amount; s.bet = Math.max(0, s.bet - a.amount); text = `退回 ${s.name} 未被跟注的 ${a.amount}`; break;
      default: s.stack -= a.amount; s.bet += a.amount; text = `${s.name} ${a.kind}`;
    }
    if (a.allIn) s.allIn = true;
    snap(i, a.seat, text, a.seat === hero && !a.auto && a.kind !== "refund");
  }

  // all-in runouts: remaining streets dealt with nobody acting
  if (!h.byFold) for (const st of ["flop", "turn", "river"] as const) if (BOARD_AT[st] > BOARD_AT[street as "preflop"] && h.board.length >= BOARD_AT[st]) deal(st);

  // result: everyone's cards that were shown, chips pushed to winners
  collect();
  street = "showdown";
  for (const p of h.players) {
    const s = at(p.seat);
    s.hole = p.hole;
    s.won = p.won;
    s.stack = p.endStack;
    s.label = p.won > 0 ? (p.handName && !h.byFold ? p.handName : "赢") : s.folded ? "弃牌" : p.handName ?? null;
  }
  const winners = h.players.filter((p) => p.won > 0);
  pot = 0;
  snap(-1, null, winners.map((w) => `${name(w.seat)} 赢得 ${w.won}${w.handName && !h.byFold ? `（${w.handName}）` : ""}`).join("，") || "结算", true);
  return steps;
}

// ------------------------------------------------------------------ positions

/** position names for every seat in the hand (BTN / SB / BB, then UTG … CO going backwards from the button) */
export function positions(h: HandRecord): Map<number, string> {
  const out = new Map<number, string>();
  const sb = h.actions.find((a) => a.kind === "sb")?.seat;
  const bb = h.actions.find((a) => a.kind === "bb")?.seat;
  const order = h.players.map((p) => p.seat).sort((a, b) => a - b);
  // clockwise from the seat after the dealer
  const start = order.findIndex((s) => s > h.dealer);
  const cw = [...order.slice(start < 0 ? 0 : start), ...order.slice(0, start < 0 ? 0 : start)];
  if (sb !== undefined) out.set(sb, "SB");
  if (bb !== undefined) out.set(bb, "BB");
  if (!out.has(h.dealer)) out.set(h.dealer, "BTN");
  // players after the BB up to (not including) the button
  const afterBB = cw.slice(cw.indexOf(bb ?? cw[1]) + 1).filter((s) => !out.has(s));
  const tail = ["LJ", "HJ", "CO"];
  const m = afterBB.length;
  const names = m <= 3 ? tail.slice(3 - m) : [...Array.from({ length: m - 3 }, (_, k) => (k === 0 ? "UTG" : `UTG+${k}`)), ...tail];
  afterBB.forEach((s, k) => out.set(s, names[k]));
  return out;
}

export const POSITION_ORDER = ["UTG", "UTG+1", "UTG+2", "UTG+3", "UTG+4", "LJ", "HJ", "CO", "BTN", "SB", "BB"];

// ------------------------------------------------------------------ statistics

export interface Ratio { n: number; d: number }
export interface StreetStats { bet: number; raise: number; call: number; check: number; fold: number }
export interface PositionStats { hands: number; netBB: number; vpip: Ratio; pfr: Ratio }

export interface PlayerStats {
  hands: number;
  handsWon: number;
  net: number;
  netBB: number;
  /** bb per 100 hands, with a 95% normal-approximation half-width (1.96 · s · 100 / √n) */
  bb100: number;
  bb100Ci: number;
  /** cumulative net in BB after each hand: total / went to showdown / did not */
  curve: { t: number; total: number; sd: number; nonSd: number }[];
  vpip: Ratio; pfr: Ratio; threeBet: Ratio; foldTo3Bet: Ratio;
  cbet: Ratio; foldToCbet: Ratio;
  wtsd: Ratio; wsd: Ratio; wwsf: Ratio;
  /** (bets + raises) / calls after the flop */
  af: number;
  streets: Record<"preflop" | "flop" | "turn" | "river", StreetStats>;
  positions: Record<string, PositionStats>;
  /** made hands at the end of the hand (board complete, not folded): category name → count */
  bigHands: Record<string, number>;
  biggestWin: { hand: HandRecord; net: number } | null;
  biggestLoss: { hand: HandRecord; net: number } | null;
}

const r0 = (): Ratio => ({ n: 0, d: 0 });
export const pct = (r: Ratio) => (r.d ? r.n / r.d : NaN);

export interface HeroHand { hand: HandRecord; heroId: string }

export function computeStats(list: readonly HeroHand[]): PlayerStats {
  const st: PlayerStats = {
    hands: 0, handsWon: 0, net: 0, netBB: 0, bb100: 0, bb100Ci: 0, curve: [],
    vpip: r0(), pfr: r0(), threeBet: r0(), foldTo3Bet: r0(), cbet: r0(), foldToCbet: r0(),
    wtsd: r0(), wsd: r0(), wwsf: r0(), af: 0,
    streets: { preflop: s0(), flop: s0(), turn: s0(), river: s0() },
    positions: {}, bigHands: {}, biggestWin: null, biggestLoss: null,
  };
  let agg = 0, calls = 0, sum = 0, sumSq = 0, cum = 0, cumSd = 0, cumNon = 0;
  const sorted = [...list].sort((a, b) => a.hand.endedAt - b.hand.endedAt);

  for (const { hand: h, heroId } of sorted) {
    const me = h.players.find((p) => p.playerId === heroId);
    if (!me || !h.bb) continue;
    const seat = me.seat;
    st.hands++;
    if (me.won > 0) st.handsWon++;
    const nbb = me.net / h.bb;
    st.net += me.net; st.netBB += nbb; sum += nbb; sumSq += nbb * nbb;

    const pos = positions(h).get(seat) ?? "?";
    const ps = (st.positions[pos] ??= { hands: 0, netBB: 0, vpip: r0(), pfr: r0() });
    ps.hands++; ps.netBB += nbb;

    // walk the actions with the street bet level, so a "raise" from 0 counts as a bet
    const bets = new Map<number, number>();
    let street: HandAction["street"] = "preflop";
    let level = 0;
    let pfRaises = 0;
    let lastPfRaiser = -1;
    let heroPfDecision = false, heroVoluntary = false, heroRaisedPf = false;
    let threeBetSeen = false, opened = false, facing3BetSeen = false;
    let flopBetBy = -1;
    let heroCbetOpp = false, heroFacedCbet = false;
    for (const a of h.actions) {
      if (a.street !== street) { street = a.street; bets.clear(); level = 0; }
      if (a.kind === "ante") continue;
      if (a.kind === "sb" || a.kind === "bb") { bets.set(a.seat, a.amount); level = Math.max(level, a.amount); continue; }
      if (a.kind === "refund") continue;
      const isHero = a.seat === seat && !a.auto;
      const wasLevel = level;
      if (a.kind === "call" || a.kind === "raise") { bets.set(a.seat, (bets.get(a.seat) ?? 0) + a.amount); level = Math.max(level, bets.get(a.seat)!); }
      const isBet = a.kind === "raise" && wasLevel === 0;
      if (street === "preflop") {
        if (isHero) {
          heroPfDecision = true;
          if (a.kind === "call" || a.kind === "raise") heroVoluntary = true;
          if (a.kind === "raise") heroRaisedPf = true;
          if (pfRaises === 1 && !threeBetSeen) { threeBetSeen = true; st.threeBet.d++; if (a.kind === "raise") st.threeBet.n++; }
          if (opened && pfRaises >= 2 && !facing3BetSeen) { facing3BetSeen = true; st.foldTo3Bet.d++; if (a.kind === "fold") st.foldTo3Bet.n++; }
          if (a.kind === "raise" && pfRaises === 0) opened = true;
        }
        if (a.kind === "raise") { pfRaises++; lastPfRaiser = a.seat; }
      } else if (street === "flop") {
        if (isHero && lastPfRaiser === seat && !heroCbetOpp && wasLevel === 0) { heroCbetOpp = true; st.cbet.d++; if (isBet) st.cbet.n++; }
        if (isHero && flopBetBy >= 0 && flopBetBy === lastPfRaiser && flopBetBy !== seat && !heroFacedCbet) {
          heroFacedCbet = true; st.foldToCbet.d++; if (a.kind === "fold") st.foldToCbet.n++;
        }
        if (isBet && flopBetBy < 0) flopBetBy = a.seat;
      }
      if (isHero && street !== "showdown" && street !== "idle") {
        const ss = st.streets[street as keyof PlayerStats["streets"]];
        if (isBet) ss.bet++; else if (a.kind === "raise") ss.raise++; else if (a.kind === "call") ss.call++; else if (a.kind === "check") ss.check++; else if (a.kind === "fold") ss.fold++;
        if (street !== "preflop") { if (a.kind === "raise") agg++; else if (a.kind === "call") calls++; }
      }
    }
    if (heroPfDecision) {
      st.vpip.d++; st.pfr.d++; ps.vpip.d++; ps.pfr.d++;
      if (heroVoluntary) { st.vpip.n++; ps.vpip.n++; }
      if (heroRaisedPf) { st.pfr.n++; ps.pfr.n++; }
    }

    // showdown / flop outcomes
    const sawFlop = h.board.length >= 3 && !foldedBefore(h, seat, "flop");
    const showdown = !h.byFold && !me.folded;
    if (sawFlop) {
      st.wtsd.d++; st.wwsf.d++;
      if (showdown) st.wtsd.n++;
      if (me.won > 0) st.wwsf.n++;
    }
    if (showdown) { st.wsd.d++; if (me.won > 0) st.wsd.n++; }
    if (!me.folded && h.board.length === 5 && me.hole.length === 2 && me.hole.every((c) => c >= 0)) {
      const strength = evaluate([...me.hole, ...h.board]);
      const cat = categoryOf(strength);
      const name = cat === 8 && ((strength >> 16) & 0xf) === 12 ? "皇家同花顺" : CAT_NAMES[cat];
      if (cat >= 6) st.bigHands[name] = (st.bigHands[name] ?? 0) + 1;
    }

    cum += nbb;
    if (showdown) cumSd += nbb; else cumNon += nbb;
    st.curve.push({ t: h.endedAt, total: cum, sd: cumSd, nonSd: cumNon });
    if (!st.biggestWin || me.net > st.biggestWin.net) st.biggestWin = { hand: h, net: me.net };
    if (!st.biggestLoss || me.net < st.biggestLoss.net) st.biggestLoss = { hand: h, net: me.net };
  }
  const n = st.hands;
  if (n) {
    st.bb100 = (sum / n) * 100;
    const v = n > 1 ? (sumSq - (sum * sum) / n) / (n - 1) : 0;
    st.bb100Ci = (1.96 * Math.sqrt(Math.max(0, v)) * 100) / Math.sqrt(n);
  }
  st.af = calls ? agg / calls : agg ? Infinity : 0;
  if (st.biggestWin && st.biggestWin.net <= 0) st.biggestWin = null;
  if (st.biggestLoss && st.biggestLoss.net >= 0) st.biggestLoss = null;
  return st;
}

function s0(): StreetStats { return { bet: 0, raise: 0, call: 0, check: 0, fold: 0 }; }

/** did `seat` fold before `street` began? */
function foldedBefore(h: HandRecord, seat: number, street: "flop" | "turn" | "river"): boolean {
  const order = ["preflop", "flop", "turn", "river"];
  return h.actions.some((a) => a.seat === seat && a.kind === "fold" && order.indexOf(a.street) < order.indexOf(street));
}
