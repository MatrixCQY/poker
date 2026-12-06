// Regression: a room object that restarts (deploy / runtime update) comes back from its last save, which
// can be a few state versions behind what clients already saw. The client used to drop every snapshot
// whose version was not newer than its own, so the table froze until the server caught up, and a player
// whose turn it was could not see it and got timed out. After a fresh "welcome" the server is the truth.
import { expect, it } from "vitest";
import type { ServerMsg, TableView } from "@poker/core";
import { Connection, memoryKV } from "../packages/client/src/net.ts";

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeSocket.all.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 1); }
  send() {}
  close() { if (this.readyState !== 3) { this.readyState = 3; setTimeout(() => this.onclose?.(), 0); } }
  push(m: ServerMsg) { this.onmessage?.({ data: JSON.stringify(m) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
}

const view = (handNo: number, toAct: number) => ({ handNo, toAct, turnSeq: handNo * 10 + toAct, mySeat: 0 }) as unknown as TableView;
const state = (v: number, vw: TableView): ServerMsg => ({ t: "state", v, serverTime: Date.now(), view: vw, events: [], room: {} as never });
const welcome: ServerMsg = { t: "welcome", token: "tok", playerId: "p", roomId: "123456", resumed: true };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

it("after reconnecting, accepts the server's state even if its version went backwards", async () => {
  const c = new Connection({ url: "ws://x", name: "t", kv: memoryKV(), socketFactory: () => new FakeSocket() as unknown as WebSocket });
  await sleep(10);
  const s1 = FakeSocket.all.at(-1)!;
  s1.push(welcome);
  s1.push(state(120, view(7, 3)));
  expect(c.view?.toAct).toBe(3);

  s1.drop(); // the room object restarts
  for (let i = 0; i < 100 && FakeSocket.all.length < 2; i++) await sleep(10);
  await sleep(10);
  const s2 = FakeSocket.all.at(-1)!;
  s2.push(welcome);
  s2.push(state(117, view(7, 0))); // restored from a save 3 versions back: it is my turn there
  expect(c.v).toBe(117);
  expect(c.view?.toAct).toBe(0);

  s2.push(state(116, view(6, 1))); // still ignores genuinely stale snapshots on the same link
  expect(c.view?.toAct).toBe(0);
  c.close();
});
