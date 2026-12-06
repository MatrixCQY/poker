// Production hardening: origin allowlist, per-IP socket cap, per-socket rate limit, health check, room GC.
import { afterEach, expect, it } from "vitest";
import { WebSocket as WS } from "ws";
import { PokerServer } from "../packages/server/src/server.ts";
import { Room } from "../packages/server/src/room.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let server: PokerServer | null = null;
afterEach(async () => { await server?.close(); server = null; });

const open = (port: number, origin?: string) => new Promise<{ ws: WS; ok: boolean; code?: number }>((resolve) => {
  const ws = new WS(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {});
  ws.on("open", () => resolve({ ws, ok: true }));
  ws.on("error", () => resolve({ ws, ok: false }));
  ws.on("unexpected-response", () => resolve({ ws, ok: false }));
});

it("rejects WebSockets from origins that are not allowed", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1", allowedOrigins: ["https://poker.example.com"] });
  const port = await server.listen();
  expect((await open(port, "https://evil.example")).ok).toBe(false);
  const good = await open(port, "https://poker.example.com");
  expect(good.ok).toBe(true);
  good.ws.close();
});

it("caps sockets per IP", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1", maxConnsPerIp: 3 });
  const port = await server.listen();
  const socks = await Promise.all([1, 2, 3, 4].map(() => open(port)));
  await sleep(100);
  const closed = socks.filter((s) => s.ws.readyState === WS.CLOSED || s.ws.readyState === WS.CLOSING);
  expect(closed.length).toBe(1);
  for (const s of socks) s.ws.close();
});

it("closes a socket that floods messages", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1", msgBurst: 10, msgPerSec: 5 });
  const port = await server.listen();
  const { ws } = await open(port);
  let closedCode = 0;
  ws.on("close", (c) => { closedCode = c; });
  for (let i = 0; i < 200; i++) ws.send(JSON.stringify({ t: "ping", ts: Date.now(), v: 0 }));
  await sleep(300);
  expect(closedCode).toBe(1008);
});

it("serves a health check", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1" });
  const port = await server.listen();
  const r = await fetch(`http://127.0.0.1:${port}/healthz`);
  expect(r.status).toBe(200);
  expect((await r.json() as { ok: boolean }).ok).toBe(true);
  expect((await fetch(`http://127.0.0.1:${port}/%E0%A4%A`)).status).toBeLessThan(500); // malformed URI never crashes
});

it("forgets abandoned rooms (and their sessions) after the TTL", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1", roomTtlMs: 1000 });
  await server.listen();
  const old = new Room("111111"); const fresh = new Room("222222");
  server.rooms.set(old.id, old); server.rooms.set(fresh.id, fresh);
  const p = old.join("pid", "tok", "x");
  server.sessions.set("tok", { roomId: old.id, playerId: p.playerId });
  old.lastActive = Date.now() - 5000;
  expect(server.gc(false)).toBe(1);
  expect(server.rooms.has("111111")).toBe(false);
  expect(server.sessions.has("tok")).toBe(false);
  expect(server.rooms.has("222222")).toBe(true);
  fresh.dispose();
});

it("lets non-browser clients without an Origin header connect", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1", allowedOrigins: ["https://poker.example.com"] });
  const port = await server.listen();
  const r = await open(port);
  expect(r.ok).toBe(true);
  r.ws.close();
});
