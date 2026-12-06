import { useState } from "react";
import { SKINS, applySkin } from "./skins.ts";

/**
 * /?gallery — every skin running the SAME live session side by side (each iframe is a real client
 * re-using your session token), at phone-portrait, phone-landscape or desktop size.
 */
const SIZES = { port: [390, 760], land: [844, 390], desk: [1280, 760] } as const;

export function Gallery() {
  const [size, setSize] = useState<keyof typeof SIZES>("port");
  const [w, h] = SIZES[size];
  const scale = size === "desk" ? 0.36 : size === "land" ? 0.5 : 0.62;
  return (
    <div className="gallery">
      <header className="gallery-head">
        <div>
          <h1>界面风格</h1>
          
        </div>
        <div className="gallery-sizes">
          {(Object.keys(SIZES) as (keyof typeof SIZES)[]).map((k) => (
            <button key={k} className={`btn btn-sm${k === size ? " is-on" : ""}`} onClick={() => setSize(k)}>
              {k === "port" ? "手机竖屏" : k === "land" ? "手机横屏" : "桌面"}
            </button>
          ))}
          <a className="btn btn-sm" href="/">返回牌桌</a>
        </div>
      </header>
      <div className="gallery-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${Math.round(w * scale) + 16}px, 1fr))` }}>
        {SKINS.map((s, i) => (
          <figure key={s.id} className="gallery-item">
            <div className="gallery-frame" style={{ width: w * scale, height: h * scale }}>
              <iframe title={s.name} src={`/?skin=${s.id}&embed=1`} style={{ width: w, height: h, transform: `scale(${scale})` }} loading="lazy" />
            </div>
            <figcaption>
              <b>{i + 1}. {s.name}</b>
              <button className="btn btn-sm btn-primary" onClick={() => { applySkin(s.id); location.href = "/"; }}>用这套</button>
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
