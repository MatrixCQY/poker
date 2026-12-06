// Ready check between hands: the next hand waits for every connected seated human (bots never block),
// starts soon after the last one is ready, and never waits past the configured timeout.
import { expect, it } from "vitest";
import { Room, type Client } from "../packages/server/src/room.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timing = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 50, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };
const waitFor = async (cond: () => boolean, ms = 3000) => { for (let i = 0; i < ms / 5 && !cond(); i++) await sleep(5); return cond(); };

function table(readyTimeoutMs: number) {
  const room = new Room("r", { readyTimeoutMs }, timing);
  const a = room.join("a", "ta", "A"); const b = room.join("b", "tb", "B");
  room.attach(a, sink); room.attach(b, sink);
  room.start(a);
  return { room, a, b };
}
/** end the current hand: whoever acts first folds */
function foldOut(room: Room, a: ReturnType<Room["join"]>, b: ReturnType<Room["join"]>) {
  const t = room.table;
  const actor = t.toAct === a.seat ? a : b;
  room.submit(actor, `f${t.handNo}`, t.turnSeq, { kind: "fold" });
}

it("waits for everyone to be ready, then starts the next hand", async () => {
  const { room, a, b } = table(20_000);
  await waitFor(() => room.table.street === "preflop");
  expect(room.setReady(a, true)).toBe("not_between_hands"); // only after a hand
  foldOut(room, a, b);
  expect(room.table.street).toBe("showdown");
  const info = room.roomInfo().between!;
  expect(info.waiting.sort()).toEqual([a.seat, b.seat].sort());
  expect(info.deadline).toBeGreaterThan(Date.now() + 15_000);

  expect(room.setReady(a, true)).toBeNull();
  expect(room.roomInfo().between!.ready).toEqual([a.seat]);
  await sleep(1600); // well past the normal pause: still waiting for B
  expect(room.table.handNo).toBe(1);
  expect(room.table.street).toBe("showdown");

  expect(room.setReady(b, true)).toBeNull();
  expect(await waitFor(() => room.table.handNo === 2, 2500)).toBe(true);
  expect(room.roomInfo().between).toBeNull();
  room.dispose();
});

it("a ready can be withdrawn, and disconnected players do not block the table", async () => {
  const { room, a, b } = table(20_000);
  await waitFor(() => room.table.street === "preflop");
  foldOut(room, a, b);
  room.setReady(a, true);
  room.setReady(a, false);
  expect(room.roomInfo().between!.ready).toEqual([]);
  room.setReady(a, true);
  room.detach(b, sink); // B's phone dropped: only A is awaited, and A is ready
  await sleep(2000);
  expect(room.table.handNo).toBe(1); // everyone ready, but the finished hand stays up a moment (SHOWDOWN_MIN_MS)
  expect(await waitFor(() => room.table.handNo === 2, 2500)).toBe(true);
  room.dispose();
});

it("never waits past the timeout", async () => {
  const { room, a, b } = table(400);
  await waitFor(() => room.table.street === "preflop");
  foldOut(room, a, b);
  expect(await waitFor(() => room.table.handNo === 2, 2000)).toBe(true);
  room.dispose();
});

it("without the setting, hands follow each other after the short fixed pause", async () => {
  const { room, a, b } = table(0);
  await waitFor(() => room.table.street === "preflop");
  foldOut(room, a, b);
  expect(room.roomInfo().between).toBeNull();
  expect(await waitFor(() => room.table.handNo === 2, 1000)).toBe(true);
  room.dispose();
});

it("while waiting, the folder can show cards and anyone can deal out the rest of the board", async () => {
  const { room, a, b } = table(20_000);
  await waitFor(() => room.table.street === "preflop");
  const folder = room.table.toAct === a.seat ? a : b; const winner = folder === a ? b : a;
  foldOut(room, a, b);
  expect(room.show(folder, [0])).toBeNull();
  expect(room.table.shownCards?.[folder.seat]).toEqual([0]);
  expect(room.rabbit(winner)).toBeNull();
  expect(room.table.lastResult?.rabbit?.length).toBe(5); // preflop fold: flop + turn + river
  expect(room.table.handNo).toBe(1); // still waiting for the ready check
  room.dispose();
});

it("rooms saved before the ready check existed get it on restore", () => {
  const old = new Room("old", {}, timing);
  const snap = JSON.parse(JSON.stringify(old.snapshot()));
  delete snap.table.config.readyTimeoutMs;
  const r = Room.restore(snap, timing);
  expect(r.table.config.readyTimeoutMs).toBe(90_000);
  old.dispose(); r.dispose();
});
