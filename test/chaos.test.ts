// Chaos test: real server + real client Connection code, under random disconnects, server-side kills,
// half-open (black-holed) links, duplicate and stale actions.
import { afterAll, expect, it } from "vitest";
import { isHandActive, totalChips, type Legal, type Action } from "@poker/core";
import { PokerServer } from "../packages/server/src/server.ts";
import { Connection, memoryKV } from "../packages/client/src/net.ts";

/** WebSocket wrapper whose traffic can be silently black-holed (simulates a dead NAT mapping / tunnel). */
class FlakySocket {
  inner: WebSocket;
  blackhole = false;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  constructor(url: string) {
    this.inner = new WebSocket(url);
    this.inner.onopen = (e) => this.onopen?.(e);
    this.inner.onmessage = (e) => { if (!this.blackhole) this.onmessage?.(e); };
    this.inner.onclose = (e) => this.onclose?.(e);
    this.inner.onerror = (e) => this.onerror?.(e);
  }
  get readyState() { return this.inner.readyState; }
  send(d: string) { if (!this.blackhole) this.inner.send(d); }
  close() { this.inner.close(); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let server: PokerServer;
afterAll(async () => { await server?.close(); });

function randomAction(L: Legal): Action {
  const opts: Action[] = [];
  if (L.canFold) opts.push({ kind: "fold" });
  if (L.canCheck) opts.push({ kind: "check" }, { kind: "check" });
  if (L.callAmount > 0) opts.push({ kind: "call" }, { kind: "call" });
  if (L.canRaise) opts.push({ kind: "raise", to: L.minRaiseTo });
  if (L.canRaise && Math.random() < 0.15) opts.push({ kind: "raise", to: L.maxRaiseTo });
  return opts[Math.floor(Math.random() * opts.length)];
}

it("stays consistent under network chaos", async () => {
  server = new PokerServer({
    port: 0, host: "127.0.0.1", idleTimeoutMs: 4000,
    timing: { actionTimeoutMs: 1500, disconnectedTimeoutMs: 300, nextHandDelayMs: 120, botDelayMs: [5, 25] },
  });
  const port = await server.listen();
  const url = `ws://127.0.0.1:${port}/ws`;
  const sockets = new Map<Connection, FlakySocket>();
  const violations: string[] = [];

  const mk = (name: string, opts: { create?: boolean; roomId?: string }) => {
    let conn!: Connection;
    conn = new Connection({
      url, name, kv: memoryKV(), ...opts,
      socketFactory: (u) => { const s = new FlakySocket(u); sockets.set(conn, s); return s as unknown as WebSocket; },
      onState: ({ view }) => {
        // privacy: never see another player's hole cards unless revealed at showdown
        // allowed: showdown reveals, voluntary shows, and contenders' cards during an all-in runout vote
        const revealed = new Set(view.street === "showdown" ? [...(view.lastResult?.revealed ?? []), ...Object.keys(view.shownCards).map(Number)] : []);
        if (view.runoutPending) for (const s of view.seats) if (s.inHand && !s.folded) revealed.add(s.index);
        for (const s of view.seats) if (s.index !== view.mySeat && s.hole && !revealed.has(s.index)) violations.push(`${name} saw seat ${s.index} (${view.street})`);
        if (view.toAct === view.mySeat && view.legal && Math.random() < 0.97) {
          const a = randomAction(view.legal);
          setTimeout(() => {
            conn.act(a);
            if (Math.random() < 0.1) conn.act(a); // duplicate click
          }, Math.random() * 40);
        }
      },
    });
    return conn;
  };

  const host = mk("host", { create: true });
  for (let i = 0; i < 100 && !host.room; i++) await sleep(20);
  const roomId = host.room!.roomId;
  const humans = [host, mk("b", { roomId }), mk("c", { roomId }), mk("d", { roomId })];
  for (let i = 0; i < 100 && humans.some((h) => !h.view || h.view.mySeat < 0); i++) await sleep(20);
  const seatsAtStart = humans.map((h) => h.view!.mySeat);
  const room = server.rooms.get(roomId)!;

  // per-hand chip conservation checked on every server commit
  let baseHand = -1, baseChips = 0, commits = 0;
  const prev = room.onChange;
  room.onChange = () => {
    prev(); commits++;
    const t = room.table;
    if (!isHandActive(t) && t.street !== "showdown") return; // seating changes before play
    if (t.handNo !== baseHand) { baseHand = t.handNo; baseChips = totalChips(t); }
    else if (totalChips(t) !== baseChips) violations.push(`chips ${totalChips(t)} != ${baseChips} @hand ${t.handNo}`);
  };

  host.send({ t: "addBot", seat: 4, profile: "loose-aggressive" });
  host.send({ t: "addBot", seat: 5, profile: "tight-passive" });
  await sleep(100);
  host.send({ t: "start" });

  // ---- chaos phase ----
  const TARGET_HANDS = 40;
  const deadline = Date.now() + 90_000;
  let kills = 0, serverKills = 0, holes = 0;
  while (room.table.handNo < TARGET_HANDS && Date.now() < deadline) {
    await sleep(40 + Math.random() * 160);
    const victim = humans[Math.floor(Math.random() * humans.length)];
    const r = Math.random();
    if (r < 0.25) { sockets.get(victim)?.close(); kills++; }
    else if (r < 0.35) { const all = [...server.wss.clients]; all[Math.floor(Math.random() * all.length)]?.terminate(); serverKills++; }
    else if (r < 0.37) {
      const s = sockets.get(victim);
      if (s && !s.blackhole) { s.blackhole = true; holes++; setTimeout(() => (s.blackhole = false), 2500); }
    }
  }
  expect(room.table.handNo).toBeGreaterThanOrEqual(TARGET_HANDS);

  // ---- settle: no more chaos, everyone must converge to the server's exact view ----
  for (const s of sockets.values()) s.blackhole = false;
  room.running = false; // freeze after the current hand
  const settleBy = Date.now() + 20_000;
  const converged = () => humans.every((h) => h.status === "online" && h.v === room.v);
  while ((isHandActive(room.table) || !converged()) && Date.now() < settleBy) await sleep(50);

  for (const h of humans) {
    expect(h.status).toBe("online");
    expect(h.v).toBe(room.v);
    expect(h.view).toEqual(room.viewOf(room.players.get(h.playerId!)!));
  }
  expect(humans.map((h) => h.view!.mySeat)).toEqual(seatsAtStart); // nobody lost their seat
  // ledger: chips on the table == chips bought in, so total P&L is exactly zero
  const ledger = room.roomInfo().ledger;
  expect(ledger.reduce((a, r) => a + r.net, 0)).toBe(0);
  expect(room.recorder.records.length).toBe(room.table.handNo);
  for (const hr of room.recorder.records) expect(hr.players.reduce((a, p) => a + p.net, 0)).toBe(0);
  expect(violations).toEqual([]);
  console.log({ hands: room.table.handNo, commits, kills, serverKills, holes, v: room.v });
  for (const h of humans) h.close();
}, 120_000);
