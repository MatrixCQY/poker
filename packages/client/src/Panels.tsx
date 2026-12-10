import { useEffect, useRef, useState } from "react";
import { type HandRecord, type HandAction, type TableSettings, parseCards } from "@poker/core";
import { SettingsForm } from "./SettingsForm.tsx";
import type { Connection } from "./net.ts";
import type { Live } from "./App.tsx";
import { Card, fmt, money, signed, signedMoney, tone } from "./Table.tsx";
import { ReplayView } from "./Review.tsx";

type Tab = "score" | "history" | "log" | "ranks" | "settings";
const TABS: [Tab, string][] = [["score", "记分板"], ["history", "牌谱"], ["log", "聊天"], ["ranks", "牌型"], ["settings", "设置"]];

export function Panels({ live, conn, initial, onClose }: { live: Live; conn: Connection; initial: Tab; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>(initial);
  return (
    <div className="panels">
      <div className="tabs">
        {TABS.map(([id, label]) => (
          <button key={id} className={`tab${tab === id ? " on" : ""}`} onClick={() => setTab(id)}>{label}<i className="tab-edge" aria-hidden /></button>
        ))}
        <button className="btn btn-sm close-sheet" onClick={onClose}>收起</button>
      </div>
      <div className="panel-body">
        {tab === "score" && <Scoreboard live={live} conn={conn} />}
        {tab === "history" && <History live={live} conn={conn} />}
        {tab === "ranks" && <Rankings />}
        {tab === "log" && <Feed live={live} conn={conn} />}
        {tab === "settings" && <Settings live={live} conn={conn} />}
      </div>
    </div>
  );
}

/** stable per-player colour (Figgie style identity), shared by seats, tables and history */
export function playerColor(seat: number) {
  return `var(--pc-${((seat % 6) + 6) % 6})`;
}

// ------------------------------------------------------------------ scoreboard
function Scoreboard({ live, conn }: { live: Live; conn: Connection }) {
  const rows = live.room?.ledger ?? [];
  const me = rows.find((r) => r.playerId === conn.playerId);
  const totBuy = rows.reduce((a, r) => a + r.buyIn, 0);
  const totStack = rows.reduce((a, r) => a + r.stack, 0);
  const totCash = rows.reduce((a, r) => a + r.cashOut, 0);
  // amounts follow the 筹码 / BB / $ switch in the top bar
  const bb = live.view?.config.bb ?? 0;
  const m = (n: number) => money(n, bb);
  const sm = (n: number) => signedMoney(n, bb);
  const rate = live.view?.config.cashPer1000;
  return (
    <div className="stack-y">
      <div className="stats">
        <Stat label="我的盈亏" value={me ? sm(me.net) : "—"} tone={me ? tone(me.net) : "flat"} />
        <Stat label="我的买入" value={me ? m(me.buyIn) : "—"} sub={me?.rebuys ? `补码 ${me.rebuys} 次` : "无补码"} />
        <Stat label="胜手 / 参与" value={me ? `${me.handsWon} / ${me.hands}` : "—"} sub={me && me.hands ? `${((me.handsWon / me.hands) * 100).toFixed(0)}%` : undefined} />
      </div>
      <table className="data">
        <thead>
          <tr><th>玩家</th><th className="r">买入</th><th className="r">带走</th><th className="r">筹码</th><th className="r">盈亏</th><th className="r">延迟</th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.playerId} className={r.playerId === conn.playerId ? "me" : ""}>
              <td>
                <span className="rank">{i + 1}</span>
                <span className="pdot" style={{ background: r.seat >= 0 ? playerColor(r.seat) : "var(--ink-3)" }} />
                <span className="pn" style={{ color: r.seat >= 0 ? playerColor(r.seat) : undefined }}>{r.name}</span>
                {r.isBot && <span className="tag-mini">AI</span>}
                {r.place ? <span className="tag-mini place">第 {r.place} 名</span> : r.seat < 0 && <span className="tag-mini">已离桌</span>}
              </td>
              <td className="r num">{m(r.buyIn)}</td>
              <td className="r num">{r.cashOut ? m(r.cashOut) : "—"}</td>
              <td className="r num">{m(r.stack)}</td>
              <td className={`r num ${tone(r.net)}`}>{sm(r.net)}</td>
              <td className="r mono small">{r.isBot ? "—" : r.rtt !== undefined ? `${r.rtt}` : "离线"}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td>合计</td><td className="r num">{m(totBuy)}</td><td className="r num">{m(totCash)}</td><td className="r num">{m(totStack)}</td><td className={`r num ${tone(totStack + totCash - totBuy)}`}>{sm(totStack + totCash - totBuy)}</td><td /></tr>
        </tfoot>
      </table>
      {!!live.room?.spectators.length && <p className="kicker">观战：{live.room.spectators.join("、")}</p>}
      {live.room?.champion && <p className="champion-line">🏆 冠军：{live.room.champion}</p>}
      {rate ? <p className="kicker">现钱换算：每 1000 筹码 = ${rate}。点顶栏的「筹码 / BB / $」切换显示。</p> : null}
      <p className="kicker">盈亏 = 当前筹码（含本手已投入）+ 离座带走 − 累计买入（含补码）。自动补码：输光后下一手自动补到 {fmt(live.view?.config.startingStack ?? 0)}。</p>
    </div>
  );
}

