// Leaving a seat can be undone: same seat (or any free one), same chips, cash-out reversed in the ledger.
import { expect, it } from "vitest";
import { Room, type Client } from "../packages/server/src/room.ts";

const timing = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 50, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };

function setup() {
  const room = new Room("u", {}, timing);
  const a = room.join("a", "ta", "A"); const b = room.join("b", "tb", "B");
  room.attach(a, sink); room.attach(b, sink);
  return { room, a, b };
}
const row = (room: Room, id: string) => room.roomInfo().ledger.find((r) => r.playerId === id)!;

it("undoes a stand-up: same seat, same chips, ledger back to before", () => {
  const { room, a } = setup();
  const seat = a.seat;
  room.table.seats[seat].stack = 777;
  const before = { ...row(room, "a") };
  expect(room.stand(a)).toBeNull();
  expect(a.seat).toBe(-1);
  expect(room.viewOf(a).standUndo).toBe(777);
  expect(row(room, "a").cashOut).toBe(777);

  expect(room.unstand(a)).toBeNull();
  expect(a.seat).toBe(seat);
  expect(room.table.seats[seat].stack).toBe(777);
  expect(row(room, "a").cashOut).toBe(before.cashOut);
  expect(row(room, "a").net).toBe(before.net); // -223: only the chips actually lost count
  expect(before.net).toBe(-223);
  expect(row(room, "a").buyIn).toBe(before.buyIn); // no second buy-in
  expect(room.viewOf(a).standUndo).toBeNull();
  expect(room.unstand(a)).toBe("already_seated");
  room.dispose();
});

it("falls back to another free seat when the old one was taken, and a fresh sit-down clears the undo", () => {
  const { room, a } = setup();
  const seat = a.seat;
  room.stand(a);
  const c = room.join("c", "tc", "C");
  room.sit(c, seat === 0 ? 0 : seat); // someone takes the old seat
  if (c.seat !== seat) { room.stand(c); room.sit(c, seat); }
  expect(room.table.seats[seat].playerId).toBe("c");
  expect(room.unstand(a)).toBeNull();
  expect(a.seat).not.toBe(seat);
  expect(a.seat).toBeGreaterThanOrEqual(0);

  room.stand(a);
  const free = room.table.seats.findIndex((s) => !s.playerId);
  room.sit(a, free); // fresh buy-in instead of undo
  room.stand(a);
  room.sit(a, room.table.seats.findIndex((s) => !s.playerId));
  expect(room.unstand(a)).toBe("already_seated");
  room.dispose();
});
