// Emotes (shown on your own seat) and props (thrown at another seat).
// Timings follow the desktop PokerGames build (SeatReactionAnimator / SeatEmojiBubble).
export interface FxDef { id: number; glyph: string; name: string }

export const EMOTES: FxDef[] = [
  { id: 0, glyph: "😂", name: "大笑" }, { id: 1, glyph: "😎", name: "淡定" }, { id: 2, glyph: "🤔", name: "思考" },
  { id: 3, glyph: "😭", name: "大哭" }, { id: 4, glyph: "😡", name: "生气" }, { id: 5, glyph: "👍", name: "赞" },
  { id: 6, glyph: "🙏", name: "求放过" }, { id: 7, glyph: "🔥", name: "手热" }, { id: 8, glyph: "😴", name: "快点" },
  { id: 9, glyph: "🤡", name: "小丑" }, { id: 10, glyph: "🐸", name: "奶蛙笑" },
];

export const PROPS: FxDef[] = [
  { id: 0, glyph: "🍅", name: "番茄" }, { id: 1, glyph: "🥚", name: "鸡蛋" }, { id: 2, glyph: "🌹", name: "玫瑰" },
  { id: 3, glyph: "🍺", name: "干杯" }, { id: 4, glyph: "💣", name: "炸弹" }, { id: 5, glyph: "👏", name: "鼓掌" },
  { id: 6, glyph: "💋", name: "飞吻" }, { id: 7, glyph: "💩", name: "狗屎" }, { id: 8, glyph: "🪙", name: "打赏" },
];

export const FX_TIMING = {
  flyMs: 650, // desktop: FlyDuration 0.65s, Ease.InOutQuad, spin -720°
  popInMs: 160, // scale-in OutBack
  impactMs: 220, // scale 1.35 -> 0.65 + fade
  shakeMs: 240, // target nameplate shake
  bubbleMs: 2500, // emote bubble visible time
  bubbleInOutMs: 300,
} as const;

/** Per-player token bucket: allows a burst of throws ("连续扔") but caps sustained spam. */
export const FX_RATE = { capacity: 12, refillPerSec: 4 } as const;
