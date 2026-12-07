// Worker entry: routes each WebSocket to its room's Durable Object, fans the home-page APIs out to the
// rooms the device knows, and leaves everything else to static assets (the built web client + APK).
import { PokerRoom } from "./room-do.ts";
import { CreateLimiter } from "./limiter-do.ts";

export { CreateLimiter, PokerRoom };

export interface Env {
  ROOMS: DurableObjectNamespace<PokerRoom>;
  LIMITER: DurableObjectNamespace<CreateLimiter>;
}

const ROOM_ID = /^\d{6}$/;
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const stub = (env: Env, roomId: string) => env.ROOMS.get(env.ROOMS.idFromName(roomId), { locationHint: "apac" });

// Room creation budget per client IP, counted in one Durable Object per IP (see limiter-do.ts)
async function mayCreate(env: Env, ip: string): Promise<boolean> {
  return env.LIMITER.get(env.LIMITER.idFromName(ip)).take();
}

/** forward the upgrade to a room object, telling it which room it is (and whether it is being created) */
function toRoom(env: Env, req: Request, roomId: string, create: boolean): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.set("x-room-id", roomId);
  if (create) headers.set("x-create", "1");
  return stub(env, roomId).fetch(new Request(req.url, { method: req.method, headers }));
}

/** body {rooms: [{token, roomId}], since?} -> ask each room (at most 50) about that token */
async function fanOut(env: Env, req: Request, path: "/summary" | "/hands"): Promise<Response> {
  let body: { rooms?: unknown; since?: unknown };
  try { body = (await req.json()) as typeof body; } catch { return json({ error: "bad_request" }, 400); }
  const list = Array.isArray(body.rooms) ? body.rooms : [];
  if (list.length > 50) return json({ error: "bad_request" }, 400);
  const since = typeof body.since === "number" ? body.since : 0;
  const asks = list.flatMap((x) => {
    const r = x as { token?: unknown; roomId?: unknown };
    return typeof r.token === "string" && r.token.length <= 64 && typeof r.roomId === "string" && ROOM_ID.test(r.roomId)
      ? [{ token: r.token, roomId: r.roomId }] : [];
  });
  const rooms: unknown[] = [];
  const gone: string[] = [];
  await Promise.allSettled(asks.map(async ({ token, roomId }) => {
    try {
      const res = await stub(env, roomId).fetch(`https://room${path}`, {
        method: "POST",
        body: JSON.stringify({ token, since }),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { room: unknown };
      if (data.room) rooms.push(data.room);
      else gone.push(token);
    } catch {
      // ignore transient RPC timeout / disconnect so one bad DO never 500s the whole batch
    }
  }));
  return json({ rooms, gone });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return json({ ok: true, host: "cloudflare" });

    if (url.pathname === "/ws") {
      if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
      // browsers send Origin: only this site's own pages may open a game socket (non-browser clients send none)
      const origin = req.headers.get("Origin");
      if (origin && new URL(origin).host !== url.host) return new Response("origin not allowed", { status: 403 });
      const room = url.searchParams.get("room");
      if (room) return ROOM_ID.test(room) ? toRoom(env, req, room, false) : new Response("bad room", { status: 400 });
      if (url.searchParams.get("create") === "1") {
        if (!(await mayCreate(env, req.headers.get("CF-Connecting-IP") ?? "?"))) return new Response("too many new rooms, try again later", { status: 429 });
        // pick a free 6-digit number: a room object answers 409 when it already holds a room
        for (let i = 0; i < 8; i++) {
          const id = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
          const res = await toRoom(env, req, id, true);
          if (res.status !== 409) return res;
        }
        return new Response("no free room id", { status: 503 });
      }
      return new Response("room or create required", { status: 400 });
    }

    if (req.method === "POST" && url.pathname === "/api/summary") return fanOut(env, req, "/summary");
    if (req.method === "POST" && url.pathname === "/api/hands") return fanOut(env, req, "/hands");
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
