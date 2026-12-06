// Resource use: tables with nobody actually playing stop dealing, and persistence writes only the rooms
// that changed (one file per room, throttled) instead of rewriting everything on every action.
import { afterEach, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Room, type Client } from "../packages/server/src/room.ts";
import { PokerServer, SAVE_EVERY_MS } from "../packages/server/src/server.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timing = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 30, botDelayMs: [1, 2] as [number, number] };
const sink: Client = { send() {} };
let server: PokerServer | null = null;
afterEach(async () => { await server?.close(); server = null; });

it("a table with only bots (human away or offline) stops dealing and resumes when the human is back", async () => {
  const quick = { ...timing, actionTimeoutMs: 80, disconnectedTimeoutMs: 80 }; // a human who doesn't act times out fast
  const room = new Room("p", {}, quick);
  const a = room.join("a", "ta", "A");
  room.attach(a, sink);
  expect(room.addBot(a, 1, "tight-aggressive")).toBeNull(); expect(room.addBot(a, 2, "loose-aggressive")).toBeNull();
  room.setSitOut(a, true); // away before the game starts: bots alone
  room.start(a);
  await sleep(500);
  expect(room.table.handNo).toBe(0);

  room.setSitOut(a, false); // back: dealing starts after the normal short pause
  await sleep(600);
  expect(room.table.handNo).toBeGreaterThan(0);

  room.setSitOut(a, true); // away again: the running hand finishes, then nothing new
  await sleep(1500);
  const frozen = room.table.handNo;
  await sleep(800);
  expect(room.table.handNo).toBe(frozen);

  room.setSitOut(a, false);
  room.detach(a, sink); // seated but offline: still nothing
  await sleep(800);
  expect(room.table.handNo).toBe(frozen);
  room.attach(a, sink); // reconnected (attach also clears an automatic away)
  room.setSitOut(a, false);
  await sleep(600);
  expect(room.table.handNo).toBeGreaterThan(frozen);
  room.dispose();
});

it("saves one file per room, only for rooms that changed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "poker-"));
  const dataFile = join(dir, "state.json");
  server = new PokerServer({ port: 0, host: "127.0.0.1", dataFile, timing });
  await server.listen();
  const r1 = new Room("111111", {}, timing); const r2 = new Room("222222", {}, timing);
  for (const r of [r1, r2]) { server.rooms.set(r.id, r); r.onChange = () => (server as unknown as { markDirty(id: string): void }).markDirty(r.id); }
  r1.onChange(); r2.onChange();
  await sleep(SAVE_EVERY_MS + 200);
  const roomsDir = join(dir, "rooms");
  expect(readdirSync(roomsDir).sort()).toEqual(["111111.json", "222222.json"]);
  const t2 = statSync(join(roomsDir, "222222.json")).mtimeMs;
  for (let i = 0; i < 20; i++) r1.onChange(); // a burst of changes in one room
  await sleep(SAVE_EVERY_MS + 200);
  expect(statSync(join(roomsDir, "222222.json")).mtimeMs).toBe(t2); // untouched
  r1.dispose(); r2.dispose();
});

it("migrates a legacy single state file into per-room files and keeps a backup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "poker-"));
  const dataFile = join(dir, "state.json");
  const legacy = new Room("333333", {}, timing);
  writeFileSync(dataFile, JSON.stringify({ rooms: [legacy.snapshot()] }));
  legacy.dispose();
  server = new PokerServer({ port: 0, host: "127.0.0.1", dataFile, timing });
  await server.listen();
  expect(server.rooms.has("333333")).toBe(true);
  expect(existsSync(join(dir, "rooms", "333333.json"))).toBe(true);
  expect(existsSync(dataFile)).toBe(false);
  expect(existsSync(`${dataFile}.migrated`)).toBe(true);
});
