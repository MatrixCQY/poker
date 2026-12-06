// 个人数据: player statistics over every hand this device played.
// Frequencies come with Wilson 95% intervals and bb/100 with a normal-approximation CI, because a few
// hundred hands are a small sample and the page should say so instead of implying precision.
import type React from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { POSITION_ORDER, type PlayerStats, type Ratio, computeStats, pct } from "@poker/core";
import { fmt, signed, tone } from "./Table.tsx";
import { type MyHand, loadMyHands } from "./handsStore.ts";

type Range = "all" | "7d" | "today";

/** Wilson score interval (95%) for a binomial proportion n/d */
function wilson({ n, d }: Ratio): [number, number] {
  if (!d) return [NaN, NaN];
  const z = 1.96, p = n / d, z2 = z * z;
  const c = (p + z2 / (2 * d)) / (1 + z2 / d);
  const h = (z * Math.sqrt((p * (1 - p)) / d + z2 / (4 * d * d))) / (1 + z2 / d);
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
const P = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "—");
const bbFmt = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}`;

export function StatsPage({ onBack, onOpenHand }: { onBack: () => void; onOpenHand: (key: string) => void }) {
  const [hands, setHands] = useState<MyHand[] | null>(null);
  const [range, setRange] = useState<Range>("all");
  useEffect(() => { void loadMyHands().then(({ hands: h }) => setHands(h)); }, []);

  const picked = useMemo(() => {
    if (!hands) return [];
    const now = Date.now();
    const from = range === "all" ? 0 : range === "7d" ? now - 7 * 86400_000 : new Date().setHours(0, 0, 0, 0);
    return hands.filter((m) => m.hand.endedAt >= from);
  }, [hands, range]);
  const s = useMemo(() => computeStats(picked.map((m) => ({ hand: m.hand, heroId: m.heroId }))), [picked]);
  const keyOf = (h: PlayerStats["biggestWin"]) => picked.find((m) => m.hand === h?.hand)?.key;

  // per room
  const rooms = useMemo(() => {
    const m = new Map<string, { roomId: string; hands: number; net: number; netBB: number; bb: string; last: number }>();
    for (const x of picked) {
      const me = x.hand.players.find((p) => p.playerId === x.heroId);
      if (!me) continue;
      const r = m.get(x.token) ?? { roomId: x.roomId, hands: 0, net: 0, netBB: 0, bb: `${x.hand.sb}/${x.hand.bb}`, last: 0 };
      r.hands++; r.net += me.net; r.netBB += me.net / x.hand.bb; r.last = Math.max(r.last, x.hand.endedAt);
      m.set(x.token, r);
    }
    return [...m.values()].sort((a, b) => b.last - a.last);
  }, [picked]);

  const freq: [string, Ratio, string][] = [
    ["VPIP", s.vpip, "主动入池"], ["PFR", s.pfr, "翻前加注"], ["3Bet", s.threeBet, "面对一次加注时再加注"],
    ["Fold to 3Bet", s.foldTo3Bet, "开池后被 3Bet 弃牌"], ["C-Bet", s.cbet, "翻前进攻者翻牌持续下注"],
    ["Fold to C-Bet", s.foldToCbet, "面对持续下注弃牌"], ["WTSD", s.wtsd, "看到翻牌后到摊牌"],
    ["W$SD", s.wsd, "摊牌胜率"], ["WWSF", s.wwsf, "看到翻牌后赢下"],
  ];

  return (
    <div className="page stats">
      <header className="page-head">
        <button className="btn btn-sm" onClick={onBack}>← 返回</button>
        <h2>个人数据</h2>
        <div className="seg" role="radiogroup">
          {([["all", "全部"], ["7d", "近 7 天"], ["today", "今天"]] as const).map(([v, l]) => (
            <button key={v} role="radio" aria-checked={range === v} className={`seg-btn${range === v ? " on" : ""}`} onClick={() => setRange(v)}>{l}</button>
          ))}
        </div>
      </header>
      {hands === null ? <p className="muted pad">读取中…</p> : !s.hands ? <p className="muted pad">这个时间范围内还没有打完的手牌。</p> : (
        <div className="st-body">
          <section className="st-tiles">
            <div className="stat"><span>手数</span><b className="num">{fmt(s.hands)}</b><small className="muted">赢 {fmt(s.handsWon)} 手 · {P(s.handsWon / s.hands)}</small></div>
            <div className="stat"><span>净盈亏</span><b className={`num ${tone(s.net)}`}>{signed(s.net)}</b><small className="muted num">{bbFmt(s.netBB)} BB</small></div>
            <div className="stat" title="每 100 手赢多少个大盲；± 是 95% 置信区间（正态近似），样本小时区间会很宽">
              <span>bb/100</span><b className={`num ${tone(s.bb100)}`}>{bbFmt(s.bb100)}</b><small className="muted num">± {s.bb100Ci.toFixed(1)}（95%）</small>
            </div>
            <div className="stat"><span>AF</span><b className="num">{Number.isFinite(s.af) ? s.af.toFixed(2) : "∞"}</b><small className="muted">翻后（下注+加注）/ 跟注</small></div>
          </section>

          <section className="st-card wide">
            <h3>累计盈亏 <small className="muted">BB · 按手数</small></h3>
            <Curve data={s.curve} />
          </section>

          <section className="st-card">
            <h3>行为统计</h3>
            <table className="data compact st-freq">
              <tbody>
                {freq.map(([k, r, hint]) => {
                  const [lo, hi] = wilson(r);
                  return (
                    <tr key={k} title={`${hint}${r.d ? ` · 95% 区间 ${P(lo)}–${P(hi)}` : ""}`}>
                      <th>{k}<small className="muted">{hint}</small></th>
                      <td className="st-bar"><span style={{ width: `${(pct(r) || 0) * 100}%` }} /><i style={{ left: `${(lo || 0) * 100}%`, width: `${((hi || 0) - (lo || 0)) * 100}%` }} /></td>
                      <td className="r num">{P(pct(r))}</td>
                      <td className="r num muted">{r.n}/{r.d}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="kicker">细线是 95% Wilson 区间：分母越小区间越宽，几十手的数据只能看个方向。</p>
          </section>

          <section className="st-card">
            <h3>位置统计</h3>
            <table className="data compact">
              <thead><tr><th>位置</th><th className="r">手数</th><th className="r">VPIP</th><th className="r">PFR</th><th className="r">盈亏 BB</th><th className="r">bb/100</th></tr></thead>
              <tbody>
                {POSITION_ORDER.filter((p) => s.positions[p]).map((p) => {
                  const x = s.positions[p];
                  return (
                    <tr key={p}>
                      <td>{p}</td><td className="r num">{x.hands}</td><td className="r num">{P(pct(x.vpip))}</td><td className="r num">{P(pct(x.pfr))}</td>
                      <td className={`r num ${tone(x.netBB)}`}>{bbFmt(x.netBB)}</td><td className={`r num ${tone(x.netBB)}`}>{bbFmt((x.netBB / x.hands) * 100)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          <section className="st-card">
            <h3>分街行为</h3>
            <table className="data compact">
              <thead><tr><th>街</th><th className="r">下注</th><th className="r">加注</th><th className="r">跟注</th><th className="r">过牌</th><th className="r">弃牌</th><th className="r">进攻频率</th></tr></thead>
              <tbody>
                {([["preflop", "翻牌前"], ["flop", "翻牌"], ["turn", "转牌"], ["river", "河牌"]] as const).map(([k, l]) => {
                  const x = s.streets[k];
                  const tot = x.bet + x.raise + x.call + x.check + x.fold;
                  return (
                    <tr key={k}>
                      <td>{l}</td><td className="r num">{x.bet}</td><td className="r num">{x.raise}</td><td className="r num">{x.call}</td>
                      <td className="r num">{x.check}</td><td className="r num">{x.fold}</td><td className="r num">{P(tot ? (x.bet + x.raise) / tot : NaN)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          <section className="st-card">
            <h3>大牌次数 <small className="muted">打到河牌且没弃牌</small></h3>
            <div className="st-big">
              {["葫芦", "四条", "同花顺", "皇家同花顺"].map((k) => <div key={k} className="stat"><span>{k}</span><b className="num">{s.bigHands[k] ?? 0}</b></div>)}
            </div>
            <div className="row-gap">
              {s.biggestWin && <button className="btn btn-sm" onClick={() => { const k = keyOf(s.biggestWin); if (k) onOpenHand(k); }}>最大赢 <b className="num pos">{signed(s.biggestWin.net)}</b> · 复盘</button>}
              {s.biggestLoss && <button className="btn btn-sm" onClick={() => { const k = keyOf(s.biggestLoss); if (k) onOpenHand(k); }}>最大输 <b className="num neg">{signed(s.biggestLoss.net)}</b> · 复盘</button>}
            </div>
          </section>

          <section className="st-card wide">
            <h3>全部场次</h3>
            <table className="data compact">
              <thead><tr><th>房间</th><th>最后一手</th><th>盲注</th><th className="r">手数</th><th className="r">盈亏</th><th className="r">BB</th></tr></thead>
              <tbody>
                {rooms.map((r) => (
                  <tr key={r.roomId + r.last}>
                    <td className="mono">#{r.roomId}</td>
                    <td className="num">{new Date(r.last).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}</td>
                    <td className="num">{r.bb}</td><td className="r num">{r.hands}</td>
                    <td className={`r num ${tone(r.net)}`}>{signed(r.net)}</td><td className={`r num ${tone(r.netBB)}`}>{bbFmt(r.netBB)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ cumulative chart

const SERIES = [
  { k: "total", name: "总计", color: "var(--ink-1)" },
  { k: "sd", name: "摊牌", color: "var(--pc-0)" },
  { k: "nonSd", name: "非摊牌", color: "var(--pc-1)" },
] as const;

function Curve({ data }: { data: PlayerStats["curve"] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const h = 220, padL = 44, padR = 56, padT = 12, padB = 24;
  const pts = [{ t: 0, total: 0, sd: 0, nonSd: 0 }, ...data];
  const vals = pts.flatMap((p) => [p.total, p.sd, p.nonSd]);
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  if (hi - lo < 1) { hi += 0.5; lo -= 0.5; }
  const x = (i: number) => padL + ((w - padL - padR) * i) / Math.max(1, pts.length - 1);
  const y = (v: number) => padT + ((h - padT - padB) * (hi - v)) / (hi - lo);
  const ticks = niceTicks(lo, hi, 4);
  const path = (k: "total" | "sd" | "nonSd") => pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1));
    setHover(Math.max(0, Math.min(pts.length - 1, i)));
  };
  const hp = hover !== null ? pts[hover] : null;
  // end labels must not collide: nudge them apart vertically
  const ends = SERIES.map((sr) => ({ ...sr, y: y(pts[pts.length - 1][sr.k]) })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 13) ends[k].y = ends[k - 1].y + 13;

  return (
    <div className="curve" ref={ref}>
      <div className="curve-legend" aria-hidden="true">
        {SERIES.map((sr) => <span key={sr.k}><i style={{ background: sr.color }} />{sr.name}</span>)}
      </div>
      <svg width={w} height={h} role="img" aria-label={`累计盈亏 ${pts[pts.length - 1].total.toFixed(1)} BB，共 ${data.length} 手`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} className={t === 0 ? "c-zero" : "c-grid"} />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="c-axis num">{t}</text>
          </g>
        ))}
        <text x={w - padR} y={h - 6} textAnchor="end" className="c-axis num">{data.length} 手</text>
        {SERIES.map((sr) => <path key={sr.k} d={path(sr.k)} fill="none" stroke={sr.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
        {ends.map((e) => <text key={e.k} x={w - padR + 6} y={e.y + 4} className="c-end">{e.name}</text>)}
        {hp && hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={padT} y2={h - padB} className="c-cross" />
            {SERIES.map((sr) => <circle key={sr.k} cx={x(hover)} cy={y(hp[sr.k])} r={4} fill={sr.color} stroke="var(--surface)" strokeWidth={2} />)}
          </g>
        )}
        <rect x={padL} y={0} width={Math.max(0, w - padL - padR)} height={h} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
      </svg>
      {hp && hover !== null && (
        <div className="c-tip" style={{ left: Math.min(x(hover) + 10, w - 150), top: 8 }}>
          <b>第 {hover} 手</b>
          {SERIES.map((sr) => <div key={sr.k}><i style={{ background: sr.color }} />{sr.name}<span className="num">{bbFmt(hp[sr.k])} BB</span></div>)}
        </div>
      )}
    </div>
  );
}

function niceTicks(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toFixed(6)));
  return out;
}
