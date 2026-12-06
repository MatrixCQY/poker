// Bot kinds = difficulty x style, stored in Seat.profile as one id string:
//   "novice"                      calling station (style does not apply)
//   "normal:<style>"              the original Monte-Carlo bot
//   "pro:<style>"                 range-reading bot (botpro.ts)
//   "observe:<style>"             pro + per-opponent stats (botstats.ts)
// Older saves hold a bare style id ("tight-aggressive"), which means normal; the retired
// "adaptive" style maps to observe:balanced.
import { type BotProfile, PROFILES } from "./bot.ts";

export type BotLevel = "novice" | "normal" | "pro" | "observe";

export const BOT_LEVELS: readonly { id: BotLevel; name: string }[] = [
  { id: "novice", name: "新手" },
  { id: "normal", name: "普通" },
  { id: "pro", name: "进阶" },
  { id: "observe", name: "观察" },
];

/** styles offered for every level except novice */
export const BOT_STYLES = ["tight-aggressive", "tight-passive", "loose-aggressive", "balanced"] as const;

/** the calling station: wide, passive, sticky */
export const NOVICE_PROFILE: BotProfile = {
  id: "novice", name: "新手", openingWidth: 0.1, aggression: 0.45, bluff: 0.3, largeBet: 0.7, defense: 1.5,
};

export interface BotKind { id: string; level: BotLevel; style: BotProfile }

export function botKind(raw: string | null | undefined): BotKind | null {
  if (!raw) return null;
  if (raw === "novice") return { id: raw, level: "novice", style: NOVICE_PROFILE };
  if (raw === "adaptive") return { id: "observe:balanced", level: "observe", style: PROFILES.balanced };
  const [lv, st] = raw.includes(":") ? raw.split(":", 2) : ["normal", raw];
  if (!BOT_LEVELS.some((l) => l.id === lv && l.id !== "novice")) return null;
  if (!(BOT_STYLES as readonly string[]).includes(st)) return null;
  return { id: `${lv}:${st}`, level: lv as BotLevel, style: PROFILES[st] };
}

/** Seat name: the plain style word (新手 / 稳健 / 保守 / 激进 / 均衡); the level shows in the avatar */
export function botKindName(k: BotKind): string {
  return k.style.name;
}

/** Avatar text for a bot seat: L0..L3 by difficulty ("AI" if the id is unknown) */
export function botTag(profile: string | null | undefined): string {
  const k = botKind(profile);
  return k ? `L${BOT_LEVELS.findIndex((l) => l.id === k.level)}` : "AI";
}

/** every selectable kind id, novice first */
export function allBotKinds(): string[] {
  return ["novice", ...BOT_LEVELS.slice(1).flatMap((l) => BOT_STYLES.map((s) => `${l.id}:${s}`))];
}
