import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { PokerServer } from "./server.ts";

// All deployment knobs come from the environment (see deploy/README.md).
const root = fileURLToPath(new URL("../../../", import.meta.url));
const env = process.env;
const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

const port = num(env.PORT, 8080);
const server = new PokerServer({
  port,
  host: env.HOST ?? "0.0.0.0",
  staticDir: env.STATIC_DIR ?? `${root}packages/client/dist`,
  dataFile: env.DATA_FILE ?? `${root}data/state.json`,
  allowedOrigins: list(env.ALLOWED_ORIGINS),
  trustProxy: env.TRUST_PROXY === "1",
  maxConnsPerIp: num(env.MAX_CONNS_PER_IP, 30),
  maxRooms: num(env.MAX_ROOMS, 5000),
  roomTtlMs: num(env.ROOM_TTL_HOURS, 168) * 3600_000,
});
await server.listen();

const lan = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a!.address);
console.log(`poker server on :${port}${env.ALLOWED_ORIGINS ? ` (origins: ${env.ALLOWED_ORIGINS})` : ""}`);
if (!env.ALLOWED_ORIGINS) for (const ip of lan) console.log(`  手机/其他电脑打开: http://${ip}:${port}`);

let closing = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    await server.close(); // flushes state to disk
    process.exit(0);
  });
}
