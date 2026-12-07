import { useEffect, useRef, useState } from "react";
import { type GameEvent, type HandRecord, type RoomInfo, type TableSettings, type TableView, validateSettings } from "@poker/core";
import { Connection, type Status, browserKV } from "./net.ts";
import { Table } from "./Table.tsx";
import { SKINS, applySkin, initialSkin } from "./skins.ts";
import { sfx } from "./sound.ts";
import { MyGames, loadRooms, rememberRoom, type SavedRoom } from "./MyGames.tsx";
import { ReviewPage } from "./Review.tsx";
import { StatsPage } from "./Stats.tsx";
import { DEFAULT_SETTINGS, SettingsForm } from "./SettingsForm.tsx";

const wsUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

/** one row of the table feed (LoL-client style): timestamp, who (coloured by seat), what */
export interface LogLine {
  id: number;
  at: number;
  kind: "act" | "chat" | "sys" | "win";
  seat?: number;
  who?: string;
  text: string;
}

export interface Live {
  view: TableView | null;
  room: RoomInfo | null;
  status: Status;
  rtt: number;
  log: LogLine[];
  error: string | null;
  history: HandRecord[];
  /** the event batch that came with the latest snapshot (drives staging + animations) */
  batch: { seq: number; events: GameEvent[] };
  ackFailSeq: number;
}

const EMPTY: Live = { view: null, room: null, status: "closed", rtt: 0, log: [], error: null, history: [], batch: { seq: 0, events: [] }, ackFailSeq: 0 };
let logSeq = 0;

