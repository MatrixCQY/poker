// Card = 0..51, rank = c >> 2 (0 = deuce .. 12 = ace), suit = c & 3.
export type Card = number;

export const RANKS = "23456789TJQKA";
export const SUITS = "cdhs";

export const rankOf = (c: Card): number => c >> 2;
export const suitOf = (c: Card): number => c & 3;

export function cardStr(c: Card): string {
  return RANKS[c >> 2] + SUITS[c & 3];
}

export function parseCard(s: string): Card {
  const r = RANKS.indexOf(s[0].toUpperCase());
  const u = SUITS.indexOf(s[1].toLowerCase());
  if (r < 0 || u < 0) throw new Error(`bad card ${s}`);
  return (r << 2) | u;
}

export const parseCards = (s: string): Card[] => s.trim().split(/\s+/).filter(Boolean).map(parseCard);

export function freshDeck(): Card[] {
  return Array.from({ length: 52 }, (_, i) => i);
}

/** Uniform integer in [0, n) from a crypto source, rejection-sampled to avoid modulo bias. */
export function secureInt(n: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}

/** Fisher-Yates. `randInt(n)` must return a uniform integer in [0, n). */
export function shuffle<T>(a: T[], randInt: (n: number) => number = secureInt): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
