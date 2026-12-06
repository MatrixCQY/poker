// Duplicate self-play strength test, spread over worker threads.
//   node packages/core/scripts/arena.ts --hero pro:balanced --field normal:balanced --players 2 --decks 4000
// Prints the hero's bb/100 against the field with a 95% interval. An interval that contains 0 means
// "no measurable difference", not "equal".
import os from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { duplicate, summarize } from "../src/arena.ts";

interface Job { hero: string; field: string; players: number; seeds: number[]; stackBb: number }

if (!isMainThread) {
  const j = workerData as Job;
  parentPort!.postMessage(duplicate(j.hero, j.field, j.players, j.seeds, undefined, { stackBb: j.stackBb }));
} else {
  const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
  const hero = arg("hero", "pro:balanced");
  const field = arg("field", "normal:balanced");
  const players = Number(arg("players", "2"));
  const decks = Number(arg("decks", "2000"));
  const seed = Number(arg("seed", "1"));
  const stackBb = Number(arg("stack", "100"));
  const threads = Math.min(Number(arg("threads", String(Math.max(1, os.availableParallelism() - 2)))), decks);
  const t0 = Date.now();
  const all = Array.from({ length: decks }, (_, k) => (seed * 1_000_003 + k * 2_654_435_761) >>> 0);
  const chunks = Array.from({ length: threads }, (_, w) => all.filter((_, k) => k % threads === w));
  const parts = await Promise.all(chunks.map((seeds) => new Promise<number[]>((res, rej) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { hero, field, players, seeds, stackBb } satisfies Job });
    w.once("message", res); w.once("error", rej);
  })));
  const s = summarize(parts.flat(), players);
  const f = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(1);
  console.log(`${hero} vs ${field} x${players - 1}  ${s.hands} hands (${s.decks} decks)  ${f(s.bbPer100)} bb/100  95% [${f(s.lo)}, ${f(s.hi)}]  se ${s.se.toFixed(1)}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
