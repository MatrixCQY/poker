// Room password: needed by new players only, never sent to any client.
import { afterEach, expect, it } from "vitest";
import { WebSocket as WS } from "ws";
import { PokerServer } from "../packages/server/src/server.ts";

let server: PokerServer | null = null;
afterEach(async () => { await server?.close(); server = null; });

function client(port: number, hello: Record<string, unknown>) {
  return new Promise<{ ws: WS; msgs: Record<string, unknown>[]; raw: string[] }>((resolve) => {
    const ws = new WS(`ws://127.0.0.1:${port}/ws`);
    const c = { ws, msgs: [] as Record<string, unknown>[], raw: [] as string[] };
    ws.on("open", () => ws.send(JSON.stringify({ t: "hello", name: "x", ...hello })));
    ws.on("message", (d) => {
      const s = String(d);
      c.raw.push(s);
      const m = JSON.parse(s) as Record<string, unknown>;
      c.msgs.push(m);
      if (m.t === "state" || m.t === "error") resolve(c);
    });
  });
}
const err = (c: { msgs: Record<string, unknown>[] }) => c.msgs.find((m) => m.t === "error")?.code;
const welcome = (c: { msgs: Record<string, unknown>[] }) => c.msgs.find((m) => m.t === "welcome") as { roomId: string; token: string; resumed: boolean } | undefined;

it("new players need the password; reconnecting by token does not; the password is never sent", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1" });
  const port = await server.listen();
  const host = await client(port, { create: true, password: "lotus" });
  const w = welcome(host)!;
  const state = host.msgs.find((m) => m.t === "state") as { room: { locked: boolean } };
  expect(state.room.locked).toBe(true);

  expect(err(await client(port, { roomId: w.roomId }))).toBe("need_password");
  expect(err(await client(port, { roomId: w.roomId, password: "rose" }))).toBe("bad_password");
  const guest = await client(port, { roomId: w.roomId, password: "lotus" });
  expect(welcome(guest)?.resumed).toBe(false);

  host.ws.close();
  const back = await client(port, { token: w.token, roomId: w.roomId }); // no password needed to come back
  expect(welcome(back)?.resumed).toBe(true);

  for (const c of [host, guest, back]) expect(c.raw.join("\n")).not.toContain("lotus");
  for (const c of [guest, back]) c.ws.close();
});

it("rooms without a password stay open", async () => {
  server = new PokerServer({ port: 0, host: "127.0.0.1" });
  const port = await server.listen();
  const host = await client(port, { create: true });
  const w = welcome(host)!;
  expect((host.msgs.find((m) => m.t === "state") as { room: { locked: boolean } }).room.locked).toBe(false);
  const guest = await client(port, { roomId: w.roomId });
  expect(welcome(guest)?.resumed).toBe(false);
  host.ws.close(); guest.ws.close();
});
