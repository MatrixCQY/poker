import type React from "react";
import { createPortal } from "react-dom";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

export type LayoutMode = "desk" | "land" | "port";

/**
 * Layout follows the real box, not the device: window drags, split-screen, rotation and
 * on-screen keyboards all just change width/height. rAF-throttled; same value => no re-render.
 */
export function useLayoutMode(ref: RefObject<HTMLElement | null>): LayoutMode {
  const [mode, setMode] = useState<LayoutMode>("desk");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    // desk needs room for a 400px side panel next to a usable table; otherwise any clearly-wide box
    // (phone landscape, tablet landscape, small laptop window) gets the table + right-hand action column
    const decide = (w: number, h: number): LayoutMode => (w >= 1180 && h >= 560 ? "desk" : w > h * 1.15 ? "land" : "port");
    const ro = new ResizeObserver(([e]) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setMode(decide(e.contentRect.width, e.contentRect.height)));
    });
    ro.observe(el);
    const r = el.getBoundingClientRect();
    setMode(decide(r.width, r.height));
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, [ref]);
  return mode;
}
import { type Card as C, type RoomInfo, type SeatView, BOT_LEVELS, BOT_STYLES, PROFILES, RANKS, botTag } from "@poker/core";
import type { Connection } from "./net.ts";
import type { Live } from "./App.tsx";
import { Panels, playerColor } from "./Panels.tsx";
import { EmoteMenu, FxLayer, PropMenu, isChatBubbleOn, setChatBubbleOn } from "./Fx.tsx";
import { type SoundGroup, isMuted, isSoundOn, setMuted, setSoundOn } from "./sound.ts";
import { useChipFlights, useHandHint, useRunoutStage } from "./Stage.tsx";

export const fmt = (n: number) => n.toLocaleString("en-US");

// amounts in chips, big blinds, or real money ($, only when the room sets a rate) - per-device preference
export type AmountMode = "chips" | "bb" | "cash";
let amountMode: AmountMode = (() => {
  try {
    const m = localStorage.getItem("poker.amountMode");
    if (m === "chips" || m === "bb" || m === "cash") return m;
    return localStorage.getItem("poker.bbmode") === "1" ? "bb" : "chips"; // the old chips/BB switch
  } catch { return "chips"; }
})();
/** the current room's money per 1000 chips (0 = no conversion); set by Table on every render */
let cashRate = 0;
export const setCashRate = (r: number | undefined) => { cashRate = r && r > 0 ? r : 0; };
const modeSubs = new Set<() => void>();
export function useAmountMode(): [AmountMode, () => void] {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((x) => x + 1); modeSubs.add(f); return () => { modeSubs.delete(f); }; }, []);
  const cycle = () => {
    amountMode = amountMode === "chips" ? "bb" : amountMode === "bb" && cashRate ? "cash" : "chips";
    try { localStorage.setItem("poker.amountMode", amountMode); } catch { /* */ }
    modeSubs.forEach((f) => f());
  };
  return [amountMode === "cash" && !cashRate ? "chips" : amountMode, cycle];
}
export const fmtCash = (x: number) => "$" + x.toFixed(2);
export const toCash = (chips: number, rate = cashRate) => (chips * rate) / 1000;
export const money = (n: number, bb: number) =>
  amountMode === "cash" && cashRate ? fmtCash(toCash(n))
  : amountMode === "bb" && bb > 0 ? (n / bb).toFixed(n % bb === 0 ? 0 : 1) + " BB"
  : fmt(n);
/** a gain / loss in the current mode: +1,000 / +100 BB / +$25.00 */
export function signedMoney(n: number, bb: number): string {
  if (amountMode === "cash" && cashRate) { const x = toCash(n); return x > 0 ? "+" + fmtCash(x) : x < 0 ? "−" + fmtCash(-x) : "$0.00"; }
  if (amountMode === "bb" && bb > 0) { const a = Math.abs(n / bb).toFixed(n % bb === 0 ? 0 : 1); return n > 0 ? "+" + a + " BB" : n < 0 ? "−" + a + " BB" : "0"; }
  return signed(n);
}
export const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : "0");
export const tone = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : "flat");
// Solid suit pips drawn as SVG (filled hearts/diamonds; fonts lack consistent solid glyphs).
const SUIT_PATHS = [
  // clubs
  "M12 2.6a4.1 4.1 0 0 0-3.7 5.9A4.1 4.1 0 1 0 10.6 15c-.3 2.1-1.2 3.8-2.7 5.2h8.2c-1.5-1.4-2.4-3.1-2.7-5.2a4.1 4.1 0 1 0 2.3-6.5A4.1 4.1 0 0 0 12 2.6z",
  // diamonds
  "M12 2.2 19.2 12 12 21.8 4.8 12z",
  // hearts
  "M12 21.2S3.6 15.8 3.6 9.6A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8.4 2.6c0 6.2-8.4 11.6-8.4 11.6z",
  // spades
  "M12 2.4C9 6.4 4.1 9.2 4.1 13.6c0 2.5 2 4.4 4.4 4.4 1.3 0 2.4-.5 3.1-1.4-.2 1.9-1.1 3.5-2.6 4.6h6c-1.5-1.1-2.4-2.7-2.6-4.6.7.9 1.8 1.4 3.1 1.4 2.4 0 4.4-1.9 4.4-4.4 0-4.4-4.9-7.2-7.9-11.2z",
];
export function Pip({ suit, className }: { suit: number; className?: string }) {
  return <svg className={className ?? "pip"} viewBox="0 0 24 24" aria-hidden><path d={SUIT_PATHS[suit & 3]} fill="currentColor" /></svg>;
}
const SUIT_NAME = ["梅花", "方块", "红桃", "黑桃"];

export function Card({ c, size = "md", dim }: { c: C | null; size?: "sm" | "md" | "lg"; dim?: boolean }) {
  if (c === null) return <div className={`pcard back ${size}`} />;
  return (
    <div className={`pcard ${size} suit-${c & 3}${dim ? " dim" : ""}`} role="img" aria-label={`${SUIT_NAME[c & 3]}${RANKS[c >> 2].replace("T", "10")}`}>
      <span className="r">{RANKS[c >> 2].replace("T", "10")}</span>
      <Pip suit={c & 3} className="s" />
    </div>
  );
}

function useNow(ms = 250) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

/** must match the server (PRE_ACTION_GRACE_MS in server/src/room.ts): only used to draw the countdown bar */
const PRE_ACTION_GRACE_MS = 2_000;
const ACT: Record<string, string> = { fold: "弃牌", check: "过牌", call: "跟注", raise: "加注", allin: "全下" };

function hms(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, "0")).join(":");
}

