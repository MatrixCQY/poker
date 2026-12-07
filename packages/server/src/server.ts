import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { randomUUID, randomInt } from "node:crypto";
import { brotliCompressSync, constants as zc, gzipSync } from "node:zlib";
import { WebSocketServer, type WebSocket } from "ws";
import { type ClientMsg, type ServerMsg, historyFor, parseClientMsg } from "@poker/core";
import { DEFAULT_TIMING, type Player, Room, type RoomSnapshot, type RoomTiming } from "./room.ts";
import { greet, handleRoomMsg, joinRefusal } from "./dispatch.ts";

export interface ServerOptions {
  port: number;
  host?: string;
  staticDir?: string;
  dataFile?: string;
  timing?: RoomTiming;
  /** server drops a socket after this long without any client message (client pings every 2s) */
  idleTimeoutMs?: number;
  /** browser origins allowed to open a WebSocket (e.g. https://poker.example.com); empty = any */
  allowedOrigins?: string[];
  /** behind a reverse proxy: take the client IP from X-Forwarded-For */
  trustProxy?: boolean;
  /** simultaneous sockets per client IP */
  maxConnsPerIp?: number;
  /** per-socket message budget: burst capacity and sustained messages per second */
  msgBurst?: number;
  msgPerSec?: number;
  /** hard cap on rooms kept in memory */
  maxRooms?: number;
  /** rooms with nobody connected are forgotten after this long without activity */
  roomTtlMs?: number;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".apk": "application/vnd.android.package-archive",
};

/** each room file is rewritten at most this often while it changes */
export const SAVE_EVERY_MS = 2000;

export class PokerServer {
  rooms = new Map<string, Room>();
  sessions = new Map<string, { roomId: string; playerId: string }>(); // token -> who
  http: Server;
  wss: WebSocketServer;
  private opts: Required<Omit<ServerOptions, "staticDir" | "dataFile">> & Pick<ServerOptions, "staticDir" | "dataFile">;
  private connsPerIp = new Map<string, number>();
  private lastGc = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** rooms changed since the last write (each room is its own file: only these get rewritten) */
  private dirty = new Set<string>();
  private sweeper: ReturnType<typeof setInterval>;

