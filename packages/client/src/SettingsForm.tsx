// One settings form for both "create room" and the in-room settings tab. Validated with the same
// function the server uses, so what the form accepts the server accepts.
import { useState } from "react";
import { type BlindLevel, type TableSettings, validateSettings } from "@poker/core";

export const DEFAULT_SETTINGS: TableSettings = {
  sb: 5, bb: 10, startingStack: 1000, actionTimeoutMs: 90_000,
  minBuyIn: 400, maxBuyIn: 2000,
  format: "cash", rebuys: 0,
  blindMode: "fixed", blindLevels: [],
  anteBb: 0, bigBlindCount: 1,
  ritVote: true, muckLosers: false, allowRabbit: true, showEquity: true,
  readyTimeoutMs: 90_000,
};

// presets modelled on the desktop build's defaults (EliminationRule.cs), scaled to our 5/10 base
const TIME_PRESET: BlindLevel[] = [{ at: 0, sb: 5, bb: 10 }, { at: 15, sb: 10, bb: 20 }, { at: 30, sb: 25, bb: 50 }, { at: 45, sb: 50, bb: 100 }];
const PLAYERS_PRESET: BlindLevel[] = [{ at: 10, sb: 5, bb: 10 }, { at: 6, sb: 10, bb: 20 }, { at: 4, sb: 25, bb: 50 }, { at: 2, sb: 50, bb: 100 }];