export function App() {
  const connRef = useRef<Connection | null>(null);
  const turnRef = useRef(-1);
  const [live, setLive] = useState<Live>(EMPTY);
  const [name, setName] = useState(() => browserKV.get("poker.name") ?? "");
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get("room") ?? "");
  const [skin, setSkin] = useState(initialSkin);
  /** room passwords: the one to set when creating, and the one typed to join a locked room (never stored) */
  const [createPw, setCreatePw] = useState("");
  const [joinPw, setJoinPw] = useState("");
  const [needPw, setNeedPw] = useState(false);
  // room creation rules (persisted per device so a host's favourite setup is one tap away)
  const [custom, setCustom] = useState(false);
  const [createCfg, setCreateCfg] = useState<{ settings: TableSettings; seats: number; error: string | null }>(() => {
    try {
      const saved = JSON.parse(browserKV.get("poker.createCfg") ?? "null") as { settings: TableSettings; seats: number } | null;
      if (saved) {
        // one-time migration: the old 20s default became 60s (a value the host picked on purpose stays)
        // earlier defaults move to the current ones (action 20s/60s -> 90s, ready none/30s -> 120s); other picks stay
        // (once per device, so a value picked later on purpose is never overwritten)
        if (!browserKV.get("poker.cfgv")) {
          if ([20_000, 60_000].includes(saved.settings.actionTimeoutMs)) saved.settings = { ...saved.settings, actionTimeoutMs: 90_000 };
          if (saved.settings.readyTimeoutMs === undefined || saved.settings.readyTimeoutMs === 30_000) saved.settings = { ...saved.settings, readyTimeoutMs: 120_000 };
          browserKV.set("poker.cfgv", "2");
          browserKV.set("poker.createCfg", JSON.stringify({ settings: saved.settings, seats: saved.seats }));
        }
        // v3: the ready-wait default became 90 s (a saved 120 s was the old default, not a choice)
        if (browserKV.get("poker.cfgv") === "2") {
          if (saved.settings.readyTimeoutMs === 120_000) saved.settings = { ...saved.settings, readyTimeoutMs: 90_000 };
          browserKV.set("poker.cfgv", "3");
          browserKV.set("poker.createCfg", JSON.stringify({ settings: saved.settings, seats: saved.seats }));
        }
        return { ...saved, error: validateSettings(saved.settings) };
      }
    } catch { /* ignore */ }
    return { settings: DEFAULT_SETTINGS, seats: 6, error: null };
  });
  useEffect(() => applySkin(skin), [skin]);
  /** lobby sub-pages: 手牌复盘 (optionally opened on one hand) and 个人数据 */
  const [page, setPage] = useState<null | { kind: "review"; key?: string } | { kind: "stats" }>(null);

  const connect = (opts: { create?: boolean; roomId?: string; password?: string; createSettings?: { settings?: TableSettings; seats?: number } }) => {
    connRef.current?.close();
    browserKV.set("poker.name", name || "玩家");
    connRef.current = new Connection({
      url: wsUrl(), name: name || "玩家", kv: browserKV, ...opts,
      onState: ({ view, room, events, serverTime }) => {
        playSounds(events, view, turnRef);
        const tok = browserKV.get("poker.token");
        if (tok && room) rememberRoom(room.roomId, tok, name || "玩家");
        setLive((l) => ({
          ...l,
          view,
          room,
          error: null,
          history: l.room && room && l.room.roomId !== room.roomId ? [] : l.history,
          batch: events.length ? { seq: l.batch.seq + 1, events } : l.batch,
          log: [...events.flatMap((e) => describe(e, view, serverTime)).reverse(), ...l.log].slice(0, 200),
        }));
      },
      onStatus: (status, { rtt }) => setLive((l) => ({ ...l, status, rtt })),
      onError: (code, message) => {
        // stale invite / room gone / locked room: stop retrying and let the player fix it in the lobby
        if (code === "no_room" || code === "need_password" || code === "bad_password") connRef.current?.close();
        if (code === "need_password" || code === "bad_password") setNeedPw(true);
        setLive((l) => ({ ...l, error: ERRORS[code] ?? message ?? code }));
      },
      onAck: (_reqId, ok, error) => {
        if (ok) return;
        setLive((l) => ({
          ...l,
          ackFailSeq: l.ackFailSeq + 1,
          error: error && error !== "stale_turn" && error !== "not_your_turn" ? (ERRORS[error] ?? error) : l.error,
        }));
      },
      onHistory: (hands, since) => setLive((l) => {
        if (since === undefined) return { ...l, history: hands };
        const byNo = new Map(l.history.map((h) => [h.handNo, h]));
        for (const h of hands) byNo.set(h.handNo, h);
        const merged = [...byNo.values()].sort((a, b) => b.handNo - a.handNo).slice(0, 200);
        return { ...l, history: merged };
      }),
      onChat: (m) => setLive((l) => (l.log.some((x) => x.kind === "chat" && x.at === m.at && x.text === m.text) ? l
        : { ...l, log: [{ id: logSeq++, at: m.at, kind: "chat" as const, seat: m.seat, who: m.from, text: m.text }, ...l.log].slice(0, 200) })),
    });
  };

  useEffect(() => {
    if (browserKV.get("poker.token")) connect({});
    return () => connRef.current?.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** re-enter a room from "我的牌局" with that room's own session token */
  const resume = (r: SavedRoom) => {
    setJustLeft(null);
    browserKV.set("poker.token", r.token);
    browserKV.set("poker.room", r.roomId);
    connect({});
  };

  /** the room just left from this screen: offered back on the home page (undo for 离开) */
  const [justLeft, setJustLeft] = useState<SavedRoom | null>(null);
  const leave = () => {
    const tok = browserKV.get("poker.token");
    setJustLeft(loadRooms().find((r) => r.token === tok) ?? null);
    connRef.current?.forget();
    connRef.current?.close();
    connRef.current = null;
    setLive(EMPTY);
  };

  if ((!live.view || !connRef.current) && page) {
    return page.kind === "review"
      ? <ReviewPage onBack={() => setPage(null)} initialKey={page.key} />
      : <StatsPage onBack={() => setPage(null)} onOpenHand={(key) => setPage({ kind: "review", key })} />;
  }
  if (!live.view || !connRef.current) {
    return (
      <div className="lobby">
        <div className="lobby-card">
          <div className="brand-mark">♠</div>
          {justLeft && (
            <div className="undo-row left-banner">
              <span className="small">已离开房间 <b className="mono">#{justLeft.roomId}</b></span>
              <button className="btn btn-sm btn-primary" onClick={() => resume(justLeft)}>回到房间</button>
              <button className="btn btn-sm" aria-label="关闭" onClick={() => setJustLeft(null)}>×</button>
            </div>
          )}
          <h1 className="display">Poker</h1>
          <p className="sub">Texas Hold’em · 好友联机 · AI 陪练</p>
          {(live.status === "connecting" || live.status === "reconnecting") && <p className="muted">连接中…</p>}
          <label className="field">
            <span>昵称</span>
            <input placeholder="输入你的昵称" value={name} maxLength={16} onChange={(e) => setName(e.target.value)} />
          </label>
          <button className="btn btn-primary btn-lg" disabled={custom && !!createCfg.error} onClick={() => {
            browserKV.set("poker.createCfg", JSON.stringify({ settings: createCfg.settings, seats: createCfg.seats }));
            connect({ create: true, password: createPw.trim() || undefined, createSettings: { settings: createCfg.settings, seats: createCfg.seats } });
          }}>创建房间</button>
          <button className="linkish" aria-expanded={custom} onClick={() => setCustom((c) => !c)}>
            {custom ? "收起规则设置" : `自定义规则 · 盲注 ${createCfg.settings.sb}/${createCfg.settings.bb} · ${createCfg.seats} 人桌`}
          </button>
          {custom && (
            <label className="field">
              <span>房间密码（可选，留空即不设）</span>
              <input type="text" autoComplete="off" maxLength={32} placeholder="设了密码，别人凭房间号也进不来" value={createPw} onChange={(e) => setCreatePw(e.target.value)} />
            </label>
          )}
          {custom && (
            <SettingsForm initial={createCfg.settings} seats={createCfg.seats}
              onSeats={(n) => setCreateCfg((c) => ({ ...c, seats: n }))}
              onChange={(settings, error) => setCreateCfg((c) => ({ ...c, settings, error }))} />
          )}
          <div className="join">
            <input placeholder="6 位房间号" inputMode="numeric" value={code} onChange={(e) => { setCode(e.target.value.trim()); setNeedPw(false); }} />
            <button className="btn btn-lg" disabled={!code || (needPw && !joinPw)} onClick={() => connect({ roomId: code, password: joinPw || undefined })}>加入</button>
          </div>
          {needPw && (
            <label className="field">
              <span>这个房间有密码</span>
              <input type="password" autoComplete="off" placeholder="输入房间密码" maxLength={32} value={joinPw} autoFocus
                onChange={(e) => setJoinPw(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && code && joinPw) connect({ roomId: code, password: joinPw }); }} />
            </label>
          )}
          {live.error && <p className="error">{live.error}</p>}
          {loadRooms().length > 0 && (
            <div className="review-entry">
              <button className="btn" onClick={() => setPage({ kind: "review" })}>手牌复盘</button>
              <button className="btn" onClick={() => setPage({ kind: "stats" })}>个人数据</button>
            </div>
          )}
          {live.status === "closed" && !browserKV.get("poker.token") && <MyGames onResume={resume} />}
          {/* Android phone browsers get the app; hidden inside the app itself and on desktop */}
          {/Android/i.test(navigator.userAgent) && !(window as unknown as { Capacitor?: unknown }).Capacitor && (
            <a className="btn apk-link" href="/poker.apk" download="poker.apk">下载安卓 App</a>
          )}
        </div>
        <SkinPicker skin={skin} onPick={setSkin} />
      </div>
    );
  }
  return (
    <Table live={live} conn={connRef.current} onLeave={leave}
      skinPicker={<SkinPicker skin={skin} onPick={setSkin} compact />} />
  );
}