  constructor(opts: ServerOptions) {
    this.opts = {
      host: "0.0.0.0", timing: DEFAULT_TIMING, idleTimeoutMs: 25_000, allowedOrigins: [], trustProxy: false,
      maxConnsPerIp: 30, msgBurst: 60, msgPerSec: 30, maxRooms: 5000, roomTtlMs: 7 * 24 * 3600_000, ...opts,
    };
    this.load();
    this.http = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/healthz") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify({ ok: true, rooms: this.rooms.size, sockets: this.wss.clients.size }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/summary") return this.summary(req, res);
      if (req.method === "POST" && req.url === "/api/hands") return this.hands(req, res);
      if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405).end(); return; }
      this.serveStatic(req.url ?? "/", res, String(req.headers["accept-encoding"] ?? ""));
    });
    this.wss = new WebSocketServer({
      server: this.http, path: "/ws", maxPayload: 16 * 1024,
      // Browsers always send Origin: reject other sites' pages before the upgrade completes.
      // No Origin = a non-browser client (native app, CLI); Origin is trivially forgeable there anyway,
      // so it isn't an auth signal — sessions/tokens are.
      verifyClient: ({ origin }: { origin?: string }) => !this.opts.allowedOrigins.length || !origin || this.opts.allowedOrigins.includes(origin),
    });
    this.wss.on("connection", (ws, req) => this.onConnection(ws, req));
    this.sweeper = setInterval(() => this.sweep(), 1000);
  }

  listen(): Promise<number> {
    return new Promise((resolve) => {
      this.http.listen(this.opts.port, this.opts.host, () => {
        const a = this.http.address();
        resolve(typeof a === "object" && a ? a.port : this.opts.port);
      });
    });
  }

  async close() {
    clearInterval(this.sweeper);
    for (const r of this.rooms.values()) r.dispose();
    this.flushSave();
    for (const c of this.wss.clients) c.terminate();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }

  // ------------------------------------------------------------ static files (built web client)
  /** compressed copies of text assets, keyed by encoding + path + mtime */
  private zcache = new Map<string, Buffer>();

  private serveStatic(url: string, res: import("node:http").ServerResponse, acceptEncoding = "") {
    const dir = this.opts.staticDir;
    if (!dir) { res.writeHead(404).end(); return; }
    let path: string;
    try { path = decodeURIComponent(url.split("?")[0]); } catch { res.writeHead(400).end(); return; }
    let file = normalize(join(dir, path));
    if (!file.startsWith(normalize(dir))) { res.writeHead(403).end(); return; }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(dir, "index.html"); // SPA fallback
    if (!existsSync(file)) { res.writeHead(404).end("client not built: run npm run build"); return; }
    const type = MIME[extname(file)] ?? "application/octet-stream";
    const headers: Record<string, string> = {
      "content-type": type, vary: "Accept-Encoding",
      "cache-control": file.endsWith("index.html") || file.endsWith(".apk") ? "no-cache" : /[\\/]assets[\\/]/.test(file) ? "public, max-age=31536000, immutable" /* content-hashed by Vite */ : "max-age=3600",
    };
    // compress text once per file version: the home uplink behind the tunnel is the bottleneck
    const enc = /\b(text|javascript|json|svg|manifest)/.test(type) ? (/\bbr\b/.test(acceptEncoding) ? "br" : /\bgzip\b/.test(acceptEncoding) ? "gzip" : "") : "";
    if (!enc) { res.writeHead(200, headers).end(readFileSync(file)); return; }
    const key = `${enc}:${file}:${statSync(file).mtimeMs}`;
    let body = this.zcache.get(key);
    if (!body) {
      const raw = readFileSync(file);
      body = enc === "br" ? brotliCompressSync(raw, { params: { [zc.BROTLI_PARAM_QUALITY]: 9 } }) : gzipSync(raw, { level: 9 });
      if (this.zcache.size > 200) this.zcache.clear();
      this.zcache.set(key, body);
    }
    res.writeHead(200, { ...headers, "content-encoding": enc }).end(body);
  }

  // ------------------------------------------------------------ "my games" on the home page
  /**
   * POST /api/summary {tokens: string[]} -> settings + ledger of every room those session tokens belong to.
   * Tokens travel in the body (never in URLs/logs); a token only ever reveals rooms its owner played in.
   */
  /** POST body {tokens: string[], ...}: every endpoint here is keyed by the session tokens the device holds */
  private readTokens(req: IncomingMessage, res: import("node:http").ServerResponse, then: (tokens: string[], body: Record<string, unknown>) => void) {
    let body = "";
    let tooBig = false;
    req.on("data", (c: Buffer) => { body += c; if (body.length > 16_384) { tooBig = true; req.destroy(); } });
    req.on("end", () => {
      if (tooBig) return;
      let parsed: Record<string, unknown> = {};
      try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { /* falls through to 400 */ }
      const tokens = parsed.tokens;
      if (!Array.isArray(tokens) || tokens.length > 50 || !tokens.every((t) => typeof t === "string" && t.length <= 64)) {
        res.writeHead(400, { "content-type": "application/json" }).end('{"error":"bad_request"}');
        return;
      }
      then(tokens as string[], parsed);
    });
  }

  private sendJson(req: IncomingMessage, res: import("node:http").ServerResponse, data: unknown) {
    const raw = Buffer.from(JSON.stringify(data));
    const headers = { "content-type": "application/json", "cache-control": "no-store", vary: "Accept-Encoding" };
    if (raw.length > 1024 && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
      res.writeHead(200, { ...headers, "content-encoding": "gzip" }).end(gzipSync(raw, { level: 6 }));
    } else res.writeHead(200, headers).end(raw);
  }

  /**
   * "手牌复盘 / 个人数据": the hand records of every room this device played in, as the token's player
   * may see them (own cards always, others only when shown). `since` (ms) returns only newer hands.
   */
  private hands(req: IncomingMessage, res: import("node:http").ServerResponse) {
    this.readTokens(req, res, (tokens, body) => {
      const since = typeof body.since === "number" ? body.since : 0;
      const gone: string[] = [];
      const rooms = tokens.flatMap((token) => {
        const sess = this.sessions.get(token);
        const room = sess && this.rooms.get(sess.roomId);
        if (!sess || !room) { gone.push(token); return []; }
        const hands = historyFor(room.recorder.records, sess.playerId, room.recorder.max).filter((h) => h.endedAt > since);
        return [{ token, roomId: room.id, me: sess.playerId, hands }];
      });
      this.sendJson(req, res, { rooms, gone });
    });
  }

  private summary(req: IncomingMessage, res: import("node:http").ServerResponse) {
    this.readTokens(req, res, (tokens) => {
      const gone: string[] = [];
      const rooms = tokens.flatMap((token) => {
        const sess = this.sessions.get(token);
        const room = sess && this.rooms.get(sess.roomId);
        if (!sess || !room) { gone.push(token); return []; }
        const info = room.roomInfo();
        return [{
          token, roomId: room.id, me: sess.playerId, createdAt: room.createdAt, running: room.running,
          hands: room.table.handNo, config: room.table.config, ledger: info.ledger,
          online: [...room.players.values()].filter((p) => p.clients.size > 0).length,
        }];
      });
      this.sendJson(req, res, { rooms, gone });
    });
  }

  // ------------------------------------------------------------ persistence (atomic write)
  // Persistence: one file per room under <dataFile dir>/rooms/, written only when that room changed,
  // at most once per SAVE_EVERY_MS (changes in between coalesce). A legacy single state file is migrated.
  private roomsDir() { return join(dirname(this.opts.dataFile!), "rooms"); }

  private adopt(s: RoomSnapshot) {
    if (this.rooms.has(s.id)) return;
    const room = Room.restore(s, this.opts.timing);
    room.onChange = () => this.markDirty(room.id);
    this.rooms.set(room.id, room);
    for (const p of room.players.values()) this.sessions.set(p.token, { roomId: room.id, playerId: p.playerId });
  }

  private load() {
    const f = this.opts.dataFile;
    if (!f) return;
    const dir = this.roomsDir();
    if (existsSync(dir)) {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        try { this.adopt(JSON.parse(readFileSync(join(dir, name), "utf8")) as RoomSnapshot); }
        catch (e) { console.error("room file unreadable, skipped:", name, e); }
      }
    }
    if (existsSync(f)) {
      // legacy: everything in one file -> split into per-room files, keep the old file as a backup
      try {
        const data = JSON.parse(readFileSync(f, "utf8")) as { rooms: RoomSnapshot[] };
        for (const s of data.rooms) { this.adopt(s); this.dirty.add(s.id); }
        this.flushSave();
        renameSync(f, `${f}.migrated`);
      } catch (e) {
        console.error("legacy state load failed:", e);
      }
    }
  }

  private markDirty(id: string) {
    if (!this.opts.dataFile) return;
    this.dirty.add(id);
    if (!this.saveTimer) this.saveTimer = setTimeout(() => this.flushSave(), SAVE_EVERY_MS);
  }

  private flushSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.opts.dataFile || !this.dirty.size) return;
    const dir = this.roomsDir();
    mkdirSync(dir, { recursive: true });
    for (const id of this.dirty) {
      const file = join(dir, `${id}.json`);
      const room = this.rooms.get(id);
      try {
        if (!room) { rmSync(file, { force: true }); continue; }
        writeFileSync(`${file}.tmp`, JSON.stringify(room.snapshot()));
        renameSync(`${file}.tmp`, file); // atomic per room
      } catch (e) {
        console.error("room save failed:", id, e);
      }
    }
    this.dirty.clear();
  }

  // ------------------------------------------------------------ connections
  private clientIp(req: IncomingMessage): string {
    const fwd = this.opts.trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
    return fwd || req.socket.remoteAddress || "?";
  }

  private onConnection(ws: WebSocket, req: IncomingMessage) {
    // per-IP socket cap (a reconnect storm or a script can't exhaust the server)
    const ip = this.clientIp(req);
    const n = (this.connsPerIp.get(ip) ?? 0) + 1;
    if (n > this.opts.maxConnsPerIp) { ws.close(1013, "too many connections"); return; }
    this.connsPerIp.set(ip, n);
    ws.once("close", () => {
      const left = (this.connsPerIp.get(ip) ?? 1) - 1;
      if (left <= 0) this.connsPerIp.delete(ip); else this.connsPerIp.set(ip, left);
    });
    // per-socket message budget (token bucket); sustained abuse closes the socket
    let tokens = this.opts.msgBurst;
    let refilledAt = Date.now();
    let strikes = 0;
    const conn = {
      ws,
      lastSeen: Date.now(),
      player: null as Player | null,
      room: null as Room | null,
      send: (msg: ServerMsg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); },
    };
    (ws as WebSocket & { _conn?: typeof conn })._conn = conn;

    ws.on("message", (raw) => {
      const now = Date.now();
      conn.lastSeen = now;
      tokens = Math.min(this.opts.msgBurst, tokens + ((now - refilledAt) / 1000) * this.opts.msgPerSec);
      refilledAt = now;
      if (tokens < 1) {
        if (++strikes > this.opts.msgBurst) ws.close(1008, "rate limited");
        return;
      }
      tokens -= 1;
      // plain-text heartbeat (on Cloudflare the runtime answers it without waking the room)
      if (String(raw) === "ping") { if (ws.readyState === ws.OPEN) ws.send("pong"); return; }
      let parsed: unknown;
      try { parsed = JSON.parse(String(raw)); } catch { return; }
      const msg: ClientMsg | null = parseClientMsg(parsed);
      if (!msg) { conn.send({ t: "error", code: "bad_message", message: "malformed message" }); return; }
      try { this.handle(conn, msg); } catch (e) {
        console.error("handler error", msg.t, e); // details stay in the server log
        conn.send({ t: "error", code: "internal", message: "服务器内部错误" });
      }
    });
    ws.on("close", () => { if (conn.player && conn.room) conn.room.detach(conn.player, conn); });
    ws.on("error", () => ws.terminate());
  }

  private handle(conn: { ws: WebSocket; player: Player | null; room: Room | null; send: (m: ServerMsg) => void }, msg: ClientMsg) {
    if (msg.t === "ping") {
      if (conn.player && msg.rtt !== undefined) conn.player.rtt = msg.rtt;
      conn.send({ t: "pong", ts: msg.ts, serverTime: Date.now(), v: conn.room?.v ?? 0 });
      return;
    }
    if (msg.t === "hello") return this.hello(conn, msg);
    const { player: p, room } = conn;
    if (!p || !room) { conn.send({ t: "error", code: "no_session", message: "send hello first" }); return; }
    handleRoomMsg(room, p, msg, conn.send);
  }

  private hello(conn: { player: Player | null; room: Room | null; send: (m: ServerMsg) => void }, msg: Extract<ClientMsg, { t: "hello" }>) {
    const name = (msg.name || "玩家").slice(0, 16);
    // 1) resume an existing session -> same seat, same chips
    const sess = msg.token ? this.sessions.get(msg.token) : undefined;
    if (sess) {
      const room = this.rooms.get(sess.roomId);
      const p = room?.players.get(sess.playerId);
      if (room && p) {
        if (conn.player && conn.room) conn.room.detach(conn.player, conn as never);
        conn.player = p; conn.room = room;
        conn.send({ t: "welcome", token: p.token, playerId: p.playerId, roomId: room.id, resumed: true });
        room.attach(p, conn as never);
        greet(room, p, conn.send);
        return;
      }
    }
    // 2) new session: create or join a room
    let room: Room | undefined;
    if (msg.create || !msg.roomId) {
      if (this.rooms.size >= this.opts.maxRooms) this.gc(true);
      if (this.rooms.size >= this.opts.maxRooms) { conn.send({ t: "error", code: "server_full", message: "服务器房间已满，请稍后再试" }); return; }
      let id: string;
      do id = String(randomInt(100000, 1000000)); while (this.rooms.has(id));
      // creation-time settings (validated by parseClientMsg) and table size
      room = new Room(id, { ...(msg.settings ?? {}), ...(msg.seats ? { seats: msg.seats } : {}) }, this.opts.timing);
      room.password = msg.password ?? null;
      room.onChange = () => this.markDirty(id);
      this.rooms.set(id, room);
    } else {
      room = this.rooms.get(msg.roomId);
      if (!room) { conn.send({ t: "error", code: "no_room", message: "房间不存在" }); return; }
      const refused = joinRefusal(room, msg.password);
      if (refused) { conn.send({ t: "error", code: refused, message: { need_password: "这个房间需要密码", bad_password: "房间密码不对" }[refused] }); return; }
    }
    const token = randomUUID();
    const playerId = randomUUID();
    this.sessions.set(token, { roomId: room.id, playerId });
    const p = room.join(playerId, token, name);
    conn.player = p; conn.room = room;
    conn.send({ t: "welcome", token, playerId, roomId: room.id, resumed: false });
    room.attach(p, conn as never);
    conn.send(room.stateFor(p));
  }

  /** drop half-open sockets (phone went to sleep, NAT dropped the flow, ...); forget abandoned rooms */
  private sweep() {
    const now = Date.now();
    for (const ws of this.wss.clients) {
      const c = (ws as WebSocket & { _conn?: { lastSeen: number } })._conn;
      if (c && now - c.lastSeen > this.opts.idleTimeoutMs) ws.terminate();
    }
    if (now - this.lastGc > 60_000) this.gc(false);
  }

  /**
   * Forget rooms nobody is connected to and that saw no activity for roomTtlMs (their sessions too).
   * Under pressure (`force`), the oldest idle rooms go first until there is space again.
   */
  gc(force: boolean) {
    const now = Date.now();
    this.lastGc = now;
    const idle = [...this.rooms.values()]
      .filter((r) => ![...r.players.values()].some((p) => p.clients.size > 0))
      .sort((a, b) => a.lastActive - b.lastActive);
    let removed = 0;
    for (const r of idle) {
      const expired = now - r.lastActive > this.opts.roomTtlMs;
      const needSpace = force && this.rooms.size >= this.opts.maxRooms;
      if (!expired && !needSpace) continue;
      r.dispose();
      for (const p of r.players.values()) this.sessions.delete(p.token);
      this.rooms.delete(r.id);
      this.markDirty(r.id);
      removed++;
    }
    return removed;
  }
}
