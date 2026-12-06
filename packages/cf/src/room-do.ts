/**
 * PokerRoom: one Durable Object per room. Wraps the same Room class the Node server uses and the shared
 * per-room message handling (server/src/dispatch.ts); this file is only the Cloudflare plumbing.
 *
 * Lessons carried over from bbsync (D:\Development\bbsync\docs\ISSUES.md S1-S3):
 * - Heartbeats must not wake the object: the client's plain "ping" every 2 s is answered by the runtime
 *   (setWebSocketAutoResponse); only a full JSON ping every ~14 s reaches us. An idle table (no timers)
 *   can then hibernate instead of burning the free plan's 13,000 GB-s/day.
 * - Hibernation drops memory but keeps sockets: the room is restored from SQLite in the constructor and
 *   each socket's player comes back from its attachment.
 * - One SQLite row holds the room (2 MB row limit; rooms are ~200 KB), written at most every SAVE_MS (1 s)
 *   (free plan: 100,000 rows written / day).
 */
import { DurableObject } from "cloudflare:workers";
import { historyFor, parseClientMsg, type ClientMsg, type ServerMsg, type TableSettings } from "@poker/core";
import { DEFAULT_TIMING, Room, type Client, type Player, type RoomSnapshot } from "../../server/src/room.ts";
import { greet, handleRoomMsg, joinRefusal } from "../../server/src/dispatch.ts";
import type { Env } from "./worker.ts";

/** per-socket state that survives hibernation (keep it tiny: attachments have a size limit) */
interface Att { roomId: string; create: boolean; playerId: string | null; at: number }

/** a restart (deploy / runtime update) loses at most this much play; ~1 write/s while a table is busy is far under 100k/day */
const SAVE_MS = 1000;
const ROOM_TTL_MS = 7 * 24 * 3600_000; // untouched rooms delete themselves
const STALE_MS = 30_000; // no heartbeat for this long: the socket is dead even if the runtime hasn't noticed
const MAX_ROW = 1_900_000;
const BURST = 60;
const PER_SEC = 30;

