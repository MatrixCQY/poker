// Wire protocol (JSON over WebSocket). Sync model:
// - The server is authoritative. Every state change bumps `v` and pushes a FULL per-viewer snapshot.
//   Clients replace their state wholesale and drop anything with v <= current, so lost / reordered /
//   duplicated messages can never desync a client.
// - Sessions survive disconnects: the client keeps `token` and re-attaches to the same seat (resume).
// - Actions carry a client-unique `reqId` (idempotent: retransmits are answered from a cache)
//   and the `turnSeq` they were decided on (stale decisions are rejected, never misapplied).
import { type Action, type GameEvent, type TableSettings, validateSettings } from "./game.ts";
import type { PreAction, TableView } from "./view.ts";
import type { HandRecord, LedgerRow } from "./history.ts";

export type ClientMsg =
  | { t: "hello"; token?: string; name: string; roomId?: string; create?: boolean; settings?: TableSettings; seats?: number; password?: string }
  | { t: "sit"; seat: number }
  | { t: "addBot"; seat: number; profile: string }
  | { t: "removeBot"; seat: number }
  | { t: "start" }
  | { t: "act"; reqId: string; turnSeq: number; action: Action }
  | { t: "sitOut"; value: boolean }
  /** top the stack back up to the starting stack (between hands) */
  | { t: "rebuy" }
  | { t: "history"; limit?: number; since?: number }
  /** queue (or clear with null) a decision for your next turn */
  | { t: "preAction"; mode: PreAction | null }
  /** leave the seat and cash out (deferred until your current hand ends) */
  | { t: "stand" }
  /** after the hand: show one or both hole cards (indices 0/1; default both); `seat` = a bot's seat to reveal both its cards */
  | { t: "show"; cards?: number[]; seat?: number }
  /** after an uncontested win: reveal the rest of the board (display only) */
  | { t: "rabbit" }
  | { t: "ready"; value: boolean }
  /** freeze / resume the table; only while you are the one human seated (everyone else is a bot) */
  | { t: "pause"; value: boolean }
  /** vote how many times to run an all-in board (1..3) */
  | { t: "rit"; n: number }
  /** top up by a chosen amount (cash games, between hands, within the max buy-in) */
  | { t: "buyIn"; amount: number }
  /** undo a pending stand-up */
  | { t: "cancelStand" }
  | { t: "unstand" }
  /** host: table settings, applied from the next hand (null withdraws queued settings) */
  | { t: "config"; settings: TableSettings | null }
  /** table chat */
  | { t: "chat"; text: string }
  /** emote on your own seat */
  | { t: "emote"; id: number }
  /** throw a prop at another seat */
  | { t: "throw"; target: number; id: number }
  | { t: "ping"; ts: number; v: number; rtt?: number };

export type ServerMsg =
  | { t: "welcome"; token: string; playerId: string; roomId: string; resumed: boolean }
  | { t: "state"; v: number; serverTime: number; view: TableView; events: GameEvent[]; room: RoomInfo }
  | { t: "ack"; reqId: string; ok: boolean; error?: string }
  | { t: "pong"; ts: number; serverTime: number; v: number }
  | { t: "history"; hands: HandRecord[]; since?: number }
  /** ephemeral effects: not part of the versioned state, never replayed */
  | { t: "fx"; kind: "emote"; from: number; id: number }
  | { t: "chat"; from: string; seat: number; text: string; at: number }
  | { t: "fx"; kind: "throw"; from: number; to: number; id: number }
  | { t: "error"; code: string; message: string };

export interface RoomInfo {
  roomId: string;
  hostId: string | null;
  running: boolean;
  createdAt: number;
  /** newest finished hand number, so clients know when to refresh history */
  lastHandNo: number;
  ledger: LedgerRow[];
  /** host settings queued for the next hand (withdrawable) */
  pendingConfig: TableSettings | null;
  /** blind schedule progress (time / players-remaining modes) */
  blinds: { mode: "fixed" | "time" | "players"; level: number; next: { at: number; sb: number; bb: number } | null; startedAt: number; minPlayers: number };
  /** connected players without a seat */
  spectators: string[];
  /** elimination finished: champion's name */
  champion: string | null;
  /** squid side game state (null when off) */
  squid: { round: number; pending: number; remaining: number; counts: Record<string, number> } | null;
  /** between hands with the ready check on: when the next hand starts at the latest, who is ready / still awaited (seats) */
  between: { deadline: number; ready: number[]; waiting: number[] } | null;
  /** joining needs a room password (the password itself never leaves the server) */
  locked: boolean;
  /** server time the table was paused at (0 = running); clocks shown to players stop at this instant */
  paused: number;
  /** bot kinds that played in this room: kind id -> hands, VPIP, PFR (shown when picking a bot) */
  botStats?: Record<string, { hands: number; vpip: number; pfr: number }>;
}

/**
 * Strict validation of anything that comes off the wire. The server never trusts the client:
 * unknown types, wrong field types, out-of-range numbers and oversized strings are rejected.
 */
