// Hands this device played (手牌复盘 / 个人数据). Fetched from /api/hands with the session tokens kept
// in "我的牌局", then cached in localStorage so the history outlives the server's room TTL / 300-hand cap.
// Each fetch asks only for hands newer than what is cached for that token.
import type { HandRecord } from "@poker/core";
import { browserKV } from "./net.ts";
import { loadRooms, markRoomsExpired } from "./MyGames.tsx";

export interface MyHand { key: string; token: string; roomId: string; heroId: string; hand: HandRecord }

const CACHE = "poker.hands.v1";
const FAV = "poker.fav.v1";
/** ~1–1.5 KB per hand: keeps the cache well under the 5 MB localStorage budget */
const MAX = 2000;

const keyOf = (roomId: string, h: HandRecord) => `${roomId}:${h.handNo}:${h.startedAt}`;

function readCache(): MyHand[] {
  try { return JSON.parse(browserKV.get(CACHE) ?? "[]") as MyHand[]; } catch { return []; }
}

function writeCache(list: MyHand[]) {
  let keep = list.slice(0, MAX);
  // a full quota must not lose everything: keep halving the oldest part until it fits
  while (keep.length) {
    try { localStorage.setItem(CACHE, JSON.stringify(keep)); return; } catch { keep = keep.slice(0, Math.floor(keep.length / 2)); }
  }
}

/** newest first; merges fresh server data into the device cache */
export async function loadMyHands(): Promise<{ hands: MyHand[]; offline: boolean }> {
  const cached = readCache();
  const saved = loadRooms().filter((r) => !r.expired);
  const tokens = saved.map((r) => r.token);
  const roomOf = new Map(saved.map((r) => [r.token, r.roomId]));
  if (!tokens.length) return { hands: cached, offline: false };
  const newest = new Map<string, number>();
  for (const c of cached) newest.set(c.token, Math.max(newest.get(c.token) ?? 0, c.hand.endedAt));
  // tokens with nothing cached need the full history; the rest only what is newer
  const groups = new Map<number, string[]>();
  for (const t of tokens) { const s = newest.get(t) ?? 0; groups.set(s, [...(groups.get(s) ?? []), t]); }
  let offline = false;
  const fresh: MyHand[] = [];
  await Promise.all([...groups].map(async ([since, toks]) => {
    try {
      const r = await fetch("/api/hands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: toks, since, rooms: toks.map((t) => ({ token: t, roomId: roomOf.get(t) })) }) });
      if (!r.ok) throw new Error(String(r.status));
      const d = await r.json() as { rooms: { token: string; roomId: string; me: string; hands: HandRecord[] }[]; gone?: string[] };
      if (d.gone?.length) markRoomsExpired(d.gone);
      for (const room of d.rooms) for (const h of room.hands) fresh.push({ key: keyOf(room.roomId, h), token: room.token, roomId: room.roomId, heroId: room.me, hand: h });
    } catch { offline = true; }
  }));
  const byKey = new Map(cached.map((c) => [c.key, c]));
  for (const f of fresh) byKey.set(f.key, f); // server copy wins (e.g. cards shown later)
  // only hands this player was dealt into (sitting out / away hands carry nothing to review)
  const all = [...byKey.values()].filter((m) => m.hand.players.some((p) => p.playerId === m.heroId)).sort((a, b) => b.hand.endedAt - a.hand.endedAt);
  if (fresh.length) writeCache(all);
  return { hands: all, offline };
}

export function loadFavs(): Set<string> {
  try { return new Set(JSON.parse(browserKV.get(FAV) ?? "[]") as string[]); } catch { return new Set(); }
}
export function toggleFav(key: string): Set<string> {
  const f = loadFavs();
  if (f.has(key)) f.delete(key); else f.add(key);
  browserKV.set(FAV, JSON.stringify([...f]));
  return f;
}
