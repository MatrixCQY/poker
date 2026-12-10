// Resilient connection: works in browsers and in Node (global WebSocket), so the chaos test drives
// exactly this code.
import { type Action, type ClientMsg, type HandRecord, type TableSettings, type RoomInfo, type ServerMsg, type TableView, DEAD_LINK_MS, HEARTBEAT_MS } from "@poker/core";

export interface KV { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void }

export const browserKV: KV = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

export const memoryKV = (): KV => {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), del: (k) => void m.delete(k) };
};

export type Status = "connecting" | "online" | "reconnecting" | "closed";

export interface ConnOptions {
  url: string;
  name: string;
  roomId?: string;
  create?: boolean;
  /** room creation: rules and table size sent with the first hello */
  createSettings?: { settings?: TableSettings; seats?: number };
  /** room password: set it when creating, or give it when joining a locked room */
  password?: string;
  kv: KV;
  onState?: (s: { v: number; view: TableView; room: RoomInfo; events: Extract<ServerMsg, { t: "state" }>["events"]; serverTime: number }) => void;
  onChat?: (line: Extract<ServerMsg, { t: "chat" }>) => void;
  onStatus?: (s: Status, info: { rtt: number; attempt: number }) => void;
  onError?: (code: string, message: string) => void;
  onAck?: (reqId: string, ok: boolean, error?: string) => void;
  onHistory?: (hands: HandRecord[], since?: number) => void;
  /** test hook: wraps the socket so tests can drop / delay / duplicate traffic */
  socketFactory?: (url: string) => WebSocket;
}

const TOKEN_KEY = "poker.token";
/** a handshake through a tunnel / slow mobile network can take seconds: never abort it before this */
const CONNECT_TIMEOUT_MS = 12_000;
const PROBE_TIMEOUT_MS = 4_000;
const ROOM_KEY = "poker.room";

export class Connection {
  status: Status = "connecting";
  v = 0;
  view: TableView | null = null;
  room: RoomInfo | null = null;
  rtt = 0;
  /** serverTime - localTime, for countdowns */
  clockOffset = 0;
  playerId: string | null = null;
  /** ephemeral effects (emotes / thrown props); components subscribe directly, no React state churn */
  fxListeners = new Set<(m: Extract<ServerMsg, { t: "fx" }>) => void>();
  /** chat lines, for the bubbles on the felt */
  chatListeners = new Set<(m: Extract<ServerMsg, { t: "chat" }>) => void>();
  private ws: WebSocket | null = null;
  private pending = new Map<string, Extract<ClientMsg, { t: "act" }>>();
  private pendingAt = new Map<string, number>();

  /** ms since the oldest still-unacknowledged action was sent (0 if none) */
  pendingAgeMs(): number {
    let oldest = Infinity;
    for (const t of this.pendingAt.values()) oldest = Math.min(oldest, t);
    return oldest === Infinity ? 0 : Date.now() - oldest;
  }
  private attempt = 0;
  private lastRx = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private onOnline?: () => void;
  private onVisible?: () => void;
  private connectingSince = 0;
  private closed = false;
  private o: ConnOptions;
  private seq = 0;

  constructor(o: ConnOptions) {
    this.o = o;
    if (typeof window !== "undefined") {
      this.onOnline = () => this.kick(true);
      this.onVisible = () => { if (document.visibilityState === "visible") this.probe(); };
      window.addEventListener("online", this.onOnline);
      document.addEventListener("visibilitychange", this.onVisible);
    }
    this.open();
  }

  get token() { return this.o.kv.get(TOKEN_KEY); }

  /** leave current room for good (new session next time) */
  forget() { this.o.kv.del(TOKEN_KEY); this.o.kv.del(ROOM_KEY); }

  close() {
    this.closed = true;
    this.setStatus("closed");
    this.clearTimers();
    if (typeof window !== "undefined") {
      if (this.onOnline) window.removeEventListener("online", this.onOnline);
      if (this.onVisible) document.removeEventListener("visibilitychange", this.onVisible);
    }
    this.ws?.close();
  }

  send(msg: ClientMsg) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  act(action: Action): string {
    const reqId = `${this.playerId ?? "x"}-${Date.now().toString(36)}-${(this.seq++).toString(36)}`;
    const msg: Extract<ClientMsg, { t: "act" }> = { t: "act", reqId, turnSeq: this.view?.turnSeq ?? -1, action };
    this.pending.set(reqId, msg);
    this.pendingAt.set(reqId, Date.now());
    this.send(msg);
    return reqId;
  }

