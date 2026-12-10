// Six visual directions. Each is a block of CSS variables in styles.css under [data-skin="..."];
// the layout and components are shared, so they can be compared on the real game.
export interface Skin {
  id: string;
  name: string;
  /** swatch for the picker */
  swatch: [string, string, string];
}

export const SKINS: Skin[] = [
  { id: "okx", name: "OKX 终端", swatch: ["#0a0a0a", "#ffffff", "#c96b8e"] },
  { id: "paper", name: "Solarized 纸感", swatch: ["#eee8d5", "#0f5c8c", "#bc2a63"] },
  { id: "poly", name: "Polymarket", swatch: ["#0c0e13", "#3262ff", "#53e67f"] },
  { id: "figgie", name: "Figgie", swatch: ["#804a99", "#373084", "#65c5b2"] },
  { id: "steam", name: "Steam 像素", swatch: ["#13203a", "#f08a2e", "#c0392b"] },
  { id: "felt", name: "经典赌场", swatch: ["#0d3b2c", "#d4af37", "#7a4a2a"] },
  { id: "gg", name: "GG 移动扑克", swatch: ["#121214", "#e5243b", "#20466e"] },
  { id: "mono", name: "Vercel 极简白", swatch: ["#fafafa", "#09090b", "#e4e4e7"] },
  { id: "anth", name: "Anthropic 象牙", swatch: ["#faf9f5", "#141413", "#d97757"] },
  { id: "neon", name: "霓虹赛博", swatch: ["#0b0716", "#00f0ff", "#ff2bd6"] },
  { id: "brutal", name: "新粗野主义", swatch: ["#fff4d6", "#ffd400", "#ff5ca8"] },
  { id: "glass", name: "visionOS 毛玻璃", swatch: ["#1b2448", "#ffffff", "#7c9cff"] },
  { id: "vsc-dark", name: "VS Code 2026 深色", swatch: ["#191a1b", "#121314", "#297aa0"] },
  { id: "vsc-light", name: "VS Code 2026 浅色", swatch: ["#fafafd", "#ffffff", "#0069cc"] },
  { id: "vsc-monokai", name: "VS Code Monokai", swatch: ["#1e1f1c", "#272822", "#a6e22e"] },
  { id: "vsc-solar", name: "VS Code Solarized 深色", swatch: ["#00212b", "#002b36", "#2aa198"] },
];

const KEY = "poker.skin";

export function initialSkin(): string {
  const q = new URLSearchParams(location.search).get("skin");
  if (q && SKINS.some((s) => s.id === q)) return q;
  try {
    const saved = localStorage.getItem(KEY);
    return saved && SKINS.some((s) => s.id === saved) ? saved : "figgie"; // a removed skin falls back
  } catch { return "figgie"; }
}

/** gallery iframes pass ?embed=1: they must not overwrite the user's saved choice */
export const isEmbed = () => new URLSearchParams(location.search).has("embed");

export function applySkin(id: string) {
  document.documentElement.dataset.skin = id;
  if (isEmbed()) return;
  try { localStorage.setItem(KEY, id); } catch { /* private mode */ }
}
