import { describe, expect, it } from "vitest";
import { EMOTES } from "@poker/core";
import { EMOTE_ART } from "../src/emoteArt.ts";
import { CHAT_BUBBLE, bubbleText } from "../src/Fx.tsx";

describe("chat bubble text", () => {
  it("keeps short lines as they are", () => {
    expect(bubbleText("nh")).toBe("nh");
    expect(bubbleText("一".repeat(CHAT_BUBBLE.maxChars))).toBe("一".repeat(CHAT_BUBBLE.maxChars));
  });
  it("cuts long lines by characters, never splitting an emoji", () => {
    const long = "😂".repeat(CHAT_BUBBLE.maxChars + 5);
    const out = bubbleText(long);
    expect(Array.from(out)).toHaveLength(CHAT_BUBBLE.maxChars + 1);
    expect(out.endsWith("😂…")).toBe(true);
  });
});

describe("picture emotes", () => {
  it("only cover emote ids the server accepts", () => {
    for (const id of Object.keys(EMOTE_ART).map(Number)) expect(EMOTES.some((e) => e.id === id)).toBe(true);
    expect(EMOTE_ART[10]).toMatch(/emotes\/naiwa\.webp$/);
  });
});
