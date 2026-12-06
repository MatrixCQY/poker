// Server restart mid-hand: state is persisted atomically, clients auto-reconnect, same seats, same hand.
import { expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { totalChips } from "@poker/core";
import { PokerServer } from "../packages/server/src/server.ts";
import { Connection, memoryKV } from "../packages/client/src/net.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timing = { actionTimeoutMs: 60_000, disconnectedTimeoutMs: 60_000, nextHandDelayMs: 100, botDelayMs: [5, 10] as [number, number] };

it("survives a server restart in the middle of a hand", async () => {
  const dataFile = join(mkdtempSync(join(tmpdir(), "poker-")), "state.json");
  let server = new PokerServer({ port: 0, host: "127.0.0.1", dataFile, timing });
  const port = await server.listen();
  const url = `ws://127.0.0.1:${port}/ws`;

  const a = new Connection({ url, name: "a", kv: memoryKV(), create: true });
  for (let i = 0; i < 100 && !a.room; i++) await sleep(20);
  const b = new Connection({ url, name: "b", kv: memoryKV(), roomId: a.room!.roomId });
  for (let i = 0; i < 100 && (!b.view || b.view.mySeat < 0); i++) await sleep(20);
  a.send({ t: "start" });
  for (let i = 0; i < 100 && a.view?.street !== "preflop"; i++) await sleep(20);

  // first actor calls, so the hand is mid-street with chips in the pot
  const first = [a, b].find((c) => c.view!.toAct === c.view!.mySeat)!;
  first.act({ kind: "call" });
  for (let i = 0; i < 100 && first.view!.toAct === first.view!.mySeat; i++) await sleep(20);

  const before = server.rooms.get(a.room!.roomId)!;
  const snap = { handNo: before.table.handNo, chips: totalChips(before.table), toAct: before.table.toAct, board: [...before.table.board],
    holes: before.table.seats.map((s) => [...s.hole]), seats: [a.view!.mySeat, b.view!.mySeat] };

  await server.close(); // crash / redeploy
  await sleep(300);
  server = new PokerServer({ port, host: "127.0.0.1", dataFile, timing });
  await server.listen();

  const room = server.rooms.get(a.room!.roomId)!;
  for (let i = 0; i < 300 && !(a.status === "online" && b.status === "online" && a.v === room.v && b.v === room.v); i++) await sleep(20);

  expect(room.table.handNo).toBe(snap.handNo);
  expect(totalChips(room.table)).toBe(snap.chips);
  expect(room.table.toAct).toBe(snap.toAct);
  expect(room.table.board).toEqual(snap.board);
  expect(room.table.seats.map((s) => s.hole)).toEqual(snap.holes); // same cards, same deck
  expect([a.view!.mySeat, b.view!.mySeat]).toEqual(snap.seats);
  for (const c of [a, b]) expect(c.view).toEqual(room.viewOf(room.players.get(c.playerId!)!));

  // and the hand can continue
  const next = [a, b].find((c) => c.view!.toAct === c.view!.mySeat)!;
  const seqBefore = room.table.turnSeq;
  next.act(next.view!.legal!.canCheck ? { kind: "check" } : { kind: "call" });
  for (let i = 0; i < 100 && room.table.turnSeq === seqBefore; i++) await sleep(20);
  expect(room.table.turnSeq).toBeGreaterThan(seqBefore);

  a.close(); b.close();
  await server.close();
}, 30_000);
