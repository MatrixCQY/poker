// "我的牌局": every room this device has played in, with settings and everyone's result.
// Device-local identity for now (session tokens kept in localStorage); an account system can later
// replace `loadRooms()` with a server-side list without changing the summary API.
import { useEffect, useState } from "react";
import type { LedgerRow, TableConfig } from "@poker/core";
import { browserKV } from "./net.ts";
import { fmt, fmtCash, signed, toCash, tone } from "./Table.tsx";

const cashSigned = (chips: number, rate: number) => {
  const x = toCash(chips, rate);
  return x > 0 ? "+" + fmtCash(x) : x < 0 ? "\u2212" + fmtCash(-x) : "$0.00";
};

export interface SavedRoom { roomId: string; token: string; name: string; firstSeen: number; lastSeen: number; expired?: boolean }
interface Summary {
  token: string; roomId: string; me: string; createdAt: number; running: boolean; hands: number;
  config: TableConfig; ledger: LedgerRow[]; online: number;
}

const KEY = "poker.rooms";

export function loadRooms(): SavedRoom[] {
  try { return JSON.parse(browserKV.get(KEY) ?? "[]") as SavedRoom[]; } catch { return []; }
}

/** remember (or refresh) a room this device has a seat/session in */
let lastWrite = { key: "", at: 0 };
export function rememberRoom(roomId: string, token: string, name: string) {
  const now = Date.now();
  // called on every state push: only touch storage when something changed or every 30s
  const key = `${roomId}:${token}:${name}`;
  const all = loadRooms();
  const prev = all.find((r) => r.token === token);
  if (!prev?.expired && lastWrite.key === key && now - lastWrite.at < 30_000) return;
  lastWrite = { key, at: now };
  const rooms = all.filter((r) => r.token !== token);
  rooms.unshift({ roomId, token, name, firstSeen: prev?.firstSeen ?? now, lastSeen: now });
  browserKV.set(KEY, JSON.stringify(rooms.slice(0, 50)));
}

export function markRoomsExpired(tokens: string[]) {
  if (!tokens.length) return;
  const gone = new Set(tokens);
  const rooms = loadRooms();
  let changed = false;
  const next = rooms.map((r) => {
    if (gone.has(r.token) && !r.expired) { changed = true; return { ...r, expired: true }; }
    return r;
  });
  if (changed) browserKV.set(KEY, JSON.stringify(next));
}

export function forgetRoom(token: string) {
  browserKV.set(KEY, JSON.stringify(loadRooms().filter((r) => r.token !== token)));
}

export function MyGames({ onResume }: { onResume: (r: SavedRoom) => void }) {
  const [rooms, setRooms] = useState<Summary[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const saved = loadRooms();
  const active = saved.filter((r) => !r.expired);

  useEffect(() => {
    if (!active.length) { setRooms([]); return; }
    fetch("/api/summary", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: active.map((r) => r.token), rooms: active.map((r) => ({ token: r.token, roomId: r.roomId })) }) })
      .then((r) => (r.ok ? r.json() : { rooms: [] }))
      .then((d: { rooms: Summary[]; gone?: string[] }) => {
        if (d.gone?.length) markRoomsExpired(d.gone);
        setRooms(d.rooms);
      })
      .catch(() => setRooms([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!saved.length) return null;
  return (
    <section className="my-games">
      <div className="mg-head"><b>我的牌局</b><span className="muted small">本设备参与过的房间</span></div>
      {rooms === null && <p className="muted small">读取中…</p>}
      {rooms?.length === 0 && <p className="muted small">服务器上已没有这些房间的记录</p>}
      {rooms?.map((s) => {
        const meRow = s.ledger.find((r) => r.playerId === s.me);
        const local = saved.find((r) => r.token === s.token);
        const isOpen = open === s.token;
        return (
          <div key={s.token} className={`mg-room${isOpen ? " open" : ""}`}>
            <button className="mg-row" onClick={() => setOpen(isOpen ? null : s.token)}>
              <span className="mono mg-id">#{s.roomId}</span>
              <span className="mg-meta">
                {new Date(local?.lastSeen ?? s.createdAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}
                {" · "}盲注 <span className="num">{s.config.sb}/{s.config.bb}</span>{" · "}{s.hands} 手{s.online ? ` · ${s.online} 人在线` : ""}
              </span>
              <span className={`num mg-net ${meRow ? tone(meRow.net) : "flat"}`}>
                {meRow ? signed(meRow.net) : "—"}
                {/* rooms with a money rate also show the result in money */}
                {meRow && s.config.cashPer1000 ? <small className="mg-cash">{cashSigned(meRow.net, s.config.cashPer1000)}</small> : null}
              </span>
            </button>
            {isOpen && (
              <div className="mg-detail">
                <p className="kicker">
                  设置：盲注 {s.config.sb}/{s.config.bb} · 买入 {fmt(s.config.startingStack)} · 行动时限 {s.config.actionTimeoutMs / 1000}s · {s.config.seats} 人桌
                  {s.config.cashPer1000 ? ` · 每 1000 筹码 = $${s.config.cashPer1000}` : ""}
                </p>
                <table className="data compact">
                  <thead><tr><th>玩家</th><th className="r">买入</th><th className="r">带走</th><th className="r">筹码</th><th className="r">盈亏</th></tr></thead>
                  <tbody>
                    {s.ledger.map((r) => (
                      <tr key={r.playerId} className={r.playerId === s.me ? "me" : ""}>
                        <td><span className="pn">{r.name}</span>{r.isBot && <span className="tag-mini">AI</span>}{r.seat < 0 && <span className="tag-mini">已离桌</span>}</td>
                        <td className="r num">{fmt(r.buyIn)}</td>
                        <td className="r num">{r.cashOut ? fmt(r.cashOut) : "—"}</td>
                        <td className="r num">{fmt(r.stack)}</td>
                        <td className={`r num ${tone(r.net)}`}>{signed(r.net)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="row-gap">
                  {local && <button className="btn btn-sm btn-primary" onClick={() => onResume(local)}>回到这个房间</button>}
                  <button className="btn btn-sm" onClick={() => { forgetRoom(s.token); setRooms((x) => x?.filter((y) => y.token !== s.token) ?? null); }}>从列表移除</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
