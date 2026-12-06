// Plain-text hand history (导出牌谱), in the familiar online-poker layout so people and LLMs can read it
// without knowing the card encoding. Pure: works on the hands the client already has, so it never shows
// more than the player was allowed to see (others' cards only when shown down).
import { type Card, cardStr } from "./cards.ts";
import type { HandRecord } from "./history.ts";
import { positions } from "./review.ts";

const STREETS = ["flop", "turn", "river"] as const;
const BOARD_AT = { preflop: 0, flop: 3, turn: 4, river: 5 } as const;
const cards = (cs: readonly Card[]) => `[${cs.map((c) => (c < 0 ? "??" : cardStr(c))).join(" ")}]`;
const p2 = (n: number) => String(n).padStart(2, "0");
const stamp = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const bbs = (n: number, bb: number) => `${n > 0 ? "+" : ""}${+(n / bb).toFixed(2)} BB`;

export function handText(h: HandRecord, heroId: string | null, roomId?: string): string {
  const pos = positions(h);
  const bySeat = new Map(h.players.map((p) => [p.seat, p]));
  const who = (seat: number) => { const p = bySeat.get(seat); return !p ? `Seat ${seat}` : p.playerId === heroId ? "Hero" : p.name; };
  const out: string[] = [];

  out.push(`Hand #${h.handNo}${roomId ? ` · Room ${roomId}` : ""} · No-Limit Hold'em ${h.sb}/${h.bb} · ${stamp(h.endedAt || h.startedAt)}`);
  out.push(`Button: Seat ${h.dealer}`);
  for (const p of [...h.players].sort((a, b) => a.seat - b.seat)) {
    const name = p.playerId === heroId ? `Hero (${p.name})` : p.name;
    const tags = [pos.get(p.seat), p.isBot ? "bot" : ""].filter(Boolean).join(", ");
    out.push(`Seat ${p.seat}: ${name}${tags ? ` [${tags}]` : ""} — ${p.startStack} chips`);
  }

  let pot = 0;
  let street: keyof typeof BOARD_AT = "preflop";
  let level = 0; // highest bet on the current street
  const deal = (to: (typeof STREETS)[number]) => {
    street = to;
    level = 0;
    const shown = to === "flop" ? cards(h.board.slice(0, 3)) : `${cards(h.board.slice(0, BOARD_AT[to] - 1))} ${cards([h.board[BOARD_AT[to] - 1]])}`;
    out.push(`*** ${to.toUpperCase()} *** ${shown} (pot ${pot})`);
  };
  const dealUpTo = (to: keyof typeof BOARD_AT) => {
    for (const st of STREETS) if (BOARD_AT[st] > BOARD_AT[street] && BOARD_AT[st] <= BOARD_AT[to] && h.board.length >= BOARD_AT[st]) deal(st);
  };

  out.push("*** HOLE CARDS ***");
  const hero = h.players.find((p) => p.playerId === heroId);
  if (hero?.hole.length) out.push(`Dealt to Hero ${cards(hero.hole)}`);

  for (const a of h.actions) {
    if (a.kind !== "refund" && a.street in BOARD_AT && a.street !== street) dealUpTo(a.street as keyof typeof BOARD_AT);
    const n = who(a.seat);
    const allIn = a.allIn ? " and is all-in" : "";
    if (a.kind === "refund") { pot -= a.amount; out.push(`Uncalled bet (${a.amount}) returned to ${n}`); continue; }
    pot += a.amount;
    switch (a.kind) {
      case "ante": out.push(`${n}: posts the ante ${a.amount}${allIn}`); break;
      case "sb": out.push(`${n}: posts small blind ${a.amount}${allIn}`); level = Math.max(level, a.to); break;
      case "bb": out.push(`${n}: posts big blind ${a.amount}${allIn}`); level = Math.max(level, a.to); break;
      case "fold": out.push(`${n}: folds${a.auto ? " (timed out)" : ""}`); break;
      case "check": out.push(`${n}: checks${a.auto ? " (timed out)" : ""}`); break;
      case "call": out.push(`${n}: calls ${a.amount}${allIn}`); break;
      case "raise":
        out.push(level === 0 ? `${n}: bets ${a.amount}${allIn}` : `${n}: raises ${a.to - level} to ${a.to}${allIn}`);
        level = a.to;
        break;
    }
  }
  // all-in runout: the rest of the board came with nobody acting
  if (!h.byFold) dealUpTo("river");

  if (!h.byFold) {
    out.push("*** SHOWDOWN ***");
    for (const p of h.players) {
      if (p.folded || !p.hole.length) continue;
      out.push(`${who(p.seat)}: shows ${cards(p.hole)}${p.handName ? ` (${p.handName})` : ""}`);
    }
  }

  out.push("*** SUMMARY ***");
  out.push(`Total pot ${h.pot}`);
  if (h.boards && h.boards.length > 1) h.boards.forEach((b, k) => out.push(`Board run ${k + 1}: ${cards(b)}`));
  else if (h.board.length) out.push(`Board ${cards(h.board)}`);
  for (const p of [...h.players].sort((a, b) => a.seat - b.seat)) {
    const bits: string[] = [];
    if (p.hole.length && (p.playerId !== heroId || p.folded)) bits.push(`had ${cards(p.hole)}`);
    if (p.folded) bits.push("folded");
    else if (p.mucked) bits.push("mucked");
    if (p.won > 0) bits.push(`won ${p.won}${p.handName && !h.byFold ? ` with ${p.handName}` : ""}`);
    out.push(`Seat ${p.seat}: ${who(p.seat)}${bits.length ? ` ${bits.join(", ")}` : ""} · net ${p.net > 0 ? "+" : ""}${p.net} (${bbs(p.net, h.bb)})`);
  }
  return out.join("\n");
}

/** several hands, oldest first (the order they were played) */
export function handsText(list: readonly { hand: HandRecord; heroId: string; roomId?: string }[]): string {
  return [...list].sort((a, b) => a.hand.endedAt - b.hand.endedAt).map((x) => handText(x.hand, x.heroId, x.roomId)).join("\n\n\n");
}
