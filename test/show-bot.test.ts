// After a hand, any seated player may reveal a bot's cards (folded bots included); never another human's.
import { expect, it } from "vitest";
import { viewFor } from "../packages/core/src/index.ts";
import { Room, type Client } from "../packages/server/src/room.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fast = { actionTimeoutMs: 60, disconnectedTimeoutMs: 30, nextHandDelayMs: 10, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };

it("a seated player reveals a bot's cards to everyone once the hand is over", async () => {
  // the ready wait keeps the finished hand on the table
  const room = new Room("sb", { readyTimeoutMs: 600_000 }, fast);
  const a = room.join("a", "ta", "a"); room.attach(a, sink);
  const b = room.join("b", "tb", "b"); room.attach(b, sink); // joiners take the first free seats: 0, 1
  for (const [seat, k] of [[2, "pro:balanced"], [3, "novice"], [4, "observe:balanced"], [5, "normal:balanced"]] as const) expect(room.addBot(a, seat, k)).toBeNull();
  const spec = room.join("c", "tc", "c"); room.attach(spec, sink); // table full: watches
  expect([a.seat, b.seat, spec.seat]).toEqual([0, 1, -1]);

  expect(room.show(a, undefined, 2)).toBe("cannot_show"); // nothing to show before a hand ends
  room.start(a);
  for (let i = 0; i < 2000 && room.table.street !== "showdown"; i++) await sleep(5);
  expect(room.table.street).toBe("showdown");

  expect(room.show(spec, undefined, 1)).toBe("not_seated");
  expect(room.show(a, undefined, b.seat)).toBe("not_bot"); // another human's cards stay private
  const before = room.table.handNo;
  for (const botSeat of [2, 3, 4, 5]) {
    expect(room.show(a, undefined, botSeat)).toBeNull();
    const seen = viewFor(room.table, spec.seat).seats[botSeat].hole;
    expect(seen).toEqual(room.table.seats[botSeat].hole); // spectators see it too
  }
  expect(room.table.handNo).toBe(before);
  expect(room.recorder.records.at(-1)!.players.find((p) => p.seat === 2)!.shown).toEqual([0, 1]);
  room.dispose();
}, 20_000);
