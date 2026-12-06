// One tiny Durable Object per client IP: a single place to count room creations, since Worker isolates
// don't share memory (an in-isolate counter let 12 of 12 rapid creations through in a live test).
// Memory only: if the object is evicted the window simply starts over (best effort; the zone's
// rate-limiting rule is the hard limit).
import { DurableObject } from "cloudflare:workers";

export const CREATES_PER_WINDOW = 10;
export const CREATE_WINDOW_MS = 10 * 60_000;

export class CreateLimiter extends DurableObject {
  private stamps: number[] = [];

  /** true = allowed (and counted) */
  take(): boolean {
    const now = Date.now();
    this.stamps = this.stamps.filter((t) => now - t < CREATE_WINDOW_MS);
    if (this.stamps.length >= CREATES_PER_WINDOW) return false;
    this.stamps.push(now);
    return true;
  }
}