/**
 * Theme menu: the trigger button never disappears; the list is an anchored dropdown that closes on
 * outside click / Escape / selection. Lobby uses the same control.
 */
export function SkinPicker({ skin, onPick }: { skin: string; onPick: (id: string) => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ up: boolean; maxH: number }>({ up: false, maxH: 480 });
  const wrap = useRef<HTMLDivElement>(null);
  const toggle = () => {
    if (!open && wrap.current) {
      // open toward the side with room (the visual viewport excludes mobile browser toolbars)
      const r = wrap.current.getBoundingClientRect();
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const below = vh - r.bottom - 12, above = r.top - 12;
      const want = SKINS.length * 34 + 12;
      const up = below < want && above > below;
      setPlace({ up, maxH: Math.max(160, Math.min(want, up ? above : below)) });
    }
    setOpen((o) => !o);
  };
  const cur = SKINS.find((s) => s.id === skin) ?? SKINS[0];
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="menu-wrap" ref={wrap}>
      <button className="btn btn-sm" aria-haspopup="listbox" aria-expanded={open} onClick={toggle} title="界面风格">
        <Swatch s={cur.swatch} /><span className="skin-label">{cur.name}</span><span className="caret">▾</span>
      </button>
      {open && (
        <ul className={`menu${place.up ? " up" : ""}`} role="listbox" style={{ maxHeight: place.maxH }}>
          {SKINS.map((s) => (
            <li key={s.id}>
              <button role="option" aria-selected={s.id === skin} className={`menu-item${s.id === skin ? " on" : ""}`}
                onClick={() => { onPick(s.id); setOpen(false); }}>
                <Swatch s={s.swatch} />
                <span>{s.name}</span>
                {s.id === skin && <span className="check">✓</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Swatch({ s }: { s: [string, string, string] }) {
  return <span className="swatch">{s.map((c) => <i key={c} style={{ background: c }} />)}</span>;
}

const ERRORS: Record<string, string> = {
  no_room: "房间不存在", seat_taken: "座位已被占用", in_hand: "当前这手牌结束后才能操作", not_host: "只有房主可以操作",
  stack_full: "筹码已满，无需补码", not_seated: "你还没有入座",
  paused: "已暂停，继续后再操作", not_solo: "只有你一个真人玩家（其余都是机器人）时才能暂停",
  stale_turn: "局面已更新，请重新操作", illegal_action: "该操作当前不可用",
};

const KIND: Record<string, string> = { fold: "弃牌", check: "过牌", call: "跟注", raise: "加注" };

const STREET_CN: Record<string, string> = { flop: "翻牌", turn: "转牌", river: "河牌" };

function describe(e: GameEvent, v: TableView, at: number): LogLine[] {
  const who = (i: number) => v.seats[i]?.name || `座位${i + 1}`;
  const row = (kind: LogLine["kind"], text: string, seat?: number): LogLine => ({ id: logSeq++, at, kind, seat, who: seat === undefined ? undefined : who(seat), text });
  switch (e.t) {
    case "hand": return [row("sys", `第 ${e.handNo} 手 · 庄家 ${who(e.dealer)}`)];
    case "blind": return [row("act", `${e.amount === v.config.bb ? "大盲" : "小盲"} ${e.amount.toLocaleString()}`, e.seat)];
    case "act": return [row("act", `${e.allIn ? "全下" : KIND[e.kind]}${e.kind === "raise" && !e.allIn ? ` ${e.to.toLocaleString()}` : e.amount && e.kind !== "raise" ? ` ${e.amount.toLocaleString()}` : e.allIn ? ` ${e.to.toLocaleString()}` : ""}${e.auto ? "（超时自动）" : ""}`, e.seat)];
    case "street": return [row("sys", `${STREET_CN[e.street] ?? e.street}`)];
    case "refund": return [row("sys", `退回 ${who(e.seat)} 未被跟注的 ${e.amount.toLocaleString()}`)];
    case "result": return e.result.winners.map((w) => row("win", `赢得 ${w.amount.toLocaleString()}${e.result.handNames[w.seat] ? ` · ${e.result.handNames[w.seat]}` : ""}`, w.seat));
    default: return [];
  }
}

/** game sounds, driven by the same events the log uses; "your turn" plays once per turn */
function playSounds(events: GameEvent[], v: TableView, turnRef: { current: number }) {
  for (const e of events) {
    if (e.t === "act") (e.kind === "fold" ? sfx.fold : e.kind === "check" ? sfx.check : sfx.chip)();
    else if (e.t === "street" || e.t === "hand") sfx.card();
    else if (e.t === "result" && e.result.winners.some((w) => w.seat === v.mySeat)) sfx.win();
  }
  if (v.toAct === v.mySeat && v.legal && turnRef.current !== v.turnSeq) { turnRef.current = v.turnSeq; sfx.turn(); }
}
