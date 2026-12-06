// Emotes + thrown props, animated with the Web Animations API (no React re-renders per frame).
// Motion follows the desktop build: fly 650ms ease-in-out with a -720° spin, pop-in, impact squash,
// target nameplate shake; emote bubbles stay 2.5s.
import { useEffect, useRef, useState } from "react";
import { EMOTES, FX_TIMING, PROPS, type ServerMsg } from "@poker/core";
import type { Connection } from "./net.ts";
import { fxSfx } from "./sound.ts";

type FxMsg = Extract<ServerMsg, { t: "fx" }>;
const glyph = (list: { id: number; glyph: string }[], id: number) => list.find((x) => x.id === id)?.glyph ?? "❔";
const reduceMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Overlay inside .felt; finds seats by [data-seat] and animates between their avatars. */
export function FxLayer({ conn, feltRef }: { conn: Connection; feltRef: React.RefObject<HTMLDivElement | null> }) {
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const centre = (seat: number) => {
      const felt = feltRef.current;
      const el = felt?.querySelector<HTMLElement>(`[data-seat="${seat}"] .avatar`) ?? felt?.querySelector<HTMLElement>(`[data-seat="${seat}"]`);
      if (!felt || !el) return null;
      const f = felt.getBoundingClientRect(); const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2 - f.left, y: r.top + r.height / 2 - f.top, size: Math.max(28, Math.min(56, r.width * 1.3)) };
    };
    const spawn = (text: string, x: number, y: number, size: number, cls: string) => {
      const n = document.createElement("span");
      n.className = `fx-glyph ${cls}`;
      n.textContent = text;
      n.style.cssText = `left:${x}px;top:${y}px;font-size:${size}px`;
      layer.current?.appendChild(n);
      return n;
    };
    const shake = (seat: number) => {
      const plate = feltRef.current?.querySelector<HTMLElement>(`[data-seat="${seat}"] .plate`);
      plate?.animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-5px) rotate(-1.5deg)" }, { transform: "translateX(5px) rotate(1.5deg)" },
          { transform: "translateX(-3px)" }, { transform: "translateX(2px)" }, { transform: "translateX(0)" }],
        { duration: FX_TIMING.shakeMs, easing: "ease-out" },
      );
    };

    const onFx = (m: FxMsg) => {
      if (m.kind === "emote") {
        const p = centre(m.from); if (!p) return;
        // above the seat, unless that would leave the felt (top seats: the top bar would cover it) -> below
        const size = p.size * 1.15;
        const above = p.y - p.size * 1.25;
        const y = above - size * 0.6 < 0 ? p.y + p.size * 1.25 : above;
        const n = spawn(glyph(EMOTES, m.id), p.x, y, size, "emote");
        fxSfx.emote(m.id);
        const { bubbleMs, bubbleInOutMs } = FX_TIMING;
        const total = bubbleMs + 2 * bubbleInOutMs;
        n.animate(
          [{ transform: "translate(-50%,-50%) scale(0)", opacity: 0 },
            { transform: "translate(-50%,-50%) scale(1.15)", opacity: 1, offset: bubbleInOutMs / total * 0.7 },
            { transform: "translate(-50%,-50%) scale(1)", opacity: 1, offset: bubbleInOutMs / total },
            { transform: "translate(-50%,-60%) scale(1)", opacity: 1, offset: 1 - bubbleInOutMs / total },
            { transform: "translate(-50%,-70%) scale(0)", opacity: 0 }],
          { duration: reduceMotion() ? 1200 : total, easing: "ease-out" },
        ).onfinish = () => n.remove();
        return;
      }
      const a = centre(m.from); const b = centre(m.to);
      if (!a || !b) return;
      const n = spawn(glyph(PROPS, m.id), a.x, a.y, a.size, "prop");
      fxSfx.toss(m.id);
      const dx = b.x - a.x; const dy = b.y - a.y;
      // gentle arc: lift the midpoint perpendicular-ish (upwards) proportional to distance
      const lift = -Math.min(120, Math.hypot(dx, dy) * 0.25);
      const fly = n.animate(
        [{ transform: "translate(-50%,-50%) translate(0,0) rotate(0) scale(0.2)" },
          { transform: `translate(-50%,-50%) translate(${dx * 0.12}px,${dy * 0.12 + lift * 0.4}px) rotate(-90deg) scale(1)`, offset: 0.16 },
          { transform: `translate(-50%,-50%) translate(${dx * 0.5}px,${dy * 0.5 + lift}px) rotate(-360deg) scale(1)`, offset: 0.55 },
          { transform: `translate(-50%,-50%) translate(${dx}px,${dy}px) rotate(-720deg) scale(1)` }],
        { duration: reduceMotion() ? 200 : FX_TIMING.flyMs, easing: "cubic-bezier(.45,0,.55,1)", fill: "forwards" },
      );
      fly.onfinish = () => {
        fxSfx.hit(m.id);
        shake(m.to);
        const hit = n.animate(
          [{ transform: `translate(-50%,-50%) translate(${dx}px,${dy}px) scale(1)`, opacity: 1 },
            { transform: `translate(-50%,-50%) translate(${dx}px,${dy}px) scale(1.35)`, opacity: 1, offset: 0.3 },
            { transform: `translate(-50%,-50%) translate(${dx}px,${dy}px) scale(0.65)`, opacity: 0 }],
          { duration: FX_TIMING.impactMs + 100, easing: "ease-in" },
        );
        hit.onfinish = () => n.remove();
      };
    };
    conn.fxListeners.add(onFx);
    return () => { conn.fxListeners.delete(onFx); };
  }, [conn, feltRef]);
  return <div className="fx-layer" ref={layer} aria-hidden />;
}

/**
 * Prop picker for a target seat. Tap = one throw; press-and-hold = continuous throws (combo counter).
 * The server rate-limits (token bucket), so holding never floods the room.
 */
export function PropMenu({ conn, target, name }: { conn: Connection; target: number; name: string; onClose?: () => void }) {
  const [combo, setCombo] = useState<{ id: number; n: number } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => { if (timer.current) clearInterval(timer.current); timer.current = null; };
  useEffect(() => stop, []);
  const fire = (id: number) => {
    conn.send({ t: "throw", target, id });
    setCombo((c) => (c && c.id === id ? { id, n: c.n + 1 } : { id, n: 1 }));
  };
  return (
    <div className="prop-menu" role="dialog" aria-label={`向 ${name} 扔道具`} onPointerLeave={stop}>
      {combo && combo.n > 1 && <b className="combo num" aria-live="polite">×{combo.n}</b>}
      <div className="prop-grid">
        {PROPS.map((p) => (
          <button key={p.id} className="prop-btn" title={`${p.name}（长按连发）`} aria-label={p.name}
            onPointerDown={(e) => {
              stop();
              fire(p.id);
              timer.current = setInterval(() => fire(p.id), 140);
              // capture so the hold survives small finger drift; can throw for synthetic/lost pointers
              try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* keep firing anyway */ }
            }}
            onPointerUp={stop} onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}>
            <span className="g" aria-hidden="true">{p.glyph}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function EmoteMenu({ conn, onClose }: { conn: Connection; onClose: () => void }) {
  return (
    <div className="emote-menu" role="dialog" aria-label="发送表情">
      {EMOTES.map((e) => (
        <button key={e.id} className="emote-btn" title={e.name} aria-label={e.name} onClick={() => { conn.send({ t: "emote", id: e.id }); onClose(); }}>{e.glyph}</button>
      ))}
    </div>
  );
}

