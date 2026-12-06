// A queued pre-action waits PRE_ACTION_GRACE_MS on the player's turn: it can be cancelled (back to a
// normal manual turn with a full clock) or overridden by acting by hand before it fires.
import { expect, it } from "vitest";
import { PRE_ACTION_GRACE_MS, Room, type Client } from "../packages/server/src/room.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timing = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 50, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };
const waitFor = async (cond: () => boolean, ms = 3000) => { for (let i = 0; i < ms / 5 && !cond(); i++) await sleep(5); return cond(); };

async function headsUp() {
  const room = new Room("g", { readyTimeoutMs: 0 }, timing);
  const a = room.join("a", "ta", "A"); const b = room.join("b", "tb", "B");
  room.attach(a, sink); room.attach(b, sink);
  room.start(a);
  await waitFor(() => room.table.street === "preflop");
  const t = room.table;
  const actor = t.toAct === a.seat ? a : b; const other = actor === a ? b : a;
  return { room, t, actor, other };
}

it("fires only after the cancel window, and shows when it will fire", async () => {
  const { room, t, actor, other } = await headsUp();
  room.setPreAction(other, "checkFold");
  room.submit(actor, "r1", t.turnSeq, { kind: "raise", to: 40 }); // other's turn, facing a raise
  const at = room.viewOf(other).preActionAt!;
  expect(at).toBeGreaterThan(Date.now() + PRE_ACTION_GRACE_MS - 300);
  await sleep(PRE_ACTION_GRACE_MS - 500);
  expect(t.seats[other.seat].folded).toBe(false); // still inside the window
  expect(await waitFor(() => t.seats[other.seat].folded, 1500)).toBe(true);
  room.dispose();
});

it("cancelling inside the window gives a normal manual turn with a full clock", async () => {
  const { room, t, actor, other } = await headsUp();
  room.setPreAction(other, "checkFold");
  room.submit(actor, "r1", t.turnSeq, { kind: "raise", to: 40 });
  await sleep(500);
  room.setPreAction(other, null); // changed my mind
  expect(room.viewOf(other).preActionAt).toBeNull();
  expect(t.actionDeadline).toBeGreaterThan(Date.now() + 50_000); // fresh full action time
  await sleep(PRE_ACTION_GRACE_MS + 300);
  expect(t.seats[other.seat].folded).toBe(false);
  expect(t.toAct).toBe(other.seat);
  room.dispose();
});

it("acting by hand inside the window wins over the queued action", async () => {
  const { room, t, actor, other } = await headsUp();
  room.setPreAction(other, "checkFold");
  room.submit(actor, "r1", t.turnSeq, { kind: "raise", to: 40 });
  await sleep(300);
  expect(room.submit(other, "m1", t.turnSeq, { kind: "call" }).ok).toBe(true);
  await sleep(PRE_ACTION_GRACE_MS + 300);
  expect(t.seats[other.seat].folded).toBe(false); // the queued fold never happened
  room.dispose();
});
