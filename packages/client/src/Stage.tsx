// Presentation timing for a hand: all-in runouts reveal the board street by street (hole cards are
// already face up), the river waits a beat longer, and results appear only when the board is complete.
// Also: chip flights (bets -> pot at street end, pot -> winners) and the hero's live hand hint.
import { useEffect, useMemo, useRef, useState } from "react";
import { type Card, type GameEvent, type TableView, equity, evaluate, handName, makeRng } from "@poker/core";
import { sfx } from "./sound.ts";

const PRE_REVEAL_MS = 700; // hole cards are shown, then the first street comes
const STREET_MS = 900; // desktop build: >= 0.8s per street
const RIVER_SUSPENSE_MS = 780; // desktop build: river waits ~0.78s longer

/** Returns how many board cards to draw and whether results may be shown yet. */
export function useRunoutStage(batch: { seq: number; events: GameEvent[] }, v: TableView) {
  const [shown, setShown] = useState(v.board.length);
  const [resultOk, setResultOk] = useState(true);
  useEffect(() => {
    const streets = batch.events.filter((e): e is Extract<GameEvent, { t: "street" }> => e.t === "street");
    const result = batch.events.find((e): e is Extract<GameEvent, { t: "result" }> => e.t === "result");
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (result && !result.result.byFold && streets.length > 0) {
      const first = streets[0];
      setShown(first.board.length - (first.street === "flop" ? 3 : 1));
      setResultOk(false);
      let t = PRE_REVEAL_MS;
      for (const st of streets) {
        if (st.street === "river") t += RIVER_SUSPENSE_MS;
        const n = st.board.length;
        timers.push(setTimeout(() => { setShown(n); sfx.card(); }, t));
        t += STREET_MS;
      }
      timers.push(setTimeout(() => setResultOk(true), t - STREET_MS / 2));
    } else {
      setShown(v.board.length);
      setResultOk(true);
    }
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch.seq]);
  return { boardShown: Math.min(shown, v.board.length), resultVisible: resultOk };
}

/**
 * Chip flights over the felt: when a street closes, each seat's bet slides into the pot; when the
 * result is visible, the pot slides to the winner(s). Uses the previous snapshot's bets.
 */
export function useChipFlights(feltRef: React.RefObject<HTMLDivElement | null>, batch: { seq: number; events: GameEvent[] }, v: TableView, resultVisible: boolean) {
  const prevBets = useRef<number[]>(v.seats.map((s) => s.streetBet));
  const pendingWin = useRef<number[] | null>(null);

  const fly = (fromSel: string, toSel: string, delay = 0) => {
    const felt = feltRef.current;
    const a = felt?.querySelector<HTMLElement>(fromSel);
    const b = felt?.querySelector<HTMLElement>(toSel);
    if (!felt || !a || !b) return;
    const f = felt.getBoundingClientRect(); const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
    const x0 = ra.left + ra.width / 2 - f.left, y0 = ra.top + ra.height / 2 - f.top;
    const x1 = rb.left + rb.width / 2 - f.left, y1 = rb.top + rb.height / 2 - f.top;
    for (let k = 0; k < 3; k++) {
      const chip = document.createElement("i");
      chip.className = "chip-fly";
      chip.style.cssText = `left:${x0}px;top:${y0}px`;
      felt.appendChild(chip);
      chip.animate(
        [{ transform: "translate(-50%,-50%)", opacity: 0 }, { transform: "translate(-50%,-50%)", opacity: 1, offset: 0.1 },
          { transform: `translate(calc(-50% + ${x1 - x0}px), calc(-50% + ${y1 - y0}px))`, opacity: 1, offset: 0.9 },
          { transform: `translate(calc(-50% + ${x1 - x0}px), calc(-50% + ${y1 - y0}px))`, opacity: 0 }],
        { duration: 520, delay: delay + k * 60, easing: "cubic-bezier(.3,.7,.3,1)", fill: "both" },
      ).onfinish = () => chip.remove();
    }
  };

  useEffect(() => {
    const closes = batch.events.some((e) => e.t === "street" || e.t === "result");
    if (closes) {
      prevBets.current.forEach((bet, seat) => { if (bet > 0) fly(`[data-seat="${seat}"] .plate`, ".pot-box"); });
      if (prevBets.current.some((b) => b > 0)) sfx.chip();
    }
    const res = batch.events.find((e): e is Extract<GameEvent, { t: "result" }> => e.t === "result");
    if (res) pendingWin.current = [...new Set(res.result.winners.map((w) => w.seat))];
    prevBets.current = v.seats.map((s) => s.streetBet);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch.seq]);

  useEffect(() => {
    if (!resultVisible || !pendingWin.current) return;
    for (const seat of pendingWin.current) fly(".pot-box", `[data-seat="${seat}"] .plate`, 120);
    pendingWin.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultVisible, batch.seq]);
}

/** Current made hand + equity vs random hands for the hero (like the desktop's insight, 1500 MC samples). */
export function useHandHint(v: TableView, enabled: boolean) {
  const me = v.mySeat >= 0 ? v.seats[v.mySeat] : null;
  // own cards are always fully visible to the owner
  const hole = me?.hole && me.hole.every((c) => c !== null) ? (me.hole as number[]) : null;
  const opps = v.seats.filter((s) => s.inHand && !s.folded && s.index !== v.mySeat).length;
  const key = `${hole?.join(",")}|${v.board.join(",")}|${opps}`;
  return useMemo(() => {
    if (!enabled || !hole || hole.length !== 2 || !me?.inHand || me.folded || opps === 0) return null;
    const cards: Card[] = [...hole, ...v.board];
    const name = cards.length >= 5 ? handName(evaluate(cards)) : hole[0] >> 2 === hole[1] >> 2 ? "口袋对" : (hole[0] & 3) === (hole[1] & 3) ? "同花两张" : "高牌";
    const eq = equity(hole, v.board, Array.from({ length: opps }, () => ({ aggression: 0 as const })), 1500, makeRng(hole[0] * 53 + hole[1] + v.board.length));
    return { name, eq };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
}
