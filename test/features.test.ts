// Server features added after the desktop-build comparison: pre-actions, stand up / cash-out (with undo),
// queued settings (with withdraw), voluntary show, chat, and the home-page summary API.
import { afterAll, expect, it } from "vitest";
import type { ServerMsg } from "@poker/core";
import { Room, type Client } from "../packages/server/src/room.ts";
import { PokerServer } from "../packages/server/src/server.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slow = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 50, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };

function twoHumans() {
  const room = new Room("t", {}, slow);
  const a = room.join("a", "ta", "A"); const b = room.join("b", "tb", "B");
  room.attach(a, sink); room.attach(b, sink);
  room.start(a);
  return { room, a, b };
}
const waitFor = async (cond: () => boolean, ms = 2000) => { for (let i = 0; i < ms / 5 && !cond(); i++) await sleep(5); return cond(); };

it("pre-action check/fold folds when facing a bet, and fires on its own", async () => {
  const { room, a, b } = twoHumans();
  await waitFor(() => room.table.street === "preflop");
  const t = room.table;
  const actor = t.toAct === a.seat ? a : b; const other = actor === a ? b : a;
  room.setPreAction(other, "checkFold");
  expect(room.viewOf(other).preAction).toBe("checkFold");
  room.submit(actor, "r1", t.turnSeq, { kind: "raise", to: 40 }); // other now faces a raise
  expect(await waitFor(() => t.seats[other.seat].folded)).toBe(true);
  room.dispose();
});

it("pre-action 'check only' is cancelled (not converted to a fold) when facing a bet", async () => {
  const { room, a, b } = twoHumans();
  await waitFor(() => room.table.street === "preflop");
  const t = room.table;
  const actor = t.toAct === a.seat ? a : b; const other = actor === a ? b : a;
  room.setPreAction(other, "check");
  room.submit(actor, "r1", t.turnSeq, { kind: "raise", to: 40 });
  await sleep(500);
  expect(t.seats[other.seat].folded).toBe(false);
  expect(t.toAct).toBe(other.seat); // the decision is back with the player
  room.dispose();
});

it("stand up mid-hand is deferred, can be withdrawn, and cashes out into the ledger", async () => {
  const { room, a } = twoHumans();
  await waitFor(() => room.table.street === "preflop");
  room.stand(a);
  expect(room.viewOf(a).standPending).toBe(true);
  room.cancelStand(a);
  expect(room.viewOf(a).standPending).toBe(false);
  room.stand(a);
  // finish the hand quickly: whoever acts folds until it ends
  for (let i = 0; i < 20 && room.table.street !== "showdown"; i++) {
    const t = room.table; const pl = [...room.players.values()].find((p) => p.seat === t.toAct)!;
    room.submit(pl, `f${i}`, t.turnSeq, room.viewOf(pl).legal!.canCheck ? { kind: "check" } : { kind: "fold" });
  }
  expect(await waitFor(() => a.seat === -1)).toBe(true);
  const row = room.roomInfo().ledger.find((r) => r.playerId === "a")!;
  expect(row.cashOut).toBeGreaterThan(0);
  expect(room.roomInfo().ledger.reduce((s, r) => s + r.net, 0)).toBe(0); // still zero-sum after cash-out
  room.dispose();
});

it("settings queue for the next hand and can be withdrawn", async () => {
  const { room, a, b } = twoHumans();
  await waitFor(() => room.table.street === "preflop");
  expect(room.configure(b, { sb: 10, bb: 20, startingStack: 2000, actionTimeoutMs: 30000 })).toBe("not_host");
  room.configure(a, { sb: 10, bb: 20, startingStack: 2000, actionTimeoutMs: 30000 });
  expect(room.table.config.bb).toBe(10); // not mid-hand
  expect(room.roomInfo().pendingConfig?.bb).toBe(20);
  room.configure(a, null); // withdraw
  expect(room.roomInfo().pendingConfig).toBeNull();
  room.configure(a, { sb: 25, bb: 50, startingStack: 5000, actionTimeoutMs: 15000 });
  const hand = room.table.handNo;
  for (let i = 0; i < 20 && room.table.handNo === hand; i++) {
    const t = room.table; if (t.street === "showdown") { await sleep(20); continue; }
    const pl = [...room.players.values()].find((p) => p.seat === t.toAct)!;
    room.submit(pl, `g${i}`, t.turnSeq, room.viewOf(pl).legal!.canCheck ? { kind: "check" } : { kind: "fold" });
  }
  expect(await waitFor(() => room.table.handNo > hand)).toBe(true);
  expect(room.table.config.bb).toBe(50);
  expect(room.timing.actionTimeoutMs).toBe(15000);
  room.dispose();
});

it("a player can show cards after winning uncontested", async () => {
  const { room, a, b } = twoHumans();
  await waitFor(() => room.table.street === "preflop");
  const t = room.table;
  const actor = [a, b].find((p) => p.seat === t.toAct)!; const other = actor === a ? b : a;
  room.submit(actor, "x", t.turnSeq, { kind: "fold" });
  expect(t.street).toBe("showdown");
  expect(room.viewOf(actor).seats[other.seat].hole).toBeNull();
  expect(room.show(other)).toBeNull();
  expect(room.viewOf(actor).seats[other.seat].hole?.length).toBe(2);
  room.dispose();
});

it("chat strips control characters, caps length and rate-limits bursts", () => {
  const room = new Room("c", {}, slow);
  const a = room.join("a", "ta", "A");
  const got: ServerMsg[] = [];
  room.attach(a, { send: (m) => got.push(m) });
  room.chat(a, "hi\u0000\u0007 there" + "x".repeat(500));
  for (let i = 0; i < 40; i++) room.chat(a, `spam ${i}`);
  const chats = got.filter((m) => m.t === "chat") as Extract<ServerMsg, { t: "chat" }>[];
  expect(chats[0].text.startsWith("hi there")).toBe(true);
  expect(chats[0].text.length).toBeLessThanOrEqual(200);
  expect(chats.length).toBeLessThan(20); // token bucket
  room.dispose();
});

let server: PokerServer | null = null;
afterAll(async () => { await server?.close(); });

it("home-page summary only reveals rooms the token belongs to", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1", timing: slow });
  const port = await server.listen();
  const room = new Room("123456", {}, slow);
  server.rooms.set(room.id, room);
  const p = room.join("pid", "tok-1", "Me");
  server.sessions.set("tok-1", { roomId: room.id, playerId: p.playerId });
  const post = (body: unknown) => fetch(`http://127.0.0.1:${port}/api/summary`, { method: "POST", body: JSON.stringify(body) });
  const ok = await (await post({ tokens: ["tok-1", "nope"] })).json() as { rooms: { roomId: string; me: string; ledger: unknown[] }[] };
  expect(ok.rooms).toHaveLength(1);
  expect(ok.rooms[0].roomId).toBe("123456");
  expect(ok.rooms[0].me).toBe("pid");
  expect((await post({ tokens: "x" })).status).toBe(400);
  expect((await post({ tokens: Array(51).fill("a") })).status).toBe(400);
  room.dispose();
});