export function Table({ live, conn, onLeave, skinPicker }: {
  live: Live; conn: Connection; onLeave: () => void; skinPicker: ReactNode;
}) {
  const v = live.view!;
  const room = live.room;
  setCashRate(v.config.cashPer1000);
  useAmountMode(); // re-render the whole table when the amount display mode changes
  const now = useNow();
  const serverNow = room?.paused || now + conn.clockOffset;
  // a table of bots and one human can be paused, like a single-player game
  const canPause = !!room?.running && v.mySeat >= 0 && v.seats.filter((s) => s.occupied && !s.isBot).length === 1;
  const isHost = room?.hostId === conn.playerId;
  const [sheet, setSheet] = useState<null | "score" | "history">(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const layout = useLayoutMode(rootRef);
  const feltRef = useRef<HTMLDivElement>(null);
  const [propTarget, setPropTarget] = useState<number | null>(null);
  const [emoteOpen, setEmoteOpen] = useState(false);
  const [buySlot, setBuySlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!emoteOpen && propTarget === null) return;
    const close = () => { setEmoteOpen(false); setPropTarget(null); };
    const away = (e: PointerEvent) => { const t = e.target as HTMLElement; if (!t.closest(".seat-pop, .plate.tappable, .interact-btn")) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [emoteOpen, propTarget]);
  useEffect(() => { if (layout === "desk") setSheet(null); }, [layout]);

  // blinds positions (derived: button, then the next one/two seats in the hand)
  const blinds = useMemo(() => {
    const inHand = v.seats.filter((s) => s.inHand).map((s) => s.index);
    if (inHand.length < 2 || v.dealer < 0) return { sb: -1, bb: -1 };
    const after = (i: number) => inHand.find((x) => x > i) ?? inHand[0];
    const sb = inHand.length === 2 ? v.dealer : after(v.dealer);
    return { sb, bb: after(sb) };
  }, [v.seats, v.dealer]);

  const n = v.seats.length;
  const anchor = Math.max(0, v.mySeat);
  const stage = useRunoutStage(live.batch, v);
  useChipFlights(feltRef, live.batch, v, stage.resultVisible);
  const showResult = v.street === "showdown" && stage.resultVisible;
  const runs = v.lastResult?.runs && v.lastResult.runs.length > 1 ? v.lastResult.runs : null;
  const rabbit = v.street === "showdown" ? v.lastResult?.rabbit ?? null : null;
  const winners = new Map((showResult ? v.lastResult?.winners ?? [] : []).map((w) => [w.seat, w.amount]));
  // highlight the winning five; everything else on the board / shown hands dims
  const best = useMemo(() => {
    const r = v.lastResult;
    if (!showResult || !r || r.byFold || !r.bestCards) return null;
    return new Set(r.winners.flatMap((w) => r.bestCards?.[w.seat] ?? []));
  }, [showResult, v.lastResult]);

  const copyInvite = () => navigator.clipboard?.writeText(`${location.origin}/?room=${room?.roomId}`);
  const online = v.seats.filter((s) => s.occupied && !s.isBot && s.connected).length;

  return (
    <div className="app" ref={rootRef} data-layout={layout}>
      <header className="topbar">
        <div className="tb-left">
          <span className="brand"><span className="brand-mark sm">♠</span><span className="display">Poker</span></span>
          <button className="chip chip-btn" title={room?.locked ? "复制邀请链接（有密码，记得把密码一起告诉朋友）" : "复制邀请链接"} onClick={copyInvite}>
            {/* command-center magnifier for the VS Code skins; hidden elsewhere */}
            <svg className="cc-ic" viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.2"><circle cx="9.5" cy="6.5" r="4" /><path d="M6.6 9.4 2.5 13.5" strokeLinecap="round" /></svg>
            房间 <b className="mono">{room?.roomId}</b>{room?.locked && <span aria-label="有密码"> 🔒</span>}
          </button>
          <span className="chip hide-sm">第 <b className="num">{v.handNo}</b> 手</span>
          <span className="chip hide-sm">盲注 <b className="num">{v.config.sb}/{v.config.bb}</b>{v.config.anteBb ? <> · 前注 <b className="num">{v.config.anteBb}BB</b></> : null}</span>
          {room?.blinds.next && (
            <span className="chip hide-sm" title="下一档涨盲">
              {room.blinds.mode === "time"
                ? <>涨盲 <b className="mono">{hms(room.blinds.startedAt + room.blinds.next.at * 60000 - serverNow)}</b></>
                : <>剩 <b className="num">{room.blinds.next.at}</b> 人涨盲</>}
              {" → "}<b className="num">{room.blinds.next.sb}/{room.blinds.next.bb}</b>
            </span>
          )}
          <span className="chip hide-sm">用时 <b className="mono">{room ? hms(serverNow - room.createdAt) : "--"}</b></span>
          {(canPause || !!room?.paused) && (
            <button className={`pause-btn${room?.paused ? " on" : ""}`} aria-pressed={!!room?.paused}
              title={room?.paused ? "继续" : "暂停（只有你和机器人时可用）"} aria-label={room?.paused ? "继续" : "暂停"}
              onClick={() => conn.send({ t: "pause", value: !room?.paused })}>
              {/* solid disc with the glyph cut out (evenodd), like figgie.com's clock control */}
              <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden>
                {/* bare glyph for skins with square icon buttons (anth); hidden elsewhere */}
                <path className="pb-line" fill="currentColor" d={room?.paused ? "M8.5 5.5v13l10-6.5Z" : "M7.5 5.5h2.6v13H7.5ZM13.9 5.5h2.6v13h-2.6Z"} />
                <path className="pb-disc" fillRule="evenodd" fill="currentColor"
                  d={room?.paused ? "M12 0a12 12 0 1 0 0 24a12 12 0 1 0 0-24ZM9.3 6.6v10.8l8.4-5.4Z" : "M12 0a12 12 0 1 0 0 24a12 12 0 1 0 0-24ZM7.6 6.8h3v10.4h-3ZM13.4 6.8h3v10.4h-3Z"} />
              </svg>
            </button>
          )}
        </div>
        <div className="tb-right">
          <span className={`net ${live.status}`}><i />{live.status === "online" ? `${live.rtt}ms` : live.status === "reconnecting" ? "重连中" : "连接中"}</span>
          {layout !== "desk" && <>
            <button className="btn btn-sm" onClick={() => setSheet("score")}>记分板</button>
            <button className="btn btn-sm" onClick={() => setSheet("history")}>牌谱</button>
          </>}
          {layout === "desk" ? <><BBToggle /><SoundButton />{skinPicker}</> : <MoreMenu>{skinPicker}<BBToggle /><SoundButton /></MoreMenu>}
          <button className="btn btn-sm" onClick={() => setConfirmLeave(true)}>离开</button>
        </div>
      </header>
      {confirmLeave && (
        <ConfirmDialog title="离开房间？" confirmLabel="确定离开" onCancel={() => setConfirmLeave(false)}
          onConfirm={() => { setConfirmLeave(false); onLeave(); }}>
          {v.mySeat >= 0
            ? <>座位和筹码会保留，回到首页后点「回到房间」就能接着打。离开太久会被自动设为暂离。</>
            : <>回到首页后点「回到房间」可以再进来。</>}
        </ConfirmDialog>
      )}
      {live.status !== "online" && <div className="banner">网络波动，正在自动重连 · 你的座位和筹码会保留</div>}

      <div className="main">
        <section className="stage">
          <div className="felt-wrap">
            <div className="felt" ref={feltRef}>
              {room?.paused ? (
                <div className="paused-veil">
                  <button className="btn btn-primary btn-lg" onClick={() => conn.send({ t: "pause", value: false })}>▶ 继续</button>
                  <span>已暂停 · 机器人和计时都停下了</span>
                </div>
              ) : null}
              <div className="felt-inner" />
              <FxLayer conn={conn} feltRef={feltRef} />
              <div className="center">
                <div className="pot-box">
                  <span className="pot-label">底池</span>
                  {/* after settlement show what was just won, not the (now empty) live pot */}
                  <span className="pot-num num">{money(v.street === "showdown" && v.lastResult ? v.lastResult.pots.reduce((a, p) => a + p.amount, 0) : v.pot, v.config.bb)}</span>
                  <span className="pot-blinds">盲注 <span className="num">{v.config.sb}/{v.config.bb}</span></span>
                  {room?.squid && room.squid.pending > 0 && <span className="squid-pot" title="主池唯一赢家拿走">🦑×{room.squid.pending}</span>}
                </div>
                <div className="board">
                  {runs && <span className="run-tag">1</span>}
                  {[0, 1, 2, 3, 4].map((k) => (v.board[k] !== undefined && k < stage.boardShown
                    ? <Card key={`c${k}`} c={v.board[k]} dim={best ? !best.has(v.board[k]) : false} />
                    : rabbit && k >= v.board.length && rabbit[k - v.board.length] !== undefined
                      ? <span key={`r${k}`} className="rabbit" title="兔子牌（仅展示）"><Card c={rabbit[k - v.board.length]} /></span>
                      : <div key={`s${k}`} className="pcard md slot" />))}
                </div>
                {showResult && runs && runs.slice(1).map((run, r) => (
                  <div key={r} className="board extra">
                    <span className="run-tag">{r + 2}</span>
                    {run.board.map((c, k) => <Card key={k} c={c} size="sm" />)}
                    <span className="run-win small">{[...new Set(run.winners.map((w) => w.seat))].map((s) => v.seats[s]?.name).join("、")}</span>
                  </div>
                ))}
                {v.runoutPending && <RitPanel v={v} conn={conn} serverNow={serverNow} />}
                {live.room?.champion && v.street !== "preflop" && <div className="champion display">🏆 {live.room.champion} 夺冠</div>}
                {showResult && v.lastResult && (
                  <div className="result-line">
                    {v.lastResult.winners.map((w) => `${v.seats[w.seat].name} +${fmt(w.amount)}${v.lastResult!.handNames[w.seat] ? ` ${v.lastResult!.handNames[w.seat]}` : ""}`).join(" · ")}
                  </div>
                )}
                {v.street === "idle" && <div className="muted small">{room?.running ? "等待至少 2 名玩家…" : isHost ? "添加机器人或邀请好友，然后开始" : "等待房主开始"}</div>}
              </div>
              {v.seats.map((s) => {
                const pos = (s.index - anchor + n) % n;
                return (
                  <Seat key={s.index} s={s} pos={pos} n={n} v={v} serverNow={serverNow} win={winners.get(s.index)}
                    readyState={room?.between?.ready.includes(s.index) ? "ready" : room?.between?.waiting.includes(s.index) ? "waiting" : undefined}
                    squids={room?.squid ? room.squid.counts[room.ledger.find((r) => r.seat === s.index)?.playerId ?? ""] ?? 0 : 0}
                    handName={showResult ? v.lastResult?.handNames[s.index] : undefined} best={best}
                    isSB={blinds.sb === s.index && v.street !== "idle"} isBB={blinds.bb === s.index && v.street !== "idle"}
                    isHost={isHost} botStats={room?.botStats} layout={layout}
                    onShowCard={s.index === v.mySeat && s.inHand && v.street === "showdown" && !(v.lastResult?.revealed ?? []).includes(s.index)
                      ? (i) => conn.send({ t: "show", cards: [i] }) : undefined}
                    shownIdx={v.shownCards[s.index] ?? []}
                    onShowBot={v.mySeat >= 0 && s.isBot && s.inHand && s.holeCount > 0 && v.street === "showdown"
                      ? () => conn.send({ t: "show", seat: s.index }) : undefined}
                    onSit={() => conn.send({ t: "sit", seat: s.index })}
                    onBot={(p) => conn.send({ t: "addBot", seat: s.index, profile: p })}
                    onKick={() => conn.send({ t: "removeBot", seat: s.index })}
                    onInteract={v.mySeat < 0 || !s.occupied ? undefined
                      : s.index === v.mySeat
                        ? () => { setPropTarget(null); setEmoteOpen((o) => !o); } // own seat: emotes
                        : () => { setEmoteOpen(false); setPropTarget(s.index); }} /* others: throw props */
                    popover={
                      emoteOpen && s.index === v.mySeat ? <EmoteMenu conn={conn} onClose={() => setEmoteOpen(false)} />
                      : propTarget === s.index && s.occupied ? <PropMenu conn={conn} target={s.index} name={s.name} onClose={() => setPropTarget(null)} />
                      : null} />
                );
              })}
            </div>
          </div>
          <div className="interact-bar">
            {v.mySeat >= 0 && <button className="btn btn-sm interact-btn" aria-expanded={emoteOpen} title="点自己头像也能发表情 · 点别人头像扔道具（长按连发）" onClick={() => { setPropTarget(null); setEmoteOpen((o) => !o); }}>😀 表情</button>}
            <span className="buy-slot" ref={setBuySlot} />
          </div>
          <Dock live={live} conn={conn} isHost={isHost} buySlot={buySlot} />
        </section>

        <aside className={`side${sheet ? " open" : ""}`}>
          <Panels live={live} conn={conn} initial={sheet ?? "score"} key={sheet ?? "desk"} onClose={() => setSheet(null)} />
        </aside>
      </div>
      {/* window status bar: only the VS Code skins show it (display: none elsewhere) */}
      <footer className="statusbar">
        <div className="sb-left">
          <button className="sb-item sb-remote" title="复制邀请链接" onClick={copyInvite}>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 4.5 6 8l-3.5 3.5M13.5 4.5 10 8l3.5 3.5" /></svg>
            房间 <span className="mono">{room?.roomId}</span>{room?.locked && " 🔒"}
          </button>
          <span className="sb-item">第 <span className="num">{v.handNo}</span> 手</span>
          <span className="sb-item">盲注 <span className="num">{v.config.sb}/{v.config.bb}</span>{v.config.anteBb ? <> · 前注 <span className="num">{v.config.anteBb}BB</span></> : null}</span>
          {room?.blinds.next && (
            <span className="sb-item sb-opt">
              {room.blinds.mode === "time"
                ? <>涨盲 <span className="mono">{hms(room.blinds.startedAt + room.blinds.next.at * 60000 - serverNow)}</span></>
                : <>剩 <span className="num">{room.blinds.next.at}</span> 人涨盲</>}
              {" → "}<span className="num">{room.blinds.next.sb}/{room.blinds.next.bb}</span>
            </span>
          )}
          <span className="sb-item sb-opt">用时 <span className="mono">{room ? hms(serverNow - room.createdAt) : "--"}</span></span>
        </div>
        <div className="sb-right">
          <span className="sb-item">在线 <span className="num">{online}</span>{room?.spectators.length ? <> · 观战 <span className="num">{room.spectators.length}</span></> : null}</span>
          <span className={`sb-item net ${live.status}`}><i />{live.status === "online" ? `${live.rtt}ms` : live.status === "reconnecting" ? "重连中" : "连接中"}</span>
        </div>
      </footer>
    </div>
  );
}

// ------------------------------------------------------------------ bot picker
/** difficulty groups, then styles; kinds that already played here show their room stats */
function BotOptions({ stats }: { stats?: RoomInfo["botStats"] }) {
  const label = (id: string, name: string) => {
    const st = stats?.[id];
    return st && st.hands > 0 ? `${name} · 入池 ${Math.round(st.vpip * 100)}% · 加注 ${Math.round(st.pfr * 100)}% · ${st.hands} 手` : name;
  };
  return (
    <>
      <optgroup label="L0 新手">
        <option value="novice">{label("novice", "新手")}</option>
      </optgroup>
      {BOT_LEVELS.slice(1).map((l, i) => (
        <optgroup key={l.id} label={`L${i + 1} ${l.name}`}>
          {BOT_STYLES.map((st) => <option key={st} value={`${l.id}:${st}`}>{label(`${l.id}:${st}`, PROFILES[st].name)}</option>)}
        </optgroup>
      ))}
    </>
  );
}

// ------------------------------------------------------------------ seat
function Seat(p: {
  s: SeatView; pos: number; n: number; v: NonNullable<Live["view"]>; serverNow: number; win?: number; handName?: string;
  isSB: boolean; isBB: boolean; isHost: boolean; botStats?: RoomInfo["botStats"]; layout: LayoutMode; best?: Set<number> | null; squids?: number;
  onSit: () => void; onBot: (p: string) => void; onKick: () => void; onInteract?: () => void; popover?: ReactNode; readyState?: "ready" | "waiting";
  /** hand over: tap one of your own cards to show it */
  onShowCard?: (i: number) => void; shownIdx?: number[];
  /** hand over: tap a bot's face-down cards to reveal them to the table */
  onShowBot?: () => void;
}) {
  const { s, pos, n, v } = p;
  const ang = Math.PI / 2 + (2 * Math.PI * pos) / n; // me at the bottom
  // short tables (landscape phones) pull seats inward vertically so the bottom plate stays on screen
  const [rx, ry] = p.layout === "land" ? [45, 36] : p.layout === "port" ? [44, 42] : [46, 41];
  const x = 50 + rx * Math.cos(ang);
  // portrait: the board fills the middle band of a narrow felt, so side seats are pushed vertically away
  // from it (order preserved: |sin| is remapped from [0,1] to [0.3,1]; level seats go up)
  const sin = Math.sin(ang);
  const y = p.layout === "port" && Math.abs(Math.cos(ang)) > 0.2
    ? 50 + ry * (sin > 0.01 ? 1 : -1) * (0.3 + 0.7 * Math.abs(sin))
    : 50 + ry * sin;
  const style = { left: `${x}%`, top: `${y}%`, "--pc": playerColor(s.index) } as React.CSSProperties;
  const upper = y < 50;
  // hole cards always face the centre: sideways for side seats, above/below for top/bottom seats
  const side = x < 22 ? " side-l" : x > 78 ? " side-r" : "";

  if (!s.occupied) {
    return (
      <div className="seat empty" style={style}>
        {/* a spectator can always sit; the host (seated or not) can also fill the seat with a bot */}
        {v.mySeat < 0 && <button className="btn btn-sm" onClick={p.onSit}>坐下</button>}
        {p.isHost ? (
          <select className="add-bot" value="" onChange={(e) => e.target.value && p.onBot(e.target.value)}>
            <option value="">＋ 机器人</option>
            <BotOptions stats={p.botStats} />
          </select>
        ) : v.mySeat >= 0 && <span className="empty-label">空位</span>}
      </div>
    );
  }

  const acting = v.toAct === s.index && v.street !== "showdown";
  const left = acting && v.actionDeadline ? Math.max(0, v.actionDeadline - p.serverNow) : 0;
  const frac = acting && v.actionDeadline ? Math.min(1, left / v.config.actionTimeoutMs) : 0;
  const me = s.index === v.mySeat;

  let head: string | null = null;
  let headTone = "";
  if (p.win) { head = `+${fmt(p.win)}${p.handName ? ` · ${p.handName}` : ""}`; headTone = "win"; }
  else if (acting) { head = s.isBot ? "思考中…" : `${Math.ceil(left / 1000)}s`; headTone = "acting"; }
  else if (s.folded) { head = "弃牌"; headTone = "fold"; }
  else if (s.allIn) { head = "全下"; headTone = "allin"; }
  else if (s.lastAction) {
    // the action and, while its street is still running, the chips it put in front of the player
    const amt = (s.lastAction === "call" || s.lastAction === "raise") && s.streetBet > 0 ? ` ${money(s.streetBet, v.config.bb)}` : "";
    head = `${ACT[s.lastAction] ?? s.lastAction}${amt}`;
    headTone = s.lastAction;
  }
  else if (v.street === "showdown" && p.handName) { head = p.handName; headTone = "lose"; }

  // after the hand your own cards stay visible (even folded) so you can tap them to show
  const ownAtEnd = !!p.onShowCard && !!s.hole?.length;
  // after the hand a bot's cards (folded ones too) can be revealed; once shown they stay up for everyone
  const shownAtEnd = v.street === "showdown" && !!s.hole?.some((c) => c !== null);
  const botHidden = !!p.onShowBot && !(s.hole?.every((c) => c !== null) ?? false);
  const faces = (s.inHand && !s.folded && s.holeCount > 0) || ownAtEnd || shownAtEnd || botHidden
    ? (s.hole ?? Array<C | null>(s.holeCount).fill(null)) : null;
  const cards = botHidden && faces
    ? <button className="card-btn bot-reveal" title="亮出这个机器人的牌" aria-label={`亮出 ${s.name} 的牌`} onClick={(e) => { e.stopPropagation(); p.onShowBot!(); }}>
        {faces.map((c, i) => <Card key={i} c={c} size="sm" dim={s.folded} />)}
      </button>
    : faces ? faces.map((c, i) => {
      const card = <Card key={i} c={c} size={me ? "lg" : "sm"} dim={(p.best && c !== null ? !p.best.has(c) : false) || ((ownAtEnd || shownAtEnd) && s.folded)} />;
      if (!p.onShowCard) return card;
      const shown = (p.shownIdx ?? []).includes(i);
      return shown
        ? <span key={i} className="card-shown" title="已亮出">{card}<i>已亮</i></span>
        : <button key={i} className="card-btn" title="点击亮出这张" aria-label={`亮出第 ${i + 1} 张`} onClick={(e) => { e.stopPropagation(); p.onShowCard!(i); }}>{card}</button>;
    })
    : null;

  return (
    <div className={`seat${upper ? " upper" : ""}${side}${acting ? " acting" : ""}${acting && v.actionDeadline > 0 && left < 10_000 ? " hurry" : ""}${s.folded ? " folded" : ""}${p.win ? " winner" : ""}${me ? " me" : ""}`} style={style} data-seat={s.index}>
      <div className={`plate${p.onInteract ? " tappable" : ""}`} onClick={p.onInteract} role={p.onInteract ? "button" : undefined} title={p.onInteract ? (s.index === v.mySeat ? "发表情" : "扔道具") : undefined}>
        <div className={`plate-head ${headTone}${head ? "" : " blank"}`}>
          {head ?? " "}
          {acting && v.actionDeadline > 0 && <i className="clock" style={{ width: `${frac * 100}%` }} />}
        </div>
        <div className="plate-body">
          <span className="avatar">{s.isBot ? botTag(s.profile) : s.name.slice(0, 1)}</span>
          <div className="who">
            <div className="pname">{s.name}{!s.connected && !s.isBot && <span className="off" title="断线中，座位保留">断线</span>}</div>
            <div className="pstack num" style={{ "--n": money(s.stack, v.config.bb).length } as React.CSSProperties}>{money(s.stack, v.config.bb)}</div>
          </div>
        </div>
        {/* total this player has bet in the current hand (all streets) */}
        <div className={`plate-foot${s.contributed > 0 && v.street !== "idle" ? "" : " blank"}`}>下注 <b className="num">{money(s.contributed, v.config.bb)}</b></div>
        {p.readyState && <div className={`ready-pill ${p.readyState}`}>{p.readyState === "ready" ? "✓ 已准备" : "未准备"}</div>}
        <div className="badges">
          {v.dealer === s.index && v.street !== "idle" && <span className="badge d">D</span>}
          {p.isSB && <span className="badge sb">SB</span>}
          {p.isBB && <span className="badge bb">BB</span>}
          {!!p.squids && <span className="badge squid" title="鱿鱼">🦑{p.squids}</span>}
        </div>
        {p.isHost && s.isBot && !(s.inHand && v.street !== "showdown" && v.street !== "idle") && (
          <button className="kick" title="移除机器人" onClick={(e) => { e.stopPropagation(); p.onKick(); }}>×</button>
        )}
      </div>
      <div className="hole">{cards}</div>
      {p.popover && <SeatPop className={`seat-pop${upper ? " below" : " above"}${side ? side.replace(" side-", " pop-") : ""}`}>{p.popover}</SeatPop>}
    </div>
  );
}

/** seat popover that nudges itself back inside the viewport (seats near the edge, narrow phones) */
function SeatPop({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.translate = "";
    const r = el.getBoundingClientRect(), m = 6, vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const dx = r.left < m ? m - r.left : r.right > vw - m ? vw - m - r.right : 0;
    const dy = r.top < m ? m - r.top : r.bottom > vh - m ? vh - m - r.bottom : 0;
    if (dx || dy) el.style.translate = `${Math.round(dx)}px ${Math.round(dy)}px`;
  });
  return <div ref={ref} className={className} onClick={(e) => e.stopPropagation()}>{children}</div>;
}

