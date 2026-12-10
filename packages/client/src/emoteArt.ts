// Picture emotes: ids listed here render as an image instead of their text glyph (menu + seat bubble).
// 10 "奶蛙笑": the meme's classic belly-laugh pose, cut out from the Bilibili video (public/emotes/naiwa.webp).
const base = (() => {
  try { return (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/"; } catch { return "/"; }
})().replace(/\/?$/, "/");

export const EMOTE_ART: Record<number, string> = {
  10: `${base}emotes/naiwa.webp`,
};
