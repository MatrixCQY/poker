// Regression: a slow handshake (tunnel / mobile) must not be aborted by foreground/online probes.
// Before the fix every probe killed the CONNECTING socket, so a 2s handshake never completed.
import { expect, it } from "vitest";
import { Connection, memoryKV } from "../packages/client/src/net.ts";

class SlowSocket {
  static opened = 0;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(delay: number) {
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; SlowSocket.opened++; this.onopen?.(); } }, delay);
  }
  send() {}
  close() { if (this.readyState !== 3) { this.readyState = 3; setTimeout(() => this.onclose?.(), 0); } }
}

it("keeps a 2s handshake alive while the app keeps probing the link", async () => {
  const c = new Connection({ url: "ws://x", name: "t", kv: memoryKV(), socketFactory: () => new SlowSocket(2000) as unknown as WebSocket });
  const probe = (c as unknown as { probe(): void }).probe.bind(c);
  const kick = (c as unknown as { kick(): void }).kick.bind(c);
  const timer = setInterval(() => { probe(); kick(); }, 300); // visibilitychange / online storms
  await new Promise((r) => setTimeout(r, 2600));
  clearInterval(timer);
  expect(SlowSocket.opened).toBeGreaterThanOrEqual(1);
  c.close();
});
