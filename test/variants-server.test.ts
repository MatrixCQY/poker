// Server side of the optional rules: run-it-N vote, elimination with places, blind schedule,
// manual buy-ins with limits, room creation with settings.
import { afterAll, expect, it } from "vitest";
import { Room, type Client, type Player } from "../packages/server/src/room.ts";
import { PokerServer } from "../packages/server/src/server.ts";
import { Connection, memoryKV } from "../packages/client/src/net.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, ms = 8000) => { for (let i = 0; i < ms / 5 && !cond(); i++) await sleep(5); return cond(); };
const timing = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 30, botDelayMs: [1, 2] as [number, number], ritVoteMs: 60_000 };
const sink: Client = { send() {} };

function room2(cfg = {}, t = timing) {
  const room = new Room("v", cfg, t);
  const a = room.join("a", "ta", "A"); const b = room.join("b", "tb", "B");
  room.attach(a, sink); room.attach(b, sink);
  return { room, a, b };
}
const actor = (room: Room) => [...room.players.values()].find((p) => p.seat === room.table.toAct)!;
async function allIn(room: Room) {
  await waitFor(() => room.table.street === "preflop");
  for (let i = 0; i < 6 && !room.table.runoutPending && room.table.street !== "showdown"; i++) {
    const p = actor(room); const L = room.viewOf(p).legal!;
    room.submit(p, `s${room.table.turnSeq}`, room.table.turnSeq, L.canRaise ? { kind: "raise", to: L.maxRaiseTo } : { kind: "call" });
  }
}

it("run it twice when every human contender votes 2", async () => {
  const { room, a, b } = room2();
  room.start(a);
  await allIn(room);
  expect(room.table.runoutPending).toBe(true);
  expect(room.viewOf(a).rit?.voters.sort()).toEqual([a.seat, b.seat].sort());
  room.voteRit(a, 2);
  room.voteRit(b, 2);
  expect(await waitFor(() => room.table.street === "showdown")).toBe(true);
  expect(room.table.lastResult!.runs).toHaveLength(2);
  room.dispose();
});

it("runs once when votes disagree", async () => {
  const { room, a, b } = room2();
  room.start(a);
  await allIn(room);
  room.voteRit(a, 3);
  room.voteRit(b, 1);
  expect(await waitFor(() => room.table.street === "showdown")).toBe(true);
  expect(room.table.lastResult!.runs).toBeUndefined();
  room.dispose();
});

it("elimination: busted players are knocked out with places, last one standing is champion", async () => {
  const { room, a } = room2({ format: "elimination", rebuys: 0, startingStack: 200 }, { ...timing, ritVoteMs: 0 });
  room.addBot(a, 2, "loose-aggressive");
  room.start(a);
  // everyone shoves every hand until a champion exists
  for (let i = 0; i < 400 && !room.champion; i++) {
    const t = room.table;
    if (t.street !== "showdown" && t.street !== "idle" && !t.runoutPending && t.toAct >= 0 && !t.seats[t.toAct].isBot) {
      const p = actor(room); const L = room.viewOf(p).legal;
      if (L) room.submit(p, `e${t.turnSeq}`, t.turnSeq, L.canRaise ? { kind: "raise", to: L.maxRaiseTo } : L.callAmount ? { kind: "call" } : { kind: "check" });
    }
    await sleep(10);
  }
  expect(room.champion).not.toBeNull();
  const places = room.roomInfo().ledger.map((r) => r.place).filter(Boolean).sort();
  expect(places).toEqual([1, 2, 3]);
  expect(room.running).toBe(false);
  room.dispose();
});

it("blinds go up by players remaining and never come back down", async () => {
  const { room, a } = room2({ blindMode: "players", blindLevels: [{ at: 10, sb: 5, bb: 10 }, { at: 2, sb: 50, bb: 100 }], startingStack: 5000 }, { ...timing, ritVoteMs: 0 });
  room.start(a);
  expect(await waitFor(() => room.table.handNo >= 1)).toBe(true);
  expect(room.table.config.bb).toBe(100); // 2 players -> top level immediately
  room.dispose();
});

it("manual buy-in respects the max buy-in and is refused mid-hand", async () => {
  const { room, a } = room2({ maxBuyIn: 1500 });
  expect(room.buyIn(a as Player, 400)).toBeNull(); // 1000 + 400 <= 1500
  expect(room.buyIn(a as Player, 200)).toBe("over_max");
  expect(room.buyIn(a as Player, 5)).toBe("too_small");
  room.start(a);
  await waitFor(() => room.table.street === "preflop");
  expect(room.buyIn(a as Player, 50)).toBe("in_hand");
  room.dispose();
});

let server: PokerServer | null = null;
afterAll(async () => { await server?.close(); });

it("rooms can be created with settings; invalid settings are rejected", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1", timing });
  const port = await server.listen();
  const url = `ws://127.0.0.1:${port}/ws`;
  const c = new Connection({ url, name: "host", kv: memoryKV(), create: true, createSettings: { settings: { sb: 25, bb: 50, startingStack: 5000, actionTimeoutMs: 30000, anteBb: 1 }, seats: 9 } });
  expect(await waitFor(() => !!c.room)).toBe(true);
  const room = server.rooms.get(c.room!.roomId)!;
  expect(room.table.config.bb).toBe(50);
  expect(room.table.config.anteBb).toBe(1);
  expect(room.table.seats).toHaveLength(9);
  let err = "";
  const bad = new Connection({ url, name: "x", kv: memoryKV(), create: true, createSettings: { settings: { sb: 100, bb: 50, startingStack: 10, actionTimeoutMs: 1 } }, onError: (code) => { err = code; } });
  expect(await waitFor(() => err !== "")).toBe(true);
  expect(err).toBe("bad_message");
  c.close(); bad.close();
});

it("squid mode runs alongside the game and keeps chips conserved", async () => {
  const room = new Room("sq", { squid: true, startingStack: 2000 }, { ...timing, ritVoteMs: 0 });
  const a = room.join("a", "ta", "A");
  room.attach(a, sink);
  room.addBot(a, 1, "loose-aggressive");
  room.addBot(a, 2, "balanced");
  room.start(a);
  const total = () => room.table.seats.reduce((s, x) => s + x.stack + x.contributed, 0);
  let awarded = false;
  for (let i = 0; i < 300 && room.table.handNo < 12; i++) {
    const t = room.table;
    if (room.roomInfo().squid && Object.values(room.roomInfo().squid!.counts).some((n) => n > 0)) awarded = true;
    if (t.street !== "showdown" && t.street !== "idle" && !t.runoutPending && t.toAct >= 0 && !t.seats[t.toAct].isBot) {
      const L = room.viewOf(a).legal;
      if (L) room.submit(a, `q${t.turnSeq}`, t.turnSeq, L.canCheck ? { kind: "check" } : { kind: "call" });
    }
    await sleep(10);
  }
  expect(room.table.handNo).toBeGreaterThanOrEqual(12);
  expect(awarded).toBe(true);
  // rebuys add chips, so compare with the ledger: everything bought in is still on the table
  const bought = room.roomInfo().ledger.reduce((s, r) => s + r.buyIn - r.cashOut, 0);
  expect(total()).toBe(bought);
  room.dispose();
});