  // ------------------------------------------------------------ link management
  private open() {
    if (this.closed) return;
    this.clearTimers();
    // the room travels in the URL so a host can route the socket before any message (Cloudflare: one
    // Durable Object per room); the Node server ignores the query
    const token = this.token;
    const room = this.o.kv.get(ROOM_KEY) ?? this.o.roomId;
    const q = room ? `?room=${encodeURIComponent(room)}` : !token && this.o.create ? "?create=1" : "";
    const ws = this.o.socketFactory ? this.o.socketFactory(this.o.url + q) : new WebSocket(this.o.url + q);
    this.ws = ws;
    this.connectingSince = Date.now();
    // a handshake that neither opens nor fails (black-holed SYN, dead proxy) must not hang forever
    this.connectTimer = setTimeout(() => {
      if (ws === this.ws && ws.readyState === 0) { this.ws = null; try { ws.close(); } catch { /* ignore */ } this.retry(); }
    }, CONNECT_TIMEOUT_MS);
    this.setStatus(this.attempt === 0 && !this.view ? "connecting" : "reconnecting");
    ws.onopen = () => {
      if (ws !== this.ws) return;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.connectTimer = null;
      this.lastRx = Date.now();
      const token = this.token ?? undefined;
      const roomId = this.o.kv.get(ROOM_KEY) ?? this.o.roomId;
      const creating = !token && this.o.create;
      this.send({ t: "hello", token, name: this.o.name, roomId, create: creating, ...(creating ? this.o.createSettings : {}), ...(this.o.password ? { password: this.o.password } : {}) });
      this.heartbeat = setInterval(() => this.tick(), HEARTBEAT_MS);
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      if (e.data === "pong") { this.lastRx = Date.now(); return; } // text heartbeat reply
      this.onMessage(JSON.parse(String(e.data)) as ServerMsg);
    };
    ws.onclose = () => { if (ws === this.ws) this.retry(); };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  private onMessage(m: ServerMsg) {
    this.lastRx = Date.now();
    switch (m.t) {
      case "welcome":
        this.o.kv.set(TOKEN_KEY, m.token);
        this.o.kv.set(ROOM_KEY, m.roomId);
        this.playerId = m.playerId;
        this.attempt = 0;
        // a restarted room comes back from its last save, possibly a few versions behind what we saw:
        // after a fresh welcome the server's next snapshot is the truth, whatever its version
        this.v = 0;
        this.setStatus("online");
        // retransmit undecided actions with the SAME reqId: the server dedupes them
        for (const p of this.pending.values()) this.send(p);
        break;
      case "state":
        if (m.v <= this.v && this.view) return; // old / duplicate snapshot
        this.v = m.v; this.view = m.view; this.room = m.room;
        // a pending action decided on an older turn can never apply: drop it
        for (const [id, p] of this.pending) if (p.turnSeq !== m.view.turnSeq) { this.pending.delete(id); this.pendingAt.delete(id); }
        this.o.onState?.({ v: m.v, view: m.view, room: m.room, events: m.events, serverTime: m.serverTime });
        break;
      case "ack":
        this.pending.delete(m.reqId);
        this.pendingAt.delete(m.reqId);
        this.o.onAck?.(m.reqId, m.ok, m.error);
        break;
      case "history":
        this.o.onHistory?.(m.hands, m.since);
        break;
      case "chat":
        this.o.onChat?.(m);
        for (const f of this.chatListeners) f(m);
        break;
      case "fx":
        for (const f of this.fxListeners) f(m);
        break;
      case "pong":
        this.rtt = Date.now() - m.ts;
        this.clockOffset = m.serverTime - (m.ts + this.rtt / 2); // NTP-style, good to ~rtt/2
        if (m.v > this.v) this.send({ t: "hello", token: this.token ?? undefined, name: this.o.name }); // missed a snapshot -> resync
        this.o.onStatus?.(this.status, { rtt: this.rtt, attempt: this.attempt });
        break;
      case "error":
        if (m.code === "no_room") this.forget();
        this.o.onError?.(m.code, m.message);
        break;
    }
  }

  private ticks = 0;
  private tick() {
    if (Date.now() - this.lastRx > DEAD_LINK_MS) { this.kick(false); return; }
    // liveness: a plain "ping" every tick (answered by the runtime on Cloudflare, so an idle room can sleep);
    // clock offset, latency and missed-snapshot checks: a full ping every 7th tick (~14 s) and right after connecting
    if (this.ticks++ % 7 === 0) this.send({ t: "ping", ts: Date.now(), v: this.v, rtt: Math.round(this.rtt) });
    else if (this.ws?.readyState === 1) this.ws.send("ping");
  }

  /** still inside a normal handshake: leave it alone (aborting it would loop forever on slow links) */
  private handshaking() {
    return this.ws?.readyState === 0 && Date.now() - this.connectingSince < CONNECT_TIMEOUT_MS;
  }

  /** app came back to foreground: verify the link quickly instead of waiting for the watchdog */
  private probe() {
    if (this.closed || this.handshaking()) return;
    if (this.ws?.readyState !== 1) { this.kick(true); return; }
    this.ws.send("ping");
    if (this.probeTimer) clearTimeout(this.probeTimer);
    const before = this.lastRx;
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (!this.closed && this.lastRx === before) this.kick(true);
    }, PROBE_TIMEOUT_MS);
  }

  /** drop the current socket and reconnect (immediately or with exponential backoff) */
  private kick(immediate = true) {
    if (this.closed || this.handshaking()) return;
    const old = this.ws;
    this.ws = null;
    try { old?.close(); } catch { /* ignore */ }
    if (immediate) {
      this.attempt = 0;
      this.open();
    } else {
      this.retry();
    }
  }

  private retry() {
    if (this.closed) return;
    this.clearTimers();
    this.setStatus("reconnecting");
    // exponential backoff with full jitter, capped low: poker needs seconds, not minutes
    const base = Math.min(4000, 200 * 2 ** this.attempt++);
    this.retryTimer = setTimeout(() => this.open(), base * (0.5 + Math.random() * 0.5));
  }

  private clearTimers() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.probeTimer) clearTimeout(this.probeTimer);
    this.heartbeat = this.retryTimer = this.connectTimer = this.probeTimer = null;
  }

  private setStatus(s: Status) {
    this.status = s;
    this.o.onStatus?.(s, { rtt: this.rtt, attempt: this.attempt });
  }
}