/** settings code: base64url(JSON), shareable like the desktop build's option code */
export const encodeSettings = (s: TableSettings) => btoa(unescape(encodeURIComponent(JSON.stringify(s)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function decodeSettings(code: string): TableSettings | null {
  try {
    const b = code.trim().replace(/-/g, "+").replace(/_/g, "/");
    const s = JSON.parse(decodeURIComponent(escape(atob(b + "===".slice((b.length + 3) % 4))))) as TableSettings;
    return validateSettings(s) === null ? s : null;
  } catch { return null; }
}

export function SettingsForm({ initial, seats, onSeats, disabled, onChange }: {
  initial: TableSettings; seats?: number; onSeats?: (n: number) => void; disabled?: boolean;
  onChange: (s: TableSettings, error: string | null) => void;
}) {
  const [s, setS] = useState<TableSettings>({ ...DEFAULT_SETTINGS, ...initial });
  const [code, setCode] = useState("");
  const [codeMsg, setCodeMsg] = useState("");
  const update = (patch: Partial<TableSettings>) => {
    const next = { ...s, ...patch };
    setS(next);
    onChange(next, validateSettings(next));
  };
  const num = (k: keyof TableSettings) => (
    <NumField value={Number(s[k] ?? 0)} disabled={disabled} onValue={(x) => update({ [k]: x ?? 0 } as Partial<TableSettings>)} />
  );
  const err = validateSettings(s);
  const levels = s.blindLevels ?? [];
  const setLevel = (i: number, patch: Partial<BlindLevel>) => update({ blindLevels: levels.map((l, k) => (k === i ? { ...l, ...patch } : l)) });

  return (
    <div className="sform">
      <fieldset>
        <legend>基础</legend>
        <div className="form-grid">
          {onSeats && (
            <label>座位数
              <select value={seats} disabled={disabled} onChange={(e) => onSeats(Number(e.target.value))}>
                {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n} 人桌</option>)}
              </select>
            </label>
          )}
          <label>行动时限
            <select value={s.actionTimeoutMs} disabled={disabled} onChange={(e) => update({ actionTimeoutMs: Number(e.target.value) })}>
              {[10, 15, 20, 30, 45, 60, 90, 120, 300].map((x) => <option key={x} value={x * 1000}>{x} 秒</option>)}
            </select>
          </label>
          <label>手间准备
            <select value={s.readyTimeoutMs ?? 0} disabled={disabled} onChange={(e) => update({ readyTimeoutMs: Number(e.target.value) })}>
              {[0, 15, 30, 60, 90, 120].map((x) => <option key={x} value={x * 1000}>{x ? `等全员准备，最多 ${x} 秒` : "不等待"}</option>)}
            </select>
          </label>
          <label>现钱换算（每 1000 筹码 = ? 元，留空不换算）
            <NumField decimals={2} value={s.cashPer1000} placeholder="不换算" disabled={disabled}
              onValue={(x) => update({ cashPer1000: x || undefined })} />
          </label>
          <label>小盲{num("sb")}</label>
          <label>大盲{num("bb")}</label>
          <label>默认买入{num("startingStack")}</label>
          <label>最小买入{num("minBuyIn")}</label>
          <label>最大买入{num("maxBuyIn")}</label>
        </div>
      </fieldset>

      <fieldset>
        <legend>赛制</legend>
        <div className="seg" role="radiogroup">
          {([["cash", "现金局（随时补码）"], ["elimination", "淘汰赛"]] as const).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={s.format === v} className={`seg-btn${s.format === v ? " on" : ""}`} disabled={disabled} onClick={() => update({ format: v })}>{l}</button>
          ))}
        </div>
        {s.format === "elimination" && (
          <div className="form-grid">
            <label>重购次数
              <select value={s.rebuys ?? 0} disabled={disabled} onChange={(e) => update({ rebuys: Number(e.target.value) })}>
                {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 0 ? "不可重购" : `${n} 次`}</option>)}
              </select>
            </label>
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend>涨盲</legend>
        <div className="seg" role="radiogroup">
          {([["fixed", "不涨"], ["time", "按时间"], ["players", "按剩余人数"]] as const).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={s.blindMode === v} className={`seg-btn${s.blindMode === v ? " on" : ""}`} disabled={disabled}
              onClick={() => update({ blindMode: v, blindLevels: v === "fixed" ? [] : v === "time" ? TIME_PRESET : PLAYERS_PRESET })}>{l}</button>
          ))}
        </div>
        {s.blindMode !== "fixed" && (
          <div className="levels">
            <div className="lv-head"><span>{s.blindMode === "time" ? "第几分钟起" : "剩余人数 ≤"}</span><span>小盲</span><span>大盲</span><span /></div>
            {levels.map((l, i) => (
              <div key={i} className="lv-row">
                <NumField value={l.at} disabled={disabled} onValue={(x) => setLevel(i, { at: x ?? 0 })} />
                <NumField value={l.sb} disabled={disabled} onValue={(x) => setLevel(i, { sb: x ?? 0 })} />
                <NumField value={l.bb} disabled={disabled} onValue={(x) => setLevel(i, { bb: x ?? 0 })} />
                <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => update({ blindLevels: levels.filter((_, k) => k !== i) })} aria-label="删除这一档">×</button>
              </div>
            ))}
            <button type="button" className="btn btn-sm" disabled={disabled || levels.length >= 30} onClick={() => {
              const last = levels[levels.length - 1] ?? { at: 0, sb: s.sb, bb: s.bb };
              update({ blindLevels: [...levels, { at: s.blindMode === "time" ? last.at + 15 : Math.max(2, last.at - 2), sb: last.sb * 2, bb: last.bb * 2 }] });
            }}>＋ 加一档</button>
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend>进阶</legend>
        <div className="form-grid">
          <label>大盲前注
            <select value={s.anteBb ?? 0} disabled={disabled} onChange={(e) => update({ anteBb: Number(e.target.value) })}>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>{i === 0 ? "关闭" : `${i} BB`}</option>)}
            </select>
          </label>
          <label>大盲个数
            <select value={s.bigBlindCount ?? 1} disabled={disabled} onChange={(e) => update({ bigBlindCount: Number(e.target.value) })}>
              {Array.from({ length: 11 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
            </select>
          </label>
        </div>
        {([
          ["ritVote", "全下时投票发 1 / 2 / 3 次"],
          ["muckLosers", "摊牌输家自动盖牌"],
          ["allowRabbit", "弃牌赢下后可看剩余公共牌"],
          ["showEquity", "允许牌力 / 胜率提示"],
          ["squid", "鱿鱼模式（附加玩法）"],
        ] as const).map(([k, l]) => (
          <label key={k} className="switch">
            <input type="checkbox" checked={!!s[k]} disabled={disabled} onChange={(e) => update({ [k]: e.target.checked } as Partial<TableSettings>)} />
            <span>{l}</span>
          </label>
        ))}
      </fieldset>

      {s.squid && (
        <fieldset>
          <legend>鱿鱼模式</legend>
          <div className="form-grid">
            <label>每只鱿鱼单价（持有 3/5/7 只时翻倍）<NumField value={s.squidBase ?? s.bb} disabled={disabled}
              onValue={(x) => update({ squidBase: Math.max(1, x ?? 1) })} /></label>
          </div>
          <p className="kicker">每轮鱿鱼数 = 参与人数 + 3；主池唯一赢家拿走挂着的鱿鱼；只剩一人没有鱿鱼（或发完）时，持有者向没有鱿鱼的人按 持有数 × 单价 收取筹码。</p>
        </fieldset>
      )}

      <fieldset>
        <legend>设置码</legend>
        <div className="row-gap">
          <button type="button" className="btn btn-sm" onClick={() => { const c = encodeSettings(s); setCode(c); navigator.clipboard?.writeText(c); setCodeMsg("已复制设置码"); }}>导出并复制</button>
          <input className="code-input mono" placeholder="粘贴设置码" value={code} onChange={(e) => setCode(e.target.value)} disabled={disabled} />
          <button type="button" className="btn btn-sm" disabled={disabled || !code.trim()} onClick={() => {
            const d = decodeSettings(code);
            if (!d) { setCodeMsg("设置码无效"); return; }
            const next = { ...DEFAULT_SETTINGS, ...d };
            setS(next); onChange(next, null); setCodeMsg("已导入");
          }}>导入</button>
        </div>
        {codeMsg && <p className="kicker">{codeMsg}</p>}
      </fieldset>
      {err && <p className="error small">{err}</p>}
    </div>
  );
}

/**
 * A number box you can actually edit: while focused it shows exactly what you typed (empty included),
 * so deleting and retyping works; the value is passed up as you type, the text is tidied on blur.
 * (A controlled <input type="number"> bound to the parsed value snaps an emptied box back to 0.)
 */
function NumField({ value, onValue, disabled, decimals = 0, placeholder }: {
  value: number | undefined; onValue: (x: number | undefined) => void; disabled?: boolean; decimals?: number; placeholder?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value === undefined || value === null || (decimals > 0 && !value) ? "" : String(value));
  return (
    <input className="num" type="text" inputMode={decimals ? "decimal" : "numeric"} value={shown} placeholder={placeholder} disabled={disabled}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        let t = e.target.value.replace(decimals ? /[^\d.]/g : /\D/g, "");
        if (decimals) { const [a, ...rest] = t.split("."); t = rest.length ? a + "." + rest.join("").slice(0, decimals) : a; }
        setDraft(t);
        if (t === "" || t === ".") { onValue(undefined); return; }
        const x = Number(t);
        if (Number.isFinite(x)) onValue(decimals ? Math.round(x * 10 ** decimals) / 10 ** decimals : Math.round(x));
      }}
      onBlur={() => setDraft(null)} />
  );
}
