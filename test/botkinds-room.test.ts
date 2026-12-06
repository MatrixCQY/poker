// Difficulty x style bots inside a real room: seating, names, play, per-kind stats and persistence.
import { expect, it } from "vitest";
import { Room, type Client } from "../packages/server/src/room.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fast = { actionTimeoutMs: 60, disconnectedTimeoutMs: 30, nextHandDelayMs: 10, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };

it("seats every level by id, plays hands, and keeps per-kind stats across a restart", async () => {
  const room = new Room("bk", { readyTimeoutMs: 0 }, fast);
  const me = room.join("h", "t", "human");
  room.attach(me, sink);
  expect(room.addBot(me, 1, "novice")).toBeNull();
  expect(room.addBot(me, 2, "pro:tight-aggressive")).toBeNull();
  expect(room.addBot(me, 3, "observe:loose-aggressive")).toBeNull();
  expect(room.addBot(me, 4, "tight-passive")).toBeNull(); // pre-levels id still accepted
  expect(room.addBot(me, 5, "pro:adaptive")).toBe("bad_profile");
  const names = room.table.seats.slice(1, 5).map((s) => s.name);
  expect(names).toEqual(["新手", "稳健", "激进", "保守"]);
  expect(room.table.seats[4].profile).toBe("normal:tight-passive");
  expect(room.addBot(me, 5, "observe:tight-aggressive")).toBeNull(); // same name as seat 2's bot
  expect(room.table.seats[5].name).toBe("稳健 B");
  expect(room.removeBot(me, 5)).toBeNull();

  room.start(me);
  for (let i = 0; i < 1500 && room.table.handNo < 8; i++) await sleep(5);
  expect(room.table.handNo).toBeGreaterThanOrEqual(8);
  const stats = room.roomInfo().botStats!;
  for (const k of ["novice", "pro:tight-aggressive", "observe:loose-aggressive", "normal:tight-passive"]) expect(stats[k]?.hands).toBeGreaterThan(0);

  const restored = Room.restore(JSON.parse(JSON.stringify(room.snapshot())), fast);
  expect(restored.roomInfo().botStats).toEqual(room.roomInfo().botStats);
  room.dispose();
  restored.dispose();
}, 20_000);
