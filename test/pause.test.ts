// Pause: only the one human at a table of bots may freeze it. While paused no bot acts and nothing
// times out; on resume every deadline moves on by the paused time; a second human sitting down resumes.
import { expect, it } from "vitest";
import { Room, type Client } from "../packages/server/src/room.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timing = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 50, botDelayMs: [20, 30] as [number, number] };
const sink: Client = { send() {} };
const waitFor = async (cond: () => boolean, ms = 3000) => { for (let i = 0; i < ms / 5 && !cond(); i++) await sleep(5); return cond(); };

async function soloVsBots() {
  const room = new Room("p", { readyTimeoutMs: 0 }, timing);
  const me = room.join("me", "tm", "Me");
  room.attach(me, sink);
  const free = () => room.table.seats.findIndex((s) => !s.playerId);
  expect(room.addBot(me, free(), "balanced")).toBeNull();
  expect(room.addBot(me, free(), "balanced")).toBeNull();
  room.start(me);
  await waitFor(() => room.table.street === "preflop");
  return { room, me, t: room.table };
}

it("freezes bots and the shot clock, then shifts the deadline on resume", async () => {
  const { room, me, t } = await soloVsBots();
  // play until it is my turn (bots act around me)
  expect(await waitFor(() => t.toAct === me.seat)).toBe(true);
  const deadline = t.actionDeadline;
  expect(room.setPause(me, true)).toBeNull();
  expect(room.roomInfo().paused).toBeGreaterThan(0);
  expect(room.submit(me, "r1", t.turnSeq, { kind: "fold" })).toEqual({ ok: false, error: "paused" });
  await sleep(300);
  expect(room.setPause(me, false)).toBeNull();
  expect(room.roomInfo().paused).toBe(0);
  expect(t.actionDeadline - deadline).toBeGreaterThanOrEqual(290); // nobody loses clock to a pause
  room.dispose();
});

it("no bot acts while paused", async () => {
  const { room, me, t } = await soloVsBots();
  expect(await waitFor(() => t.toAct === me.seat)).toBe(true);
  room.submit(me, "r1", t.turnSeq, { kind: "call" });
  room.setPause(me, true); // a bot is to act now
  const seq = t.turnSeq;
  await sleep(200); // ~7x the bot delay
  expect(t.turnSeq).toBe(seq);
  room.setPause(me, false);
  expect(await waitFor(() => t.turnSeq !== seq, 1000)).toBe(true);
  room.dispose();
});

it("only the solo human can pause, and a second human sitting down resumes", async () => {
  const { room, me } = await soloVsBots();
  const watcher = room.join("w", "tw", "W"); // joins without a free seat taken yet? give them one
  room.attach(watcher, sink);
  if (watcher.seat >= 0) {
    // auto-seated: two humans now, nobody may pause
    expect(room.setPause(me, true)).toBe("not_solo");
  } else {
    expect(room.setPause(watcher, true)).toBe("not_solo"); // spectators cannot pause
    expect(room.setPause(me, true)).toBeNull();
    const seat = room.table.seats.findIndex((s) => !s.playerId);
    expect(room.sit(watcher, seat)).toBeNull();
    expect(room.roomInfo().paused).toBe(0); // shared table: resumed
  }
  room.dispose();
});
