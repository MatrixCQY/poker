// POST /api/hands: hand records per session token, privacy-filtered, incremental via `since`.
import { afterEach, expect, it } from "vitest";
import type { HandRecord } from "../packages/core/src/index.ts";
import { PokerServer } from "../packages/server/src/server.ts";
import { Room } from "../packages/server/src/room.ts";

let server: PokerServer | null = null;
afterEach(async () => { await server?.close(); server = null; });

const hand = (handNo: number, endedAt: number): HandRecord => ({
  handNo, startedAt: endedAt - 10, endedAt, dealer: 0, sb: 5, bb: 10, board: [], pot: 15, byFold: true, actions: [],
  players: [
    { seat: 0, playerId: "me", name: "me", isBot: false, startStack: 100, endStack: 110, invested: 5, won: 15, net: 10, folded: false, hole: [1, 2], revealed: false, handName: null },
    { seat: 1, playerId: "op", name: "op", isBot: false, startStack: 100, endStack: 90, invested: 10, won: 0, net: -10, folded: true, hole: [3, 4], revealed: false, handName: null },
  ],
});

it("returns own cards only, and only hands newer than `since`", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1" });
  const port = await server.listen();
  const room = new Room("333333");
  server.rooms.set(room.id, room);
  server.sessions.set("tok", { roomId: room.id, playerId: "me" });
  room.recorder.records.push(hand(1, 1000), hand(2, 2000));
  const post = (body: unknown) => fetch(`http://127.0.0.1:${port}/api/hands`, { method: "POST", body: JSON.stringify(body) });

  const all = await (await post({ tokens: ["tok", "unknown"] })).json() as { rooms: { roomId: string; me: string; hands: HandRecord[] }[] };
  expect(all.rooms).toHaveLength(1);
  expect(all.rooms[0].me).toBe("me");
  expect(all.rooms[0].hands.map((h) => h.handNo)).toEqual([2, 1]);
  for (const h of all.rooms[0].hands) {
    expect(h.players.find((p) => p.playerId === "me")!.hole).toEqual([1, 2]);
    expect(h.players.find((p) => p.playerId === "op")!.hole).toEqual([]); // never revealed
  }
  const newer = await (await post({ tokens: ["tok"], since: 1000 })).json() as { rooms: { hands: HandRecord[] }[] };
  expect(newer.rooms[0].hands.map((h) => h.handNo)).toEqual([2]);
  expect((await post({ tokens: "nope" })).status).toBe(400);
  room.dispose();
});
