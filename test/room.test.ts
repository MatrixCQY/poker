// Server-side regressions: heads-up bust deadlock, malformed messages, disconnected players going away.
import { expect, it } from "vitest";
import { Room, type Client } from "../packages/server/src/room.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fast = { actionTimeoutMs: 60, disconnectedTimeoutMs: 30, nextHandDelayMs: 10, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };

it("heads-up: when a player busts the next hand still starts (auto-rebuy, no deadlock)", async () => {
  const room = new Room("r1", { startingStack: 100 }, fast);
  const human = room.join("h", "t", "human");
  room.attach(human, sink);
  room.addBot(human, 1, "loose-aggressive");
  room.start(human);
  // force a bust: the bot has no chips between hands
  for (let i = 0; i < 200 && room.table.handNo < 1; i++) await sleep(5);
  const t = room.table;
  // wait for the current hand to end, then zero the bot and see if the game continues
  for (let i = 0; i < 400 && t.street !== "showdown"; i++) await sleep(5);
  t.seats[1].stack = 0;
  const before = t.handNo;
  for (let i = 0; i < 400 && t.handNo === before; i++) await sleep(5);
  expect(t.handNo).toBeGreaterThan(before);
  expect(room.roomInfo().ledger.find((r) => r.isBot)!.rebuys).toBeGreaterThanOrEqual(1);
  room.dispose();
});

it("a disconnected player who times out goes 'away' and is dealt back in on reconnect", async () => {
  const room = new Room("r2", {}, fast);
  const a = room.join("a", "ta", "a");
  const b = room.join("b", "tb", "b");
  room.attach(a, sink);
  // b never connects: every time it's b's turn it times out
  room.addBot(a, 2, "balanced");
  room.start(a);
  for (let i = 0; i < 400 && !room.table.seats[b.seat].sittingOut; i++) await sleep(5);
  expect(room.table.seats[b.seat].sittingOut).toBe(true);
  expect(room.table.seats[b.seat].playerId).toBe("b"); // seat kept
  room.attach(b, sink);
  expect(room.table.seats[b.seat].sittingOut).toBe(false);
  room.dispose();
});
