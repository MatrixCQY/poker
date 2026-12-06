// 手牌复盘: every hand this device played, replayed action by action.
// ReplayView is also used from the in-room 牌谱 panel.
import { useEffect, useMemo, useRef, useState } from "react";
import { type HandRecord, handText, handsText, positions, replaySteps } from "@poker/core";
import { Card, fmt, signed, tone } from "./Table.tsx";
import { type MyHand, loadFavs, loadMyHands, toggleFav } from "./handsStore.ts";

const bbOf = (n: number, bb: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${(Math.abs(n) / bb).toFixed(Math.abs(n) % bb ? 1 : 0)} BB`;
const when = (t: number) => new Date(t).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

// ------------------------------------------------------------------ replay

export function ReplayView({ hand, heroId }: { hand: HandRecord; heroId: string | null }) {
  const steps = useMemo(() => replaySteps(hand, heroId), [hand, heroId]);
  const pos = useMemo(() => positions(hand), [hand]);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => { setI(0); setPlaying(false); }, [hand]);
  const last = steps.length - 1;
  const go = (n: number) => setI(Math.max(0, Math.min(last, n)));
  const nextKey = () => { for (let k = i + 1; k <= last; k++) if (steps[k].key) return go(k); go(last); };
  const prevKey = () => { for (let k = i - 1; k >= 0; k--) if (steps[k].key) return go(k); go(0); };

  useEffect(() => {
    if (!playing) return;
    if (i >= last) { setPlaying(false); return; }
    const t = setTimeout(() => setI((x) => x + 1), 900);
    return () => clearTimeout(t);
  }, [playing, i, last]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowRight") { e.preventDefault(); if (e.shiftKey) nextKey(); else go(i + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); if (e.shiftKey) prevKey(); else go(i - 1); }
      else if (e.key === " ") { e.preventDefault(); setPlaying((p) => !p); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const s = steps[i];
  const n = s.seats.length;
  const heroIdx = Math.max(0, s.seats.findIndex((x) => hand.players.find((p) => p.seat === x.seat)?.playerId === heroId));
  const logRef = useRef<HTMLOListElement>(null);
  useEffect(() => { logRef.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" }); }, [i]);

  return (
    <div className="rp">
      <div className="rp-felt">
        {s.seats.map((x, k) => {
          // hero at the bottom, the others clockwise around an ellipse
          const a = Math.PI / 2 + (2 * Math.PI * ((k - heroIdx + n) % n)) / n;
          const cx = 50 + 41 * Math.cos(a), cy = 50 + 39 * Math.sin(a);
          const isHero = k === heroIdx && heroId !== null;
          const cards = x.hole.length ? x.hole : x.folded ? [] : [-1, -1];
          return (
            <div key={x.seat}>
              <div className={`rp-seat${s.actor === x.seat ? " acting" : ""}${x.folded ? " folded" : ""}${isHero ? " hero" : ""}`} style={{ left: `${cx}%`, top: `${cy}%` }}>
                <div className="rp-cards">{cards.map((c, j) => <Card key={j} c={c < 0 ? null : c} size="sm" />)}</div>
                <div className="rp-plate">
                  <div className="rp-name"><span>{x.name}</span><span className="rp-pos">{pos.get(x.seat) ?? ""}</span></div>
                  <b className="num">{fmt(x.stack)}</b>
                  {x.label && <span className={`rp-label${x.won ? " win" : ""}`}>{x.label}{x.won ? ` +${fmt(x.won)}` : ""}</span>}
                </div>
              </div>
              {x.bet > 0 && <span className="rp-bet num" style={{ left: `${50 + 0.58 * (cx - 50)}%`, top: `${50 + 0.55 * (cy - 50)}%` }}>{fmt(x.bet)}</span>}
            </div>
          );
        })}
        <div className="rp-center">
          <div className="rp-board">
            {Array.from({ length: 5 }, (_, k) => (s.board[k] !== undefined ? <Card key={k} c={s.board[k]} size="sm" /> : <span key={k} className="rp-slot" />))}
          </div>
          <div className="rp-pot">底池 <b className="num">{fmt(s.pot + s.seats.reduce((a, x) => a + x.bet, 0))}</b></div>
        </div>
      </div>

      <div className="rp-controls" role="toolbar" aria-label="回放控制">
        <button className="btn btn-sm" onClick={prevKey} title="上个关键点（Shift+←）">⏮</button>
        <button className="btn btn-sm" onClick={() => go(i - 1)} disabled={i === 0} title="上一步（←）">◀</button>
        <button className="btn btn-sm rp-play" onClick={() => { if (i >= last) setI(0); setPlaying((p) => !p); }} title="播放 / 暂停（空格）">{playing ? "❚❚" : "▶"}</button>
        <button className="btn btn-sm" onClick={() => go(i + 1)} disabled={i === last} title="下一步（→）">▶▏</button>
        <button className="btn btn-sm" onClick={nextKey} title="下个关键点（Shift+→）">⏭</button>
        <span className="rp-step num">{i + 1}/{steps.length}</span>
      </div>
      <input className="rp-scrub" type="range" min={0} max={last} value={i} onChange={(e) => go(Number(e.target.value))} aria-label="回放进度" />

      <ol className="rp-log" ref={logRef}>
        {steps.map((x, k) => (
          <li key={k} className={`${k === i ? "on" : ""}${x.key ? " key" : ""}${x.actionIndex < 0 ? " street" : ""}`}>
            <button onClick={() => go(k)}>{x.text}</button>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ------------------------------------------------------------------ export

const isApp = () => !!(window as unknown as { Capacitor?: unknown }).Capacitor;
const copyText = (text: string) => navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error("no clipboard"));
function downloadText(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ------------------------------------------------------------------ page

type Filter = "all" | "fav" | "won" | "lost";

export function ReviewPage({ onBack, initialKey }: { onBack: () => void; initialKey?: string }) {
  const [hands, setHands] = useState<MyHand[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [favs, setFavs] = useState(loadFavs);
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<string | null>(initialKey ?? null);
  const [msg, setMsg] = useState("");
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(""), 2000); return () => clearTimeout(t); }, [msg]);
  useEffect(() => { void loadMyHands().then(({ hands: h, offline: o }) => { setHands(h); setOffline(o); setSel((x) => x ?? (window.innerWidth >= 900 ? h[0]?.key ?? null : null)); }); }, []);

  const net = (m: MyHand) => m.hand.players.find((p) => p.playerId === m.heroId)?.net ?? 0;
  const shown = (hands ?? []).filter((m) => filter === "all" || (filter === "fav" ? favs.has(m.key) : filter === "won" ? net(m) > 0 : net(m) < 0));
  const cur = hands?.find((m) => m.key === sel) ?? null;
  const copyOne = (m: MyHand) => copyText(handText(m.hand, m.heroId, m.roomId)).then(() => setMsg("已复制这手牌谱"), () => setMsg("复制失败"));
  const exportShown = () => {
    const text = handsText(shown.map((m) => ({ hand: m.hand, heroId: m.heroId, roomId: m.roomId })));
    // the Android app's WebView cannot save blob downloads: copy there instead
    if (isApp()) { void copyText(text).then(() => setMsg(`已复制 ${shown.length} 手牌谱`), () => setMsg("复制失败")); return; }
    const d = new Date();
    downloadText(text, `poker-hands-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}.txt`);
    setMsg(`已导出 ${shown.length} 手`);
  };

  return (
    <div className={`page review${cur ? " has-sel" : ""}`}>
      <header className="page-head">
        <button className="btn btn-sm" onClick={cur && window.innerWidth < 900 ? () => setSel(null) : onBack}>← 返回</button>
        <h2>手牌复盘</h2>
        {offline && <span className="muted small">离线：显示本机缓存</span>}
        {msg && <span className="muted small" role="status">{msg}</span>}
        <button className="btn btn-sm rv-export" onClick={exportShown} disabled={!shown.length} title="把当前列表里的手牌导出为文字牌谱">导出 {shown.length} 手</button>
      </header>
      <div className="rv-body">
        <aside className="rv-list">
          <div className="seg" role="radiogroup">
            {([["all", "全部"], ["fav", "收藏"], ["won", "赢"], ["lost", "输"]] as const).map(([v, l]) => (
              <button key={v} role="radio" aria-checked={filter === v} className={`seg-btn${filter === v ? " on" : ""}`} onClick={() => setFilter(v)}>{l}</button>
            ))}
          </div>
          {hands === null && <p className="muted small pad">读取中…</p>}
          {hands && !shown.length && <p className="muted small pad">{filter === "all" ? "还没有打完的牌局。打完一手后会出现在这里。" : "没有符合条件的手牌"}</p>}
          <ul>
            {shown.map((m) => {
              const me = m.hand.players.find((p) => p.playerId === m.heroId);
              const v = net(m);
              return (
                <li key={m.key} className={m.key === sel ? "on" : ""}>
                  <button className="rv-row" onClick={() => setSel(m.key)}>
                    <span className="rv-cards">{(me?.hole ?? []).map((c, k) => <Card key={k} c={c < 0 ? null : c} size="sm" />)}</span>
                    <span className="rv-meta">
                      <span className="num">{when(m.hand.endedAt)}</span>
                      <span className="muted small">#{m.roomId} · 第 {m.hand.handNo} 手 · {positions(m.hand).get(me?.seat ?? -1) ?? ""}</span>
                    </span>
                    <span className={`rv-net num ${tone(v)}`}>{signed(v)}<small>{bbOf(v, m.hand.bb)}</small></span>
                  </button>
                  <button className={`rv-fav${favs.has(m.key) ? " on" : ""}`} aria-pressed={favs.has(m.key)} aria-label="收藏" onClick={() => setFavs(toggleFav(m.key))}>★</button>
                </li>
              );
            })}
          </ul>
        </aside>
        <section className="rv-main">
          {cur ? (
            <>
              <div className="rv-title">
                <b>#{cur.roomId} · 第 {cur.hand.handNo} 手</b>
                <span className="muted small num">{when(cur.hand.endedAt)} · 盲注 {cur.hand.sb}/{cur.hand.bb}</span>
                <span className={`rv-total num ${tone(net(cur))}`}>{signed(net(cur))} <small>({bbOf(net(cur), cur.hand.bb)})</small></span>
                <button className="btn btn-sm" onClick={() => void copyOne(cur)} title="复制这手的文字牌谱">复制牌谱</button>
              </div>
              <ReplayView hand={cur.hand} heroId={cur.heroId} />
            </>
          ) : hands?.length ? <p className="muted pad">选一手牌开始复盘 · ←/→ 单步，Shift 跳关键点，空格播放</p> : null}
        </section>
      </div>
    </div>
  );
}