export function parseClientMsg(raw: unknown): ClientMsg | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
  const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
  const optStr = (v: unknown, max: number) => v === undefined || str(v, max);
  switch (m.t) {
    case "hello": {
      if (!(str(m.name, 32) && optStr(m.token, 64) && optStr(m.roomId, 16) && optStr(m.password, 32) && (m.create === undefined || typeof m.create === "boolean"))) return null;
      if (m.seats !== undefined && !int(m.seats, 2, 10)) return null;
      let settings: TableSettings | undefined;
      if (m.settings !== undefined) {
        settings = parseSettings(m.settings) ?? undefined;
        if (!settings) return null;
      }
      return { t: "hello", name: m.name as string, token: m.token as string | undefined, roomId: m.roomId as string | undefined, create: m.create as boolean | undefined, settings, seats: m.seats as number | undefined, password: m.password ? (m.password as string) : undefined };
    }
    case "sit": case "removeBot":
      return int(m.seat, 0, 9) ? { t: m.t, seat: m.seat as number } : null;
    case "addBot":
      return int(m.seat, 0, 9) && str(m.profile, 32) ? { t: "addBot", seat: m.seat as number, profile: m.profile as string } : null;
    case "start": case "rebuy":
      return { t: m.t };
    case "sitOut":
      return typeof m.value === "boolean" ? { t: "sitOut", value: m.value } : null;
    case "history":
      return (m.limit === undefined || int(m.limit, 1, 200)) && (m.since === undefined || int(m.since, 0, Number.MAX_SAFE_INTEGER))
        ? { t: "history", limit: m.limit as number | undefined, ...(m.since !== undefined ? { since: m.since as number } : {}) } : null;
    case "preAction":
      return m.mode === null || m.mode === "checkFold" || m.mode === "check" || m.mode === "callAny" ? { t: "preAction", mode: m.mode } : null;
    case "stand":
      return { t: "stand" };
    case "show":
      return (m.cards === undefined || (Array.isArray(m.cards) && m.cards.length <= 2 && m.cards.every((c) => int(c, 0, 1))))
        && (m.seat === undefined || int(m.seat, 0, 9))
        ? { t: "show", cards: m.cards as number[] | undefined, ...(m.seat !== undefined ? { seat: m.seat as number } : {}) } : null;
    case "rabbit":
      return { t: "rabbit" };
    case "ready":
      return typeof m.value === "boolean" ? { t: "ready", value: m.value } : null;
    case "pause":
      return typeof m.value === "boolean" ? { t: "pause", value: m.value } : null;
    case "rit":
      return int(m.n, 1, 3) ? { t: "rit", n: m.n as number } : null;
    case "buyIn":
      return int(m.amount, 1, 1e12) ? { t: "buyIn", amount: m.amount as number } : null;
    case "cancelStand":
      return { t: "cancelStand" };
    case "unstand":
      return { t: "unstand" };
    case "chat":
      return str(m.text, 500) ? { t: "chat", text: m.text as string } : null;
    case "config": {
      if (m.settings === null) return { t: "config", settings: null };
      const settings = parseSettings(m.settings);
      return settings ? { t: "config", settings } : null;
    }
    case "emote":
      return int(m.id, 0, 63) ? { t: "emote", id: m.id as number } : null;
    case "throw":
      return int(m.id, 0, 63) && int(m.target, 0, 9) ? { t: "throw", id: m.id as number, target: m.target as number } : null;
    case "ping":
      return typeof m.ts === "number" && Number.isFinite(m.ts) && int(m.v, 0, Number.MAX_SAFE_INTEGER) && (m.rtt === undefined || int(m.rtt, 0, 60000))
        ? { t: "ping", ts: m.ts, v: m.v as number, rtt: m.rtt as number | undefined } : null;
    case "act": {
      const a = m.action as Record<string, unknown> | undefined;
      if (!str(m.reqId, 80) || !int(m.turnSeq, -1, Number.MAX_SAFE_INTEGER) || typeof a !== "object" || a === null) return null;
      if (a.kind !== "fold" && a.kind !== "check" && a.kind !== "call" && a.kind !== "raise") return null;
      if (a.kind === "raise" && !int(a.to, 1, 1e12)) return null;
      return { t: "act", reqId: m.reqId as string, turnSeq: m.turnSeq as number, action: a.kind === "raise" ? { kind: "raise", to: a.to as number } : { kind: a.kind } };
    }
    default:
      return null;
  }
}

/** Copy only known settings keys, then validate (rejects anything malformed). */
export function parseSettings(raw: unknown): TableSettings | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  const keys = ["sb", "bb", "startingStack", "actionTimeoutMs", "anteBb", "bigBlindCount", "ritVote", "muckLosers", "allowRabbit",
    "showEquity", "minBuyIn", "maxBuyIn", "format", "rebuys", "blindMode", "blindLevels", "squid", "squidBase", "readyTimeoutMs", "cashPer1000"] as const;
  const out: Record<string, unknown> = {};
  for (const k of keys) if (c[k] !== undefined) out[k] = k === "blindLevels" && Array.isArray(c[k])
    ? (c[k] as Record<string, unknown>[]).map((l) => ({ at: l?.at, sb: l?.sb, bb: l?.bb })) : c[k];
  const s = out as unknown as TableSettings;
  return validateSettings(s) === null ? s : null;
}

export const HEARTBEAT_MS = 2000;
/** client treats the link as dead after this long without any server message */
export const DEAD_LINK_MS = 15000;