function Stat({ label, value, sub, tone: t = "flat" }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value num ${t}`}>{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ hand history
const STREET: Record<string, string> = { preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌" };
const KIND: Record<HandAction["kind"], string> = { sb: "小盲", bb: "大盲", ante: "前注", fold: "弃牌", check: "过牌", call: "跟注", raise: "加注到", refund: "退回" };

function History({ live, conn }: { live: Live; conn: Connection }) {
  const [open, setOpen] = useState<number | null>(null);
  const hands = live.history;
  const latestRef = useRef(0);
  latestRef.current = hands[0]?.handNo ?? 0;
  const lastHand = live.room?.lastHandNo ?? 0;

  useEffect(() => {
    if (live.status !== "online" || lastHand <= 0) return;
    if (latestRef.current === 0) conn.send({ t: "history", limit: 100 });
    else if (lastHand > latestRef.current) conn.send({ t: "history", since: Math.max(0, latestRef.current - 1), limit: 100 });
  }, [conn, lastHand, live.status]);

  const shownSig = live.view?.street === "showdown" ? JSON.stringify(live.view.shownCards) : "";
  const prevShown = useRef(shownSig);
  useEffect(() => {
    if (shownSig === prevShown.current) return;
    prevShown.current = shownSig;
    if (shownSig && shownSig !== "{}" && live.status === "online" && lastHand > 0 && latestRef.current >= lastHand) {
      conn.send({ t: "history", since: Math.max(0, lastHand - 1), limit: 5 });
    }
  }, [conn, shownSig, lastHand, live.status]);

  if (!hands.length) return <p className="muted pad">还没有完成的牌局。每打完一手，这里会出现完整牌谱。</p>;
  return (
    <div className="hist">
      {hands.map((h) => {
        const mine = h.players.find((p) => p.playerId === conn.playerId);
        const winners = h.players.filter((p) => p.won > 0);
        const isOpen = open === h.handNo;
        return (
          <div key={h.handNo} className={`hand${isOpen ? " open" : ""}`}>
            <button className="hand-row" onClick={() => setOpen(isOpen ? null : h.handNo)}>
              <span className="hno num">#{h.handNo}</span>
              <span className="htime num">{new Date(h.endedAt).toLocaleTimeString("zh-CN", { hour12: false })}</span>
              <span className="hwin">
                {winners.map((w) => <span key={w.seat} style={{ color: playerColor(w.seat) }}>{w.name}</span>)}
                {winners[0]?.handName && <span className="muted"> · {winners[0].handName}</span>}
                {h.byFold && <span className="muted"> · 对手弃牌</span>}
              </span>
              <span className="hpot num">池 {money(h.pot, h.bb)}</span>
              <span className={`hme num ${mine ? tone(mine.net) : "flat"}`}>{mine ? signedMoney(mine.net, h.bb) : "—"}</span>
            </button>
            {isOpen && <HandDetail h={h} myId={conn.playerId} />}
          </div>
        );
      })}
    </div>
  );
}

function HandDetail({ h, myId }: { h: HandRecord; myId: string | null }) {
  const [replay, setReplay] = useState(false);
  const name = (seat: number) => h.players.find((p) => p.seat === seat)?.name ?? `座位${seat + 1}`;
  const streets = ["preflop", "flop", "turn", "river"].filter((s) => h.actions.some((a) => a.street === s));
  const boardAt: Record<string, number> = { flop: 3, turn: 4, river: 5 };
  return (
    <div className="hand-detail">
      <button className="btn btn-sm" aria-expanded={replay} onClick={() => setReplay((x) => !x)}>{replay ? "收起回放" : "逐步回放"}</button>
      {replay && <ReplayView hand={h} heroId={myId} />}
      <div className="hd-board">
        {h.board.length ? h.board.map((c, i) => <Card key={i} c={c} size="sm" />) : <span className="muted small">未发公共牌</span>}
        <span className="muted small">盲注 {h.sb}/{h.bb} · 用时 {Math.max(1, Math.round((h.endedAt - h.startedAt) / 1000))}s</span>
      </div>
      <table className="data compact">
        <thead>
          <tr><th>玩家</th><th>手牌</th><th className="r">起始</th><th className="r">投入</th><th className="r">赢得</th><th className="r">盈亏</th></tr>
        </thead>
        <tbody>
          {h.players.map((p) => (
            <tr key={p.seat} className={p.playerId === myId ? "me" : ""}>
              <td>
                <span className="pn" style={{ color: playerColor(p.seat) }}>{p.name}</span>
                {p.seat === h.dealer && <span className="tag-mini">D</span>}
                {p.folded && <span className="tag-mini dim">弃</span>}
              </td>
              <td className="cards-cell">
                {p.hole.length ? p.hole.map((c, i) => <Card key={i} c={c < 0 ? null : c} size="sm" />) : <span className="muted small">{p.mucked ? "盖牌" : "未亮"}</span>}
                {p.handName && !h.byFold && <span className="small muted"> {p.handName}</span>}
              </td>
              <td className="r num">{fmt(p.startStack)}</td>
              <td className="r num">{fmt(p.invested)}</td>
              <td className="r num">{p.won ? fmt(p.won) : "—"}</td>
              <td className={`r num ${tone(p.net)}`}>{signed(p.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="timeline">
        {streets.map((st) => (
          <div key={st} className="tl-street">
            <div className="tl-head">
              <b>{STREET[st]}</b>
              {boardAt[st] && <span className="tl-board">{h.board.slice(0, boardAt[st]).map((c, i) => <Card key={i} c={c} size="sm" />)}</span>}
            </div>
            <div className="tl-acts">
              {h.actions.filter((a) => a.street === st).map((a, i) => (
                <span key={i} className={`tl-act k-${a.kind}`}>
                  <span style={{ color: playerColor(a.seat) }}>{name(a.seat)}</span>{" "}
                  {a.allIn && a.kind !== "fold" && a.kind !== "check" ? "全下" : KIND[a.kind]}
                  {a.kind === "raise" ? <b className="num"> {fmt(a.to)}</b> : a.amount > 0 && a.kind !== "fold" && a.kind !== "check" ? <b className="num"> {fmt(a.amount)}</b> : null}
                  {a.auto && <span className="muted">（超时）</span>}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ hand rankings
const RANKINGS: [string, string, string][] = [
  ["皇家同花顺", "As Ks Qs Js Ts", "同花色 A-K-Q-J-10"],
  ["同花顺", "9h 8h 7h 6h 5h", "同花色五张连续"],
  ["四条", "Qc Qd Qh Qs 7d", "四张同点数"],
  ["葫芦", "Jc Jd Jh 4s 4d", "三条 + 一对"],
  ["同花", "Ad Jd 8d 5d 2d", "五张同花色"],
  ["顺子", "Tc 9d 8h 7s 6c", "五张连续，A 可作 1"],
  ["三条", "7c 7d 7h Ks 2d", "三张同点数"],
  ["两对", "Kc Kd 5h 5s 9c", "两个对子"],
  ["一对", "Ac Ad 9h 6s 3c", "一个对子"],
  ["高牌", "Ac Jd 8h 5s 3c", "以上皆无，比最大单张"],
];

function Rankings() {
  return (
    <div className="ranks">
      {RANKINGS.map(([n, cards, d], i) => (
        <div key={n} className="rank-row">
          <span className="rank">{i + 1}</span>
          <div className="rank-info"><b>{n}</b><span className="muted small">{d}</span></div>
          <div className="rank-cards">{parseCards(cards).map((c, k) => <Card key={k} c={c} size="sm" />)}</div>
        </div>
      ))}
    </div>
  );
}

/** LoL-client style feed: actions + chat interleaved, small timestamps, names in seat colours. */
function Feed({ live, conn }: { live: Live; conn: Connection }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const rows = [...live.log].reverse(); // oldest first, newest at the bottom like a chat window
  const stick = useRef(true);
  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [rows.length]);
  const send = () => { const t = text.trim(); if (!t) return; conn.send({ t: "chat", text: t }); setText(""); };
  return (
    <div className="feed">
      <div className="feed-list" ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {rows.length === 0 && <p className="muted pad">牌局动态和聊天会显示在这里</p>}
        {rows.map((l) => (
          <div key={l.id} className={`feed-row k-${l.kind}`}>
            <time className="ts mono">{new Date(l.at).toLocaleTimeString("zh-CN", { hour12: false })}</time>
            {l.who && <b className="who" style={{ color: l.seat !== undefined && l.seat >= 0 ? playerColor(l.seat) : undefined }}>{l.who}</b>}
            <span className="what">{l.kind === "chat" ? "：" : " "}{l.text}</span>
          </div>
        ))}
      </div>
      <form className="feed-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input value={text} maxLength={200} placeholder="说点什么… 回车发送" onChange={(e) => setText(e.target.value)} enterKeyHint="send" />
        <button className="btn btn-sm" disabled={!text.trim()}>发送</button>
      </form>
    </div>
  );
}

/** Host-editable table settings (same form as room creation), applied from the next hand; withdrawable. */
function Settings({ live, conn }: { live: Live; conn: Connection }) {
  const v = live.view!;
  const isHost = live.room?.hostId === conn.playerId;
  const pending = live.room?.pendingConfig ?? null;
  const { seats: _seats, ...cfg } = v.config;
  void _seats;
  // show what is actually in effect: missing keys mean the engine's built-in behaviour
  const current: TableSettings = {
    ritVote: false, muckLosers: false, allowRabbit: true, showEquity: true, anteBb: 0, bigBlindCount: 1,
    format: "cash", rebuys: 0, blindMode: "fixed", blindLevels: [],
    minBuyIn: cfg.bb, maxBuyIn: cfg.startingStack * 5,
    ...cfg,
  };
  const [draft, setDraft] = useState<{ s: TableSettings; err: string | null }>({ s: pending ?? current, err: null });
  return (
    <div className="stack-y settings">
      {!isHost && <p className="kicker">只有房主可以修改，以下为当前设置。</p>}
      <SettingsForm initial={pending ?? current} disabled={!isHost} onChange={(s, err) => setDraft({ s, err })} />
      {isHost && (
        <div className="row-gap sticky-actions">
          <button className="btn btn-primary" disabled={!!draft.err} onClick={() => conn.send({ t: "config", settings: draft.s })}>保存（下一手生效）</button>
          {pending && <button className="btn" onClick={() => conn.send({ t: "config", settings: null })}>撤回待生效的设置</button>}
        </div>
      )}
      {pending && <p className="kicker">有设置待生效：盲注 {pending.sb}/{pending.bb} · 买入 {fmt(pending.startingStack)} · 时限 {pending.actionTimeoutMs / 1000}s</p>}
    </div>
  );
}