export class PokerRoom extends DurableObject<Env> {
  private room: Room | null = null;
  private clients = new WeakMap<WebSocket, Client>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private alarmSet = false;
  /** per-socket message budget (token bucket, in memory: a wake-up simply starts it full again) */
  private budget = new WeakMap<WebSocket, { tokens: number; at: number; strikes: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)");
    const row = ctx.storage.sql.exec<{ v: string }>("SELECT v FROM kv WHERE k = 'room'").toArray()[0];
    if (row) this.adopt(Room.restore(JSON.parse(row.v) as RoomSnapshot, DEFAULT_TIMING), true);
    // one line per construction (first use, wake from hibernation, restart): `wrangler tail` shows how often rooms wake
    console.log(`PokerRoom constructed: room=${this.room?.id ?? "-"} sockets=${ctx.getWebSockets().length}`);
  }

  // ------------------------------------------------------------ room lifecycle
  private adopt(room: Room, reattach: boolean) {
    this.room = room;
    room.onChange = () => this.scheduleSave();
    if (!reattach) return;
    // woke from hibernation (or the object was restarted): give every open socket its player back
    let any = false;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Att | null;
      const p = a?.playerId ? room.players.get(a.playerId) : undefined;
      if (!p) continue;
      p.clients.add(this.client(ws));
      if (p.seat >= 0) room.table.seats[p.seat].connected = true;
      any = true;
    }
    if (any) room.commit(); // everyone gets the current state
  }

  private client(ws: WebSocket): Client {
    let c = this.clients.get(ws);
    if (!c) {
      c = { send: (m: ServerMsg) => { try { ws.send(JSON.stringify(m)); } catch { /* closing */ } } };
      this.clients.set(ws, c);
    }
    return c;
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.save(); }, SAVE_MS);
  }

  private save() {
    const room = this.room;
    if (!room) return;
    let data = JSON.stringify(room.snapshot());
    if (data.length > MAX_ROW) {
      // never let the row limit lose the whole room: keep fewer hand records instead
      room.recorder.records = room.recorder.records.slice(-100);
      data = JSON.stringify(room.snapshot());
      console.warn(`room ${room.id}: snapshot trimmed to ${data.length} bytes`);
    }
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO kv (k, v) VALUES ('room', ?)", data);
    if (!this.alarmSet) { this.alarmSet = true; void this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS); }
  }

  /** room garbage collection: a week without activity and nobody connected -> delete everything */
  async alarm(): Promise<void> {
    const room = this.room;
    const idleFor = room ? Date.now() - room.lastActive : Infinity;
    if (idleFor > ROOM_TTL_MS && this.ctx.getWebSockets().length === 0) {
      room?.dispose();
      this.room = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    await this.ctx.storage.setAlarm((room?.lastActive ?? Date.now()) + ROOM_TTL_MS);
  }

  // ------------------------------------------------------------ HTTP: sockets + home-page APIs
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "POST" && (url.pathname === "/summary" || url.pathname === "/hands")) {
      const { token, since } = (await req.json()) as { token: string; since?: number };
      const room = this.room;
      const p = room ? this.byToken(token) : undefined;
      if (!room || !p) return Response.json({ room: null });
      if (url.pathname === "/hands") {
        const hands = historyFor(room.recorder.records, p.playerId, room.recorder.max).filter((h) => h.endedAt > (since ?? 0));
        return Response.json({ room: { token, roomId: room.id, me: p.playerId, hands } });
      }
      const info = room.roomInfo();
      return Response.json({ room: {
        token, roomId: room.id, me: p.playerId, createdAt: room.createdAt, running: room.running,
        hands: room.table.handNo, config: room.table.config, ledger: info.ledger,
        online: [...room.players.values()].filter((x) => x.clients.size > 0).length,
      } });
    }

    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const roomId = req.headers.get("x-room-id") ?? "";
    const create = req.headers.get("x-create") === "1";
    if (create && this.room) return new Response("room id taken", { status: 409 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ roomId, create, playerId: null, at: Date.now() } satisfies Att);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** same limits as the Node server (burst 60, 30 / s); sustained flooding closes the socket */
  private allow(ws: WebSocket): boolean {
    const now = Date.now();
    const b = this.budget.get(ws) ?? { tokens: BURST, at: now, strikes: 0 };
    b.tokens = Math.min(BURST, b.tokens + ((now - b.at) / 1000) * PER_SEC);
    b.at = now;
    this.budget.set(ws, b);
    if (b.tokens < 1) {
      if (++b.strikes > BURST) { try { ws.close(1008, "rate limited"); } catch { /* gone */ } }
      return false;
    }
    b.tokens -= 1;
    return true;
  }

  private byToken(token: string | undefined): Player | undefined {
    if (!token || !this.room) return undefined;
    for (const p of this.room.players.values()) if (p.token === token) return p;
    return undefined;
  }

  // ------------------------------------------------------------ WebSocket events
  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string") return;
    if (raw === "ping") { ws.send("pong"); return; } // normally answered by the runtime
    const a = ws.deserializeAttachment() as Att | null;
    if (!a) { ws.close(1011, "no attachment"); return; }
    if (!this.allow(ws)) return;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return; }
    const msg: ClientMsg | null = parseClientMsg(parsed);
    const send = this.client(ws).send;
    if (!msg) { send({ t: "error", code: "bad_message", message: "malformed message" }); return; }
    try {
      if (msg.t === "ping") {
        const p = a.playerId ? this.room?.players.get(a.playerId) : undefined;
        if (p && msg.rtt !== undefined) p.rtt = msg.rtt;
        send({ t: "pong", ts: msg.ts, serverTime: Date.now(), v: this.room?.v ?? 0 });
      } else if (msg.t === "hello") {
        this.hello(ws, a, msg);
      } else {
        const p = a.playerId ? this.room?.players.get(a.playerId) : undefined;
        if (!this.room || !p) { send({ t: "error", code: "no_session", message: "send hello first" }); return; }
        handleRoomMsg(this.room, p, msg, send);
      }
    } catch (e) {
      console.error("handler error", msg.t, e);
      send({ t: "error", code: "internal", message: "服务器内部错误" });
    }
    this.sweep();
  }

  private hello(ws: WebSocket, a: Att, msg: Extract<ClientMsg, { t: "hello" }>) {
    const send = this.client(ws).send;
    const name = (msg.name || "玩家").slice(0, 16);
    // 1) resume: same seat, same chips
    const old = this.byToken(msg.token);
    if (old && this.room) {
      this.leave(ws, a);
      ws.serializeAttachment({ ...a, playerId: old.playerId, at: Date.now() } satisfies Att);
      send({ t: "welcome", token: old.token, playerId: old.playerId, roomId: this.room.id, resumed: true });
      this.room.attach(old, this.client(ws));
      greet(this.room, old, send);
      return;
    }
    // 2) new player: create the room (first socket of a fresh id) or join it
    if (!this.room) {
      if (!a.create || !a.roomId) { send({ t: "error", code: "no_room", message: "房间不存在" }); return; }
      const settings: Partial<TableSettings> & { seats?: number } = { ...(msg.settings ?? {}), ...(msg.seats ? { seats: msg.seats } : {}) };
      const created = new Room(a.roomId, settings, DEFAULT_TIMING);
      created.password = msg.password ?? null;
      this.adopt(created, false);
    } else {
      const refused = joinRefusal(this.room, msg.password);
      if (refused) { send({ t: "error", code: refused, message: { need_password: "这个房间需要密码", bad_password: "房间密码不对" }[refused] }); return; }
    }
    const room = this.room!;
    const token = crypto.randomUUID();
    const playerId = crypto.randomUUID();
    const p = room.join(playerId, token, name);
    ws.serializeAttachment({ ...a, playerId, at: Date.now() } satisfies Att);
    send({ t: "welcome", token, playerId, roomId: room.id, resumed: false });
    room.attach(p, this.client(ws));
    send(room.stateFor(p));
    this.save(); // a new room / player must survive an immediate eviction
  }

  async webSocketClose(ws: WebSocket): Promise<void> { this.gone(ws); }
  async webSocketError(ws: WebSocket): Promise<void> { this.gone(ws); }

  private gone(ws: WebSocket) {
    const a = ws.deserializeAttachment() as Att | null;
    if (a) this.leave(ws, a);
  }

  private leave(ws: WebSocket, a: Att) {
    const p = a.playerId ? this.room?.players.get(a.playerId) : undefined;
    if (p && this.room) this.room.detach(p, this.client(ws));
  }

  /** close sockets whose heartbeat stopped (phone asleep, NAT dropped the flow) */
  private sweep() {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Att | null;
      const beat = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (now - Math.max(beat, a?.at ?? 0) > STALE_MS) {
        if (a) this.leave(ws, a);
        try { ws.close(1001, "heartbeat lost"); } catch { /* already gone */ }
      }
    }
  }
}