// ------------------------------------------------------------------ action dock
function Dock({ live, conn, isHost, buySlot }: { live: Live; conn: Connection; isHost: boolean; buySlot: HTMLElement | null }) {
  const v = live.view!;
  const L = v.legal;
  const me = v.mySeat >= 0 ? v.seats[v.mySeat] : null;
  const myTurn = v.toAct === v.mySeat && L !== null;
  // ready check between hands: countdown to the latest start, ticking while it is shown
  const between = live.room?.between ?? null;
  const [tick, setTick] = useState(0);
  const graceAt = v.preActionAt ?? 0;
  useEffect(() => {
    if (!between && !graceAt) return;
    const id = setInterval(() => setTick((x) => x + 1), graceAt ? 100 : 500); // smooth bar while a pre-action counts down
    return () => clearInterval(id);
  }, [between, graceAt]);
  void tick;
  const clock = live.room?.paused || Date.now() + conn.clockOffset;
  const graceLeft = graceAt ? Math.max(0, graceAt - clock) : 0;
  const preRow = me && (
    <div className="pre-row" role="group" aria-label="预选动作">
      {([
        ["checkFold", "过牌 / 弃牌"],
        ["check", "仅过牌"],
        ["callAny", v.currentBet > me.streetBet ? `跟注 ${fmt(Math.min(me.stack, v.currentBet - me.streetBet))}+` : "跟任何注"],
      ] as const).map(([mode, label]) => {
        const on = v.preAction === mode;
        const counting = on && graceLeft > 0;
        return (
          <button key={mode} className={`pre-btn${on ? " on" : ""}${counting ? " counting" : ""}`} aria-pressed={on}
            title={counting ? "点一下取消自动操作，改为手动" : undefined}
            onClick={() => conn.send({ t: "preAction", mode: on ? null : mode })}>
            {counting && <span className="pre-bar" style={{ width: `${(graceLeft / PRE_ACTION_GRACE_MS) * 100}%` }} />}
            <span className="tick">{on ? "✓" : ""}</span>{label}
            {counting && <b className="num pre-left">{(graceLeft / 1000).toFixed(1)}s · 点此取消</b>}
          </button>
        );
      })}
    </div>
  );
  const readyLeft = between ? Math.max(0, Math.ceil((between.deadline - clock) / 1000)) : 0;
  const iAmReady = !!between && v.mySeat >= 0 && between.ready.includes(v.mySeat);
  const iAmAwaited = !!between && v.mySeat >= 0 && (between.ready.includes(v.mySeat) || between.waiting.includes(v.mySeat));
  const [sentTurn, setSentTurn] = useState(-1);
  useEffect(() => { setSentTurn(-1); }, [live.ackFailSeq]);
  const locked = sentTurn === v.turnSeq;
  const [raiseTo, setRaiseTo] = useState(0);
  /** what the player is typing in the amount box; clamped only on blur / Enter so multi-digit input works */
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => { if (L) setRaiseTo(L.minRaiseTo); }, [v.turnSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = (a: Parameters<Connection["act"]>[0]) => { conn.act(a); setSentTurn(v.turnSeq); };
  const clamp = (x: number) => (L ? Math.min(L.maxRaiseTo, Math.max(L.minRaiseTo, Math.round(x))) : x);
  const potAfterCall = v.pot + (L?.callAmount ?? 0);
  // presets: pot fractions, or the desktop-style "+N big blinds" accumulators (remembered per device)
  const [raiseMode, setRaiseMode] = useState<"pot" | "bb">(() => { try { return localStorage.getItem("poker.raiseMode") === "bb" ? "bb" : "pot"; } catch { return "pot"; } });
  const flipRaiseMode = () => setRaiseMode((m) => { const n = m === "pot" ? "bb" : "pot"; try { localStorage.setItem("poker.raiseMode", n); } catch { /* */ } return n; });
  const bbv = v.config.bb;
  const presets: [string, number, boolean?][] = !L ? [] : raiseMode === "pot" ? [
    ["最小", L.minRaiseTo], ["½ 池", clamp(v.currentBet + 0.5 * potAfterCall)], ["¾ 池", clamp(v.currentBet + 0.75 * potAfterCall)],
    ["满池", clamp(v.currentBet + potAfterCall)], ["全下", L.maxRaiseTo],
  ] : [
    ["最小", L.minRaiseTo], ["+5BB", clamp(raiseTo + 5 * bbv), true], ["+10BB", clamp(raiseTo + 10 * bbv), true],
    ["+20BB", clamp(raiseTo + 20 * bbv), true], ["全下", L.maxRaiseTo],
  ];
  const elimination = v.config.format === "elimination";
  const canBuy = me && !elimination && !(me.inHand && v.street !== "idle" && v.street !== "showdown")
    && me.stack + bbv <= (v.config.maxBuyIn ?? Number.POSITIVE_INFINITY);
  const [buyOpen, setBuyOpen] = useState(false);
  const [confirmStand, setConfirmStand] = useState(false);
  const pendingAge = conn.pendingAgeMs();
  const equityAllowed = v.config.showEquity !== false;
  const canRabbit = me && v.street === "showdown" && v.lastResult?.byFold && v.config.allowRabbit !== false && !v.lastResult.rabbit && v.board.length < 5;
  const unshown = me ? [0, 1].filter((i) => i < me.holeCount && !(v.shownCards[v.mySeat] ?? []).includes(i)) : [];
  const [hintOn, setHintOn] = useState(() => { try { return localStorage.getItem("poker.hint") !== "0"; } catch { return true; } });
  const hint = useHandHint(v, hintOn && v.config.showEquity !== false);
  const toggleHint = () => { setHintOn((h) => { try { localStorage.setItem("poker.hint", h ? "0" : "1"); } catch { /* */ } return !h; }); };
  const canShow = me && me.inHand && v.street === "showdown" && me.holeCount > 0
    && !(v.lastResult?.revealed ?? []).includes(v.mySeat) && (v.shownCards[v.mySeat]?.length ?? 0) < me.holeCount;

  // keyboard: F fold · C check/call · R raise/bet · ↑/↓ ±1BB · Shift+↑/↓ ±5BB (desktop build has no table hotkeys)
  useEffect(() => {
    if (!myTurn || !L) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "f" && L.canFold) send({ kind: "fold" });
      else if (k === "c") send(L.canCheck ? { kind: "check" } : { kind: "call" });
      else if (k === "r" && L.canRaise) send({ kind: "raise", to: clamp(raiseTo) });
      else if (e.key === "ArrowUp" && L.canRaise) { e.preventDefault(); setRaiseTo((x) => clamp(x + v.config.bb * (e.shiftKey ? 5 : 1))); }
      else if (e.key === "ArrowDown" && L.canRaise) { e.preventDefault(); setRaiseTo((x) => clamp(x - v.config.bb * (e.shiftKey ? 5 : 1))); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myTurn, L, raiseTo, v.turnSeq]);

  // press-and-hold stepper: repeats and accelerates
  const holdRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopHold = () => { if (holdRef.current) clearTimeout(holdRef.current); holdRef.current = null; };
  const startHold = (dir: 1 | -1) => {
    let delay = 320;
    const step = () => { setRaiseTo((x) => clamp(x + dir * v.config.bb)); delay = Math.max(50, delay * 0.8); holdRef.current = setTimeout(step, delay); };
    step();
  };
  useEffect(() => stopHold, []);
  const hintNode = !equityAllowed ? null : (
    <button className={`hint${hintOn ? "" : " off"}`} onClick={toggleHint} title={hintOn ? "隐藏牌力提示" : "显示牌力提示"}>
      {hintOn && hint ? <>牌力 <b>{hint.name}</b> · 胜率 <b className="num">{(hint.eq * 100).toFixed(0)}%</b></> : "牌力提示"}
    </button>
  );


  if (myTurn && L) {
    const call = L.callAmount;
    const need = call > 0 ? call / (v.pot + call) : 0;
    const to = clamp(raiseTo);
    return (
      <div className={`dock${locked ? " locked" : ""}`}>
        {graceLeft > 0 && preRow}
        <div className="odds">
          {hintNode}
          {call > 0
            ? <span className="nobr">跟注 <b className="num">{money(call, bbv)}</b> 争夺 <b className="num">{money(v.pot + call, bbv)}</b> · 需胜率 <b className="num">{(need * 100).toFixed(1)}%</b></span>
            : <span className="nobr">轮到你行动 · 底池 <b className="num">{money(v.pot, bbv)}</b></span>}
          {locked && pendingAge > 3000 && <span className="slow"> · 网络较慢，动作发送中…</span>}
        </div>
        {L.canRaise && (
          <div className="raise">
            <div className="presets">
              <button className="btn btn-sm mode" onClick={flipRaiseMode} title="切换预设：按底池 / 按大盲">{raiseMode === "pot" ? "池" : "BB"}</button>
              {presets.map(([t, x, acc]) => <button key={t} className={`btn btn-sm${!acc && to === x ? " is-on" : ""}`} onClick={() => setRaiseTo(x)}>{t}</button>)}
            </div>
            <div className="slider-row">
              <button className="btn btn-sm step" aria-label="减少 1 个大盲" onPointerDown={() => startHold(-1)} onPointerUp={stopHold} onPointerLeave={stopHold} onPointerCancel={stopHold}>−</button>
              <input type="range" min={L.minRaiseTo} max={L.maxRaiseTo} step={1} value={to} onChange={(e) => setRaiseTo(Number(e.target.value))} />
              <button className="btn btn-sm step" aria-label="增加 1 个大盲" onPointerDown={() => startHold(1)} onPointerUp={stopHold} onPointerLeave={stopHold} onPointerCancel={stopHold}>+</button>
              <input className="amount num" type="text" inputMode="numeric" enterKeyHint="done" aria-label="加注金额" value={draft ?? String(to)}
                onFocus={(e) => { setDraft(String(to)); e.currentTarget.select(); }}
                onChange={(e) => { const d = e.target.value.replace(/[^\d]/g, "").slice(0, 9); setDraft(d); if (d) setRaiseTo(Number(d)); }}
                onBlur={() => setDraft(null)}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
            </div>
          </div>
        )}
        <div className="act-row">
          {L.canFold && <button className="act act-fold" disabled={locked} onClick={() => send({ kind: "fold" })}><span>弃牌</span></button>}
          {L.canCheck
            ? <button className="act act-call" disabled={locked} onClick={() => send({ kind: "check" })}><span>过牌</span></button>
            : <button className="act act-call" disabled={locked} onClick={() => send({ kind: "call" })}><span>跟注</span><b className="num">{money(call, bbv)}</b></button>}
          {L.canRaise && (
            <button className="act act-raise" disabled={locked} onClick={() => send({ kind: "raise", to })}>
              <span>{to >= L.maxRaiseTo ? "全下" : v.currentBet === 0 ? "下注" : "加注到"}</span><b className="num">{money(to, bbv)}</b>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="dock idle">
      {/* pre-actions: queued on the server, applied when the turn arrives; tap again to cancel */}
      {me && me.inHand && !me.folded && !me.allIn && v.street !== "showdown" && v.street !== "idle" && preRow}
      {iAmAwaited && between && (
        <div className="ready-row">
          <button className={`btn btn-lg ready-btn${iAmReady ? " on" : " btn-primary"}`} aria-pressed={iAmReady}
            onClick={() => conn.send({ t: "ready", value: !iAmReady })}>
            {iAmReady ? "已准备 · 取消" : "准备"}<span className="num"> {readyLeft}s</span>
          </button>
          <div className="ready-roster" aria-label={between.waiting.length
            ? `等待 ${between.waiting.map((i) => v.seats[i]?.name).filter(Boolean).join("、")}` : "全员准备，即将开始"}>
            {[...between.ready, ...between.waiting].sort((a, b) => a - b).map((i) => {
              const s = v.seats[i];
              if (!s) return null;
              const ok = between.ready.includes(i);
              return (
                <span key={i} className={`rr-av${ok ? " ok" : ""}`} style={{ "--pc": playerColor(i) } as React.CSSProperties}
                  title={`${s.name}${ok ? " · 已准备" : " · 未准备"}`}>
                  {s.isBot ? botTag(s.profile) : s.name.slice(0, 1)}
                  {ok && <i aria-hidden>✓</i>}
                </span>
              );
            })}
            <span className="rr-count num">{between.ready.length}/{between.ready.length + between.waiting.length}</span>
          </div>
        </div>
      )}
      <div className={`dock-status${me ? " with-seat" : ""}`}>
        {me && <button className="btn btn-sm tone tone-away seat-l" aria-pressed={me.sittingOut} onClick={() => conn.send({ t: "sitOut", value: !me.sittingOut })}>{me.sittingOut ? "回到牌局" : "暂离"}</button>}
        {!live.room?.running && isHost ? <button className="btn btn-primary btn-lg wide" onClick={() => conn.send({ t: "start" })}>开始游戏</button>
          : <span className="muted">{!me ? "观战中 · 点空位坐下" : me.sittingOut ? "暂离中 · 不参与新的一手" : me.folded && v.street !== "showdown" ? "已弃牌 · 等待下一手" : v.street === "showdown" ? (between ? (iAmAwaited ? "" : `本手结束 · 最迟 ${readyLeft}s 后开始下一手`) : "本手结束 · 下一手即将开始") : v.street === "idle" ? "等待开始" : "等待其他玩家行动…"}</span>}
        {canBuy && buySlot && createPortal(<button className="btn btn-sm interact-btn tone tone-buy" aria-expanded={buyOpen} onClick={() => setBuyOpen((o) => !o)}>＋ 补码</button>, buySlot)}
        {canShow && unshown.length === 2 && <button className="btn btn-sm tone tone-show" title="也可以点自己的手牌，一张一张亮" onClick={() => conn.send({ t: "show" })}>全亮</button>}
        {canShow && unshown.length === 1 && <span className="muted small">点另一张手牌亮出</span>}
        {canRabbit && <button className="btn btn-sm tone tone-rabbit" onClick={() => conn.send({ t: "rabbit" })}>发完剩下的牌</button>}
        {me && me.inHand && !me.folded && v.street !== "idle" && v.street !== "showdown" && hintNode}
        {me && (v.standPending
          ? <button className="btn btn-sm tone tone-leave seat-r" aria-pressed onClick={() => conn.send({ t: "cancelStand" })}>取消离座</button>
          : <button className="btn btn-sm tone tone-leave seat-r" onClick={() => setConfirmStand(true)}>离座</button>)}
      </div>
      {buyOpen && canBuy && me && <BuyIn v={v} stack={me.stack} conn={conn} onDone={() => setBuyOpen(false)} />}

      {!me && v.standUndo != null && (
        <div className="undo-row">
          <span className="muted small">你已离座，带走 <b className="num">{fmt(v.standUndo)}</b></span>
          <button className="btn btn-sm btn-primary" onClick={() => conn.send({ t: "unstand" })}>回到座位</button>
        </div>
      )}
      {confirmStand && me && (
        <ConfirmDialog title="离座？" confirmLabel="确定离座" onCancel={() => setConfirmStand(false)}
          onConfirm={() => { setConfirmStand(false); conn.send({ t: "stand" }); }}>
          {me.inHand && v.street !== "idle" && v.street !== "showdown"
            ? <>这一手打完后让出座位，筹码记账带走。打完之前随时可以取消。</>
            : <>让出座位，<b className="num">{fmt(me.stack)}</b> 筹码记账带走。之后 30 分钟内可以一键回到座位。</>}
        </ConfirmDialog>
      )}
      {live.error && <div className="error small">{live.error}</div>}
    </div>
  );
}

const SOUND_GROUPS: { g: SoundGroup; glyph: string; label: string }[] = [
  { g: "game", glyph: "🃏", label: "牌桌" }, { g: "emote", glyph: "😂", label: "表情" }, { g: "prop", glyph: "🍅", label: "道具" },
];

/** speaker button; opens a row of round toggles: everything, table sounds, emotes, props */
function SoundButton() {
  const [m, setM] = useState(isMuted());
  const [on, setOn] = useState(() => Object.fromEntries(SOUND_GROUPS.map(({ g }) => [g, isSoundOn(g)])) as Record<SoundGroup, boolean>);
  const [chat, setChat] = useState(isChatBubbleOn);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const silent = m || SOUND_GROUPS.every(({ g }) => !on[g]);
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="btn btn-sm icon-btn" aria-haspopup="dialog" aria-expanded={open} title="声音" onClick={() => setOpen((o) => !o)}>
        <span className="ic-text">{silent ? "🔇" : "🔊"}</span>
        <svg className="ic-line" viewBox="0 0 20 20" width="20" height="20" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round">
          <path d="M3.5 7.5h2.8L10 4.5v11l-3.7-3H3.5Z" />
          {silent ? <path d="M13 8l4 4M17 8l-4 4" /> : <path d="M13 7.5a3.5 3.5 0 0 1 0 5M15 5.5a6.4 6.4 0 0 1 0 9" />}
        </svg>
      </button>
      {open && (
        <div className="menu sound-menu" role="group" aria-label="声音">
          <button className="snd-tog" aria-pressed={!m} onClick={() => { setMuted(!m); setM(!m); }}>
            <span className="snd-ic" aria-hidden>{m ? "🔇" : "🔊"}</span><span>全部</span>
          </button>
          <i className="snd-sep" aria-hidden />
          {SOUND_GROUPS.map(({ g, glyph, label }) => (
            <button key={g} className="snd-tog" aria-pressed={on[g]} disabled={m} onClick={() => { setSoundOn(g, !on[g]); setOn((o) => ({ ...o, [g]: !o[g] })); }}>
              <span className="snd-ic" aria-hidden>{glyph}</span><span>{label}</span>
            </button>
          ))}
          <i className="snd-sep" aria-hidden />
          <button className="snd-tog" aria-pressed={chat} title="牌桌上显示聊天气泡" onClick={() => { setChatBubbleOn(!chat); setChat(!chat); }}>
            <span className="snd-ic" aria-hidden>💬</span><span>聊天</span>
          </button>
        </div>
      )}
    </div>
  );
}

function BBToggle() {
  const [mode, cycle] = useAmountMode();
  const title = mode === "chips" ? "金额显示：筹码（点一下换成大盲）"
    : mode === "bb" ? (cashRate ? "金额显示：大盲（点一下换成现钱）" : "金额显示：大盲（点一下换回筹码）")
    : "金额显示：现钱（点一下换回筹码）";
  return <button className="btn btn-sm" aria-pressed={mode !== "chips"} title={title} onClick={cycle}>{mode === "chips" ? "筹码" : mode === "bb" ? "BB" : "$"}</button>;
}

/** Run it once / twice / three times: unanimous human vote, otherwise once. */
function RitPanel({ v, conn, serverNow }: { v: NonNullable<Live["view"]>; conn: Connection; serverNow: number }) {
  const r = v.rit;
  if (!r) return <div className="rit muted small">全下，正在发牌…</div>;
  const mine = r.votes[v.mySeat];
  const voter = r.voters.includes(v.mySeat);
  const left = Math.max(0, Math.ceil((r.deadline - serverNow) / 1000));
  return (
    <div className="rit" role="group" aria-label="全下发牌次数投票">
      <div className="rit-title"><b>全下</b> · 发几次公共牌？<span className="mono"> {left}s</span></div>
      {voter ? (
        <div className="rit-btns">
          {Array.from({ length: r.max }, (_, i) => i + 1).map((n) => (
            <button key={n} className={`btn btn-sm${mine === n ? " is-on" : ""}`} onClick={() => conn.send({ t: "rit", n })}>{n === 1 ? "发 1 次" : `发 ${n} 次`}</button>
          ))}
        </div>
      ) : <div className="muted small">等待参与者投票</div>}
      <div className="muted small">已投 {Object.keys(r.votes).length}/{r.voters.length} · 全员一致才多发</div>
    </div>
  );
}

/** Top-up with a chosen amount, within the table's max buy-in. */
function BuyIn({ v, stack, conn, onDone }: { v: NonNullable<Live["view"]>; stack: number; conn: Connection; onDone: () => void }) {
  const bb = v.config.bb;
  const max = (v.config.maxBuyIn ?? Math.max(v.config.startingStack * 3, stack + bb)) - stack;
  const toDefault = Math.max(bb, v.config.startingStack - stack);
  const [amount, setAmount] = useState(Math.min(max, toDefault));
  const valid = amount >= bb && amount <= max;
  return (
    <div className="buyin">
      <div className="row-gap">
        <input className="num amount" type="number" min={bb} max={max} step={bb} value={amount} onChange={(e) => setAmount(Math.round(Number(e.target.value) || 0))} />
        {toDefault <= max && <button className="btn btn-sm" onClick={() => setAmount(toDefault)}>补到 {fmt(v.config.startingStack)}</button>}
        {v.config.maxBuyIn && <button className="btn btn-sm" onClick={() => setAmount(max)}>补到上限</button>}
        <button className="btn btn-sm btn-primary" disabled={!valid} onClick={() => { conn.send({ t: "buyIn", amount }); onDone(); }}>确认补码</button>
      </div>
      <p className="kicker">当前 {fmt(stack)} · 可补 {fmt(bb)}–{fmt(max)}{v.config.maxBuyIn ? `（上限 ${fmt(v.config.maxBuyIn)}）` : ""}</p>
    </div>
  );
}

/** Narrow screens: secondary toggles live behind "⋯" so the room code and core buttons always fit. */
/** small modal for actions that cost the player their seat or room; Esc / backdrop = cancel */
export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onCancel }: {
  title: string; children: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void;
}) {
  const ok = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ok.current?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onCancel]);
  return (
    <div className="confirm-backdrop" onClick={onCancel}>
      <div className="confirm" role="alertdialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <p>{children}</p>
        <div className="confirm-actions">
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn btn-primary" ref={ok} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

function MoreMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="btn btn-sm icon-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="更多">
        <span className="ic-text">⋯</span>
        <svg className="ic-line" viewBox="0 0 20 20" width="20" height="20" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
          <path d="M3.5 6h13M3.5 10h13M3.5 14h8" />
        </svg>
      </button>
      {open && <div className="menu more-menu" role="menu">{children}</div>}
    </div>
  );
}
