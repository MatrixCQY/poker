// Regression tests for network resilience, incremental hand history, and API cleanup.
import { afterEach, expect, it, vi } from "vitest";
import { DEAD_LINK_MS, parseClientMsg, type ServerMsg } from "../packages/core/src/index.ts";
import { handleRoomMsg } from "../packages/server/src/dispatch.ts";
import { Room, type Client } from "../packages/server/src/room.ts";
import { PokerServer } from "../packages/server/src/server.ts";
import { Connection, memoryKV } from "../packages/client/src/net.ts";

let server: PokerServer | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await server?.close();
  server = null;
});

class MockSocket {
  static instances: MockSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    MockSocket.instances.push(this);
    setTimeout(() => {
      if (this.readyState === 0) {
        this.readyState = 1;
        this.onopen?.();
      }
    }, 1);
  }
  send(data: string) { this.sent.push(data); }
  close() {
    if (this.readyState !== 3) {
      this.readyState = 3;
      this.closed = true;
      setTimeout(() => this.onclose?.(), 0);
    }
  }
  pushRaw(data: string) { this.onmessage?.({ data }); }
  push(msg: ServerMsg) { this.pushRaw(JSON.stringify(msg)); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fastTiming = { actionTimeoutMs: 60, disconnectedTimeoutMs: 30, nextHandDelayMs: 10, botDelayMs: [1, 2] as [number, number] };

it("validates incremental history messages and rejects invalid since/limit", () => {
  expect(parseClientMsg({ t: "history" })).toEqual({ t: "history", limit: undefined });
  expect(parseClientMsg({ t: "history", limit: 50, since: 12 })).toEqual({ t: "history", limit: 50, since: 12 });
  expect(parseClientMsg({ t: "history", since: 0 })).toEqual({ t: "history", limit: undefined, since: 0 });

  expect(parseClientMsg({ t: "history", limit: 0 })).toBeNull();
  expect(parseClientMsg({ t: "history", limit: 201 })).toBeNull();
  expect(parseClientMsg({ t: "history", since: -1 })).toBeNull();
  expect(parseClientMsg({ t: "history", since: 1.5 })).toBeNull();
  expect(parseClientMsg({ t: "history", since: "5" })).toBeNull();
});

it("tracks dirtyHands, serves incremental Room.history with privacy, and echoes since in dispatch", async () => {
  const room = new Room("123456", { readyTimeoutMs: 0 }, fastTiming);
  const a = room.join("p-a", "tok-a", "Alice");
  const clientA: Client = {
    send(msg) {
      if (msg.t === "state" && msg.view.toAct === msg.view.mySeat && msg.view.legal) {
        room.submit(a, `r-${msg.view.turnSeq}`, msg.view.turnSeq, msg.view.legal.canCheck ? { kind: "check" } : { kind: "fold" });
      }
    },
  };
  room.attach(a, clientA);
  expect(room.addBot(a, 1, "novice")).toBeNull();
  room.start(a);

  for (let i = 0; i < 400 && room.recorder.records.length < 3; i++) await sleep(5);
  room.running = false;
  expect(room.recorder.records.length).toBeGreaterThanOrEqual(3);
  expect(room.recorder.dirtyHands.has(1)).toBe(true);
  expect(room.recorder.dirtyHands.has(2)).toBe(true);
  expect(room.recorder.dirtyHands.has(3)).toBe(true);

  room.recorder.dirtyHands.clear();
  room.recorder.markShown(2, 1, [0]);
  expect(room.recorder.dirtyHands.has(2)).toBe(true);

  const delta = room.history(a, 50, 1);
  expect(delta.length).toBeGreaterThanOrEqual(2);
  expect(delta.every((h) => h.handNo > 1)).toBe(true);
  expect(delta[0].handNo).toBeGreaterThan(delta[delta.length - 1].handNo);
  for (const h of delta) {
    const mine = h.players.find((p) => p.playerId === a.playerId);
    const bot = h.players.find((p) => p.playerId !== a.playerId);
    if (mine) expect(mine.hole).toHaveLength(2);
    if (bot && !bot.revealed && !bot.shown?.length) expect(bot.hole).toEqual([]);
  }
  const hand2 = delta.find((h) => h.handNo === 2)!;
  const hand2Bot = hand2.players.find((p) => p.playerId !== a.playerId)!;
  if (!hand2Bot.revealed) expect(hand2Bot.hole[1]).toBe(-1);

  const replies: ServerMsg[] = [];
  handleRoomMsg(room, a, { t: "history", limit: 10, since: 1 }, (m) => replies.push(m));
  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({ t: "history", since: 1 });
  if (replies[0].t === "history") {
    expect(replies[0].hands.map((h) => h.handNo)).toEqual(delta.map((h) => h.handNo));
  }
  room.dispose();
});

it("uses 15s dead-link timeout, lightweight probe with 4s tolerance, backoff on timeout, and clean close", () => {
  expect(DEAD_LINK_MS).toBe(15_000);
  vi.useFakeTimers();
  MockSocket.instances = [];

  const c = new Connection({
    url: "ws://example.invalid/ws",
    name: "Tester",
    kv: memoryKV(),
    socketFactory: () => new MockSocket() as unknown as WebSocket,
  });
  const probe = (c as unknown as { probe(): void }).probe.bind(c);

  vi.advanceTimersByTime(5);
  const s1 = MockSocket.instances[0];
  expect(s1.readyState).toBe(1);
  s1.push({ t: "welcome", token: "tok", playerId: "p1", roomId: "123456", resumed: false });
  expect(c.status).toBe("online");

  // 1) probe() sends plain "ping" and tolerates a 2s reply
  s1.sent.length = 0;
  probe();
  expect(s1.sent).toEqual(["ping"]);
  vi.advanceTimersByTime(2000);
  s1.pushRaw("pong");
  vi.advanceTimersByTime(2500);
  expect(MockSocket.instances).toHaveLength(1);
  expect(s1.closed).toBe(false);

  // 2) probe() without a reply for > 4s kicks and opens a fresh socket
  probe();
  vi.advanceTimersByTime(4100);
  expect(s1.closed).toBe(true);
  expect(MockSocket.instances).toHaveLength(2);

  // 3) tick() dead-link timeout triggers retry() backoff instead of instant open()
  vi.advanceTimersByTime(5);
  const s2 = MockSocket.instances[1];
  s2.push({ t: "welcome", token: "tok", playerId: "p1", roomId: "123456", resumed: true });
  for (let i = 0; i < 400 && c.status === "online"; i++) vi.advanceTimersByTime(50);
  expect(c.status).toBe("reconnecting");
  expect(s2.closed).toBe(true);
  expect(MockSocket.instances).toHaveLength(2); // backoff timer hasn't fired yet
  vi.advanceTimersByTime(500);
  expect(MockSocket.instances).toHaveLength(3);

  // 4) close() prevents subsequent probe() calls from opening a new socket
  c.close();
  probe();
  vi.advanceTimersByTime(5000);
  expect(MockSocket.instances).toHaveLength(3);
});

it("/api/summary and /api/hands report gone tokens alongside active rooms", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1" });
  const port = await server.listen();
  const room = new Room("444444");
  const p = room.join("p1", "tok-live", "LivePlayer");
  server.rooms.set(room.id, room);
  server.sessions.set("tok-live", { roomId: room.id, playerId: p.playerId });

  const sumRes = await fetch(`http://127.0.0.1:${port}/api/summary`, {
    method: "POST",
    body: JSON.stringify({ tokens: ["tok-live", "tok-expired"] }),
  });
  expect(sumRes.status).toBe(200);
  const sum = await sumRes.json() as { rooms: { roomId: string; token: string }[]; gone: string[] };
  expect(sum.rooms).toHaveLength(1);
  expect(sum.rooms[0]).toMatchObject({ roomId: "444444", token: "tok-live" });
  expect(sum.gone).toEqual(["tok-expired"]);

  const handsRes = await fetch(`http://127.0.0.1:${port}/api/hands`, {
    method: "POST",
    body: JSON.stringify({ tokens: ["tok-live", "tok-expired"], since: 0 }),
  });
  expect(handsRes.status).toBe(200);
  const hands = await handsRes.json() as { rooms: { roomId: string; token: string }[]; gone: string[] };
  expect(hands.rooms).toHaveLength(1);
  expect(hands.rooms[0]).toMatchObject({ roomId: "444444", token: "tok-live" });
  expect(hands.gone).toEqual(["tok-expired"]);
  room.dispose();
});
