// Hybrid sound engine: CC0 real recordings (lazy-fetched & decoded after first user gesture)
// blended with physical modeling synthesis (modal marimba, Karplus-Strong harp, Rosenberg
// glottal formants). Every sound passes through a warm master chain (high-shelf attenuation,
// low-pass, short felt-room convolution reverb, soft limiter). Public exports are unchanged.

let ctx: AudioContext | null = null;
let muted = (() => { try { return localStorage.getItem("poker.mute") === "1"; } catch { return false; } })();

export const isMuted = () => muted;
export function setMuted(m: boolean) {
  muted = m;
  try { localStorage.setItem("poker.mute", m ? "1" : "0"); } catch { /* ignore */ }
}

/** per-device on/off for each kind of sound, under the global mute */
export type SoundGroup = "game" | "emote" | "prop";
const GROUP_KEY: Record<SoundGroup, string> = { game: "poker.snd.game", emote: "poker.snd.emote", prop: "poker.snd.prop" };
const readKV = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
// the old single emote+prop switch seeds both new ones
const legacyFx = readKV("poker.fxsound");
const groupOn: Record<SoundGroup, boolean> = {
  game: readKV(GROUP_KEY.game) !== "0",
  emote: (readKV(GROUP_KEY.emote) ?? legacyFx) !== "0",
  prop: (readKV(GROUP_KEY.prop) ?? legacyFx) !== "0",
};
export const isSoundOn = (g: SoundGroup) => groupOn[g];
export function setSoundOn(g: SoundGroup, on: boolean) {
  groupOn[g] = on;
  try { localStorage.setItem(GROUP_KEY[g], on ? "1" : "0"); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- CC0 sample registry & lazy loader
const SAMPLE_NAMES = [
  "chip_1", "chip_2", "chip_3",
  "win_chips_1", "win_chips_2",
  "card_1", "card_2", "card_3",
  "fold_1", "fold_2",
  "check_1", "check_2", "check_3",
  "toss_1", "toss_2", "toss_3",
  "fuse_1", "fuse_2",
  "tomato_1", "tomato_2",
  "egg_1", "egg_2",
  "rose_1", "rose_2",
  "cheers_1", "cheers_2",
  "bomb_1", "bomb_2",
  "applause_1", "applause_2",
  "kiss_1", "kiss_2",
  "poop_1", "poop_2", "poop_3",
  "coins_1", "coins_2", "coins_3",
  "naiwa_1", // 奶蛙笑 meme clip (not CC0): 1.5s cut from the original Bilibili video
] as const;

type SampleName = (typeof SAMPLE_NAMES)[number];

interface DecodedSample { buf: AudioBuffer; offset: number }

const rawCache = new Map<string, ArrayBuffer>();
const decodedCache = new Map<string, DecodedSample>();
const decoding = new Set<string>();
const lastPick: Record<string, number> = {};
let fetchStarted = false;
let gestureHooked = false;

function baseUrl(): string {
  try {
    const env = (import.meta as unknown as { env?: { BASE_URL?: string } }).env;
    return env?.BASE_URL ?? "/";
  } catch { return "/"; }
}

/** Detect encoder priming silence at buffer start so sample attacks trigger without delay. */
function trimOffset(buf: AudioBuffer): number {
  try {
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) {
      if (Math.abs(ch[i]) > 0.006) return Math.max(0, i - 24) / buf.sampleRate;
    }
  } catch { /* ignore */ }
  return 0;
}

const isClosed = (a: AudioContext) => (a.state as string) === "closed";

async function decodeOne(a: AudioContext, name: string, raw: ArrayBuffer): Promise<void> {
  if (decodedCache.has(name) || decoding.has(name) || isClosed(a)) return;
  decoding.add(name);
  try {
    const copy = raw.slice(0);
    const buf = await new Promise<AudioBuffer>((resolve, reject) => {
      const p = a.decodeAudioData(copy, resolve, reject);
      if (p && typeof p.then === "function") p.then(resolve, reject);
    });
    if (a === graphCtx && !isClosed(a)) {
      decodedCache.set(name, { buf, offset: trimOffset(buf) });
    }
  } catch { /* silent fallback */ } finally {
    decoding.delete(name);
  }
}

function decodePending(a: AudioContext) {
  if (isClosed(a) || rawCache.size === 0) return;
  for (const [name, raw] of rawCache) {
    if (!decodedCache.has(name) && !decoding.has(name)) void decodeOne(a, name, raw);
  }
}

function startPreload() {
  if (fetchStarted || typeof window === "undefined" || typeof fetch !== "function") return;
  fetchStarted = true;
  const prefix = `${baseUrl().replace(/\/?$/, "/")}sfx/`;
  for (const name of SAMPLE_NAMES) {
    void fetch(`${prefix}${name}.mp3`)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((ab) => {
        if (!ab) return;
        rawCache.set(name, ab);
        if (ctx && !isClosed(ctx) && !muted) decodePending(ctx);
      })
      .catch(() => { /* silent fallback */ });
  }
}

function hookBrowserInit() {
  if (gestureHooked || typeof window === "undefined") return;
  gestureHooked = true;
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(startPreload, { timeout: 1500 });
  else setTimeout(startPreload, 500);

  const onGesture = () => {
    startPreload();
    if (!muted) {
      const a = ac();
      if (a) decodePending(a);
    }
  };
  window.addEventListener("pointerdown", onGesture, { once: true, passive: true });
  window.addEventListener("touchstart", onGesture, { once: true, passive: true });
  window.addEventListener("keydown", onGesture, { once: true, passive: true });
}
hookBrowserInit();

// ---------------------------------------------------------------- AudioContext & Master Bus
let graphCtx: AudioContext | null = null;
let gameBus: GainNode | null = null;
let fxBus: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let glottalWave: PeriodicWave | null = null;

function softClipCurve(drive = 1.15, ceiling = 0.94): Float32Array<ArrayBuffer> {
  const n = 1025;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i / 512) - 1;
    curve[i] = ceiling * Math.tanh(x * drive) / norm;
  }
  return curve;
}

/** Synthesize a 0.42s stereo impulse response for a warm felt/wood card room. */
function buildRoomIR(a: AudioContext): AudioBuffer {
  const dur = 0.42;
  const len = Math.max(1, Math.ceil(a.sampleRate * dur));
  const ir = a.createBuffer(2, len, a.sampleRate);
  const early: [number, number][] = [[0.0075, 0.42], [0.0142, 0.28], [0.0228, 0.19], [0.0335, 0.12]];
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (const [sec, amp] of early) {
      const idx = Math.min(len - 1, Math.round((sec + (ch ? 0.0014 : 0)) * a.sampleRate));
      d[idx] += amp * (ch === 0 ? 1 : -0.92);
    }
    let lp = 0;
    const alpha = Math.exp((-2 * Math.PI * 3000) / a.sampleRate);
    for (let i = Math.round(0.012 * a.sampleRate); i < len; i++) {
      const t = i / a.sampleRate;
      const white = Math.random() * 2 - 1;
      lp = alpha * lp + (1 - alpha) * white;
      d[i] += lp * 0.18 * Math.exp(-t / 0.085);
    }
  }
  return ir;
}

/** Build a Rosenberg glottal derivative PeriodicWave (warm natural vocal harmonics). */
function getGlottalWave(a: AudioContext): PeriodicWave | null {
  if (glottalWave) return glottalWave;
  if (typeof a.createPeriodicWave !== "function") return null;
  const M = 256;
  const H = 36;
  const tp = 0.40;
  const tn = 0.20;
  const tc = tp + tn;
  const sig = new Float32Array(M);
  for (let i = 0; i < M; i++) {
    const u = i / M;
    if (u <= tp) sig[i] = (Math.PI / (2 * tp)) * Math.sin((Math.PI * u) / tp);
    else if (u <= tc) sig[i] = -(Math.PI / (2 * tn)) * Math.sin((Math.PI * (u - tp)) / (2 * tn));
  }
  const real = new Float32Array(H + 1);
  const imag = new Float32Array(H + 1);
  for (let k = 1; k <= H; k++) {
    let re = 0; let im = 0;
    for (let i = 0; i < M; i++) {
      const ph = (2 * Math.PI * k * i) / M;
      re += sig[i] * Math.cos(ph);
      im -= sig[i] * Math.sin(ph);
    }
    const tilt = 1 / Math.pow(1 + (k / 13) ** 2, 0.35);
    real[k] = (2 * re / M) * tilt;
    imag[k] = (2 * im / M) * tilt;
  }
  glottalWave = a.createPeriodicWave(real, imag, { disableNormalization: false });
  return glottalWave;
}

function ensureGraph(a: AudioContext) {
  if (graphCtx === a && gameBus && fxBus) return;
  graphCtx = a;
  decodedCache.clear();
  decoding.clear();
  noiseBuf = null;
  glottalWave = null;

  const masterIn = a.createGain();
  masterIn.gain.value = 1.0;

  const hp = a.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 38;

  const hs = a.createBiquadFilter();
  hs.type = "highshelf";
  hs.frequency.value = 4200;
  hs.gain.value = -5.5;

  const lp = a.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 8800;
  lp.Q.value = 0.707;

  const dry = a.createGain();
  dry.gain.value = 0.92;

  const outClip = a.createWaveShaper();
  outClip.curve = softClipCurve(1.15, 0.95);

  masterIn.connect(hp).connect(hs).connect(lp);
  lp.connect(dry).connect(outClip).connect(a.destination);

  if (typeof a.createConvolver === "function") {
    const conv = a.createConvolver();
    conv.buffer = buildRoomIR(a);
    const wet = a.createGain();
    wet.gain.value = 0.16;
    lp.connect(conv).connect(wet).connect(outClip);
  }

  gameBus = a.createGain();
  gameBus.gain.value = 1.0;
  gameBus.connect(masterIn);

  const comp = a.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value = 12;
  comp.ratio.value = 8;
  comp.attack.value = 0.003;
  comp.release.value = 0.18;

  const fxClip = a.createWaveShaper();
  fxClip.curve = softClipCurve(1.2, 0.90);

  fxBus = a.createGain();
  fxBus.gain.value = 0.68; // keeps emote/prop volume slightly softer than game alerts
  fxBus.connect(comp).connect(fxClip).connect(masterIn);

  startPreload();
  decodePending(a);
}

function ac(): AudioContext | null {
  if (muted) return null;
  try {
    if (ctx && isClosed(ctx)) ctx = null;
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    ensureGraph(ctx);
    return ctx;
  } catch { return null; }
}

// ---------------------------------------------------------------- Scheduling & Synthesis Primitives
const MAX_VOICES = 8;
const live: number[] = [];

interface S { a: AudioContext; out: AudioNode; t0: number; p: number; g: number }

function playFx(group: SoundGroup, dur: number, build: (s: S) => void, level = 1) {
  if (!groupOn[group]) return;
  const a = ac();
  if (!a || !fxBus) return;
  const now = a.currentTime;
  for (let i = live.length - 1; i >= 0; i--) if (live[i] <= now) live.splice(i, 1);
  if (live.length >= MAX_VOICES) return;
  const density = 1 / Math.sqrt(1 + live.length * 0.45);
  const s: S = {
    a, out: fxBus, t0: now + 0.005,
    p: 0.935 + Math.random() * 0.13,
    g: (0.90 + Math.random() * 0.16) * density * level,
  };
  live.push(now + dur);
  build(s);
}

function playGame(build: (s: S) => void, pitchJitter = 0.08, gainJitter = 0.12) {
  if (!groupOn.game) return;
  const a = ac();
  if (!a || !gameBus) return;
  const s: S = {
    a, out: gameBus, t0: a.currentTime + 0.004,
    p: 1 - pitchJitter * 0.5 + Math.random() * pitchJitter,
    g: 1 - gainJitter * 0.5 + Math.random() * gainJitter,
  };
  build(s);
}

function env(s: S, t: number, attack: number, dur: number, peak: number, dst?: AudioNode) {
  const g = s.a.createGain();
  const atk = Math.max(0.003, Math.min(attack, dur * 0.85));
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * s.g), t + atk);
  g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(atk + 0.002, dur));
  g.connect(dst ?? s.out);
  return g;
}

function pickVariant(group: string, keys: readonly SampleName[]): SampleName {
  if (keys.length === 1) return keys[0];
  let idx = Math.floor(Math.random() * keys.length);
  if (lastPick[group] === idx) idx = (idx + 1 + Math.floor(Math.random() * (keys.length - 1))) % keys.length;
  lastPick[group] = idx;
  return keys[idx];
}

function sample(
  s: S,
  group: string,
  keys: readonly SampleName[],
  opts?: { at?: number; gain?: number; rate?: number; maxDur?: number; lp?: number; hp?: number },
): boolean {
  const chosen = pickVariant(group, keys);
  const entry = decodedCache.get(chosen)
    ?? keys.map((k) => decodedCache.get(k)).find((x): x is DecodedSample => !!x);
  if (!entry) return false;
  const { a } = s;
  const t = s.t0 + (opts?.at ?? 0);
  const src = a.createBufferSource();
  src.buffer = entry.buf;
  src.playbackRate.value = (opts?.rate ?? 1) * s.p;
  const playDur = Math.max(0.03, Math.min(opts?.maxDur ?? entry.buf.duration, entry.buf.duration - entry.offset));
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, (opts?.gain ?? 0.8) * s.g), t + 0.003);
  if (opts?.maxDur && opts.maxDur < entry.buf.duration - entry.offset) {
    g.gain.setValueAtTime(Math.max(0.0002, (opts?.gain ?? 0.8) * s.g), t + Math.max(0.006, playDur - 0.025));
    g.gain.exponentialRampToValueAtTime(0.0001, t + playDur);
  }
  let head: AudioNode = src;
  if (opts?.hp) {
    const f = a.createBiquadFilter(); f.type = "highpass"; f.frequency.value = opts.hp;
    head.connect(f); head = f;
  }
  if (opts?.lp) {
    const f = a.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = opts.lp;
    head.connect(f); head = f;
  }
  head.connect(g).connect(s.out);
  src.start(t, entry.offset, playDur + 0.01);
  return true;
}

interface OscOpts {
  f: number; to?: number; at?: number; dur: number;
  type?: Exclude<OscillatorType, "square">; gain: number; attack?: number;
  vib?: [number, number]; lp?: number; hp?: number; glottal?: boolean;
}

function osc(s: S, o: OscOpts, dst?: AudioNode) {
  const { a } = s;
  const t = s.t0 + (o.at ?? 0);
  const end = t + o.dur + 0.04;
  const n = a.createOscillator();
  const wave = o.glottal ? getGlottalWave(a) : null;
  if (wave) n.setPeriodicWave(wave);
  else n.type = o.type ?? "sine";
  n.frequency.setValueAtTime(o.f * s.p, t);
  if (o.to) n.frequency.exponentialRampToValueAtTime(Math.max(20, o.to * s.p), t + o.dur);
  if (o.vib) {
    const l = a.createOscillator(); const d = a.createGain();
    l.frequency.value = o.vib[0]; d.gain.value = o.vib[1] * s.p;
    l.connect(d).connect(n.frequency); l.start(t); l.stop(end);
  }
  const g = env(s, t, o.attack ?? 0.005, o.dur, o.gain, dst);
  let head: AudioNode = n;
  if (o.hp) {
    const f = a.createBiquadFilter(); f.type = "highpass"; f.frequency.value = o.hp;
    head.connect(f); head = f;
  }
  if (o.lp || o.type === "sawtooth") {
    const f = a.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = o.lp ?? 1400;
    head.connect(f); head = f;
  }
  head.connect(g);
  n.start(t); n.stop(end);
}

interface HissOpts {
  at?: number; dur: number; gain: number; attack?: number;
  type?: BiquadFilterType; f: number; to?: number; q?: number; lp?: number;
}

function ensureNoiseBuf(a: AudioContext): AudioBuffer {
  if (!noiseBuf || noiseBuf.sampleRate !== a.sampleRate) {
    noiseBuf = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

function hiss(s: S, o: HissOpts, dst?: AudioNode) {
  const { a } = s;
  const t = s.t0 + (o.at ?? 0);
  const src = a.createBufferSource();
  src.buffer = ensureNoiseBuf(a);
  src.loop = true;
  const f = a.createBiquadFilter();
  f.type = o.type ?? "bandpass";
  f.Q.value = o.q ?? 1.0;
  f.frequency.setValueAtTime(o.f * s.p, t);
  if (o.to) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.to * s.p), t + o.dur);
  let head: AudioNode = f;
  src.connect(f);
  if (o.lp) {
    const f2 = a.createBiquadFilter(); f2.type = "lowpass"; f2.frequency.value = o.lp;
    head.connect(f2); head = f2;
  }
  head.connect(env(s, t, o.attack ?? 0.005, o.dur, o.gain, dst));
  src.start(t, Math.random() * 0.45);
  src.stop(t + o.dur + 0.04);
}

/** Modal bar / wood percussion synthesis (Marimba, woodblock) — warm decaying sine partials. */
function modalBar(
  s: S,
  f0: number,
  at: number,
  dur: number,
  gain: number,
  modes: readonly [number, number, number][],
) {
  for (const [ratio, relAmp, relDur] of modes) {
    osc(s, { f: f0 * ratio, at, dur: dur * relDur, gain: gain * relAmp, attack: 0.004 });
  }
  // Soft yarn/wood mallet transient
  hiss(s, { at, dur: 0.018, gain: gain * 0.22, f: Math.min(2400, f0 * 3.2), q: 1.8, attack: 0.003 });
}

/** Karplus-Strong waveguide plucked string buffer (harp / nylon guitar). */
function buildKarplusBuffer(a: AudioContext, freq: number, dur: number, damp = 0.9955): AudioBuffer {
  const sr = a.sampleRate;
  const len = Math.max(64, Math.ceil(sr * dur));
  const buf = a.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  const period = Math.max(2, Math.round(sr / Math.max(40, freq)));

  // Lowpass-smoothed noise burst excites the waveguide
  let prev = 0;
  for (let i = 0; i < period; i++) {
    const raw = Math.random() * 2 - 1;
    prev = 0.55 * prev + 0.45 * raw;
    d[i] = prev;
  }
  for (let i = period; i < len; i++) {
    d[i] = damp * 0.5 * (d[i - period] + d[i - period - 1 >= 0 ? i - period - 1 : i - period]);
  }
  // Normalize and enforce smooth 3 ms attack + fade out
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const aVal = Math.abs(d[i]);
    if (aVal > peak) peak = aVal;
  }
  const scale = peak > 1e-5 ? 0.8 / peak : 1;
  const atkSamples = Math.min(len, Math.max(1, Math.round(sr * 0.003)));
  const relSamples = Math.min(len, Math.max(1, Math.round(sr * 0.04)));
  for (let i = 0; i < len; i++) {
    let envVal = 1;
    if (i < atkSamples) envVal = i / atkSamples;
    else if (i > len - relSamples) envVal = (len - i) / relSamples;
    d[i] = d[i] * scale * envVal;
  }
  return buf;
}

function pluck(s: S, freq: number, at: number, dur: number, gain: number, damp = 0.9955) {
  const { a } = s;
  const t = s.t0 + at;
  const src = a.createBufferSource();
  src.buffer = buildKarplusBuffer(a, freq * s.p, dur, damp);
  const g = a.createGain();
  g.gain.value = gain * s.g;
  src.connect(g).connect(s.out);
  src.start(t);
}

/** 3-band parallel vocal formant resonator driven by Rosenberg glottal pulse + soft breath. */
function formantVoice(
  s: S,
  opts: {
    at?: number; dur: number; f0: number; f0To?: number; gain: number; attack?: number;
    vib?: [number, number]; breath?: number;
    formants: [number, number, number]; formantsTo?: [number, number, number];
  },
) {
  const { a } = s;
  const t = s.t0 + (opts.at ?? 0);
  const end = t + opts.dur + 0.04;
  const outEnv = env(s, t, opts.attack ?? 0.015, opts.dur, opts.gain);

  const src = a.createOscillator();
  const wave = getGlottalWave(a);
  if (wave) src.setPeriodicWave(wave);
  else src.type = "triangle";
  src.frequency.setValueAtTime(opts.f0 * s.p, t);
  if (opts.f0To) src.frequency.exponentialRampToValueAtTime(Math.max(40, opts.f0To * s.p), t + opts.dur);
  if (opts.vib) {
    const l = a.createOscillator(); const d = a.createGain();
    l.frequency.value = opts.vib[0]; d.gain.value = opts.vib[1] * s.p;
    l.connect(d).connect(src.frequency); l.start(t); l.stop(end);
  }

  const bandGains = [1.0, 0.55, 0.22];
  const bandQs = [5.5, 7.5, 9.0];
  for (let i = 0; i < 3; i++) {
    const bp = a.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = bandQs[i];
    bp.frequency.setValueAtTime(opts.formants[i], t);
    if (opts.formantsTo) bp.frequency.exponentialRampToValueAtTime(opts.formantsTo[i], t + opts.dur);
    const bg = a.createGain();
    bg.gain.value = bandGains[i];
    src.connect(bp).connect(bg).connect(outEnv);
  }
  src.start(t); src.stop(end);

  if (opts.breath && opts.breath > 0) {
    hiss(s, {
      at: opts.at ?? 0, dur: Math.min(0.08, opts.dur * 0.45),
      gain: opts.gain * opts.breath, f: opts.formants[1], q: 1.2, attack: 0.008, lp: 3200,
    });
  }
}

// ---------------------------------------------------------------- Prop impacts (0..8)
const PROP_HIT: ((s: S) => void)[] = [
  // 0 🍅 番茄: real juicy melon slap + pulp rip + splash foley (<= 0.4s)
  (s) => {
    if (sample(s, "tomato", ["tomato_1", "tomato_2"], { gain: 0.94 })) return;
    hiss(s, { f: 760, to: 230, dur: 0.26, gain: 0.22, type: "lowpass", q: 1.2, attack: 0.005 });
  },
  // 1 🥚 鸡蛋: real shell crack + egg white slime foley (<= 0.4s)
  (s) => {
    if (sample(s, "egg", ["egg_1", "egg_2"], { gain: 0.95 })) return;
    hiss(s, { f: 1750, dur: 0.03, gain: 0.20, q: 2.0, attack: 0.003, lp: 4200 });
    hiss(s, { type: "lowpass", f: 780, to: 200, at: 0.05, dur: 0.25, gain: 0.16, attack: 0.005 });
  },
  // 2 🌹 玫瑰: real acoustic pluck arpeggio + flourish (<= 0.8s)
  (s) => {
    if (sample(s, "rose", ["rose_1", "rose_2"], { gain: 0.72 })) return;
    [196.0, 246.94, 293.66, 369.99, 440.0].forEach((f, i) => pluck(s, f, i * 0.062, 0.48, 0.14, 0.996));
  },
  // 3 🍺 干杯: real intact glass clink + beer slosh & fizz (<= 0.8s)
  (s) => {
    if (sample(s, "cheers", ["cheers_1", "cheers_2"], { gain: 0.85 })) return;
    osc(s, { f: 1480, dur: 0.36, gain: 0.05, attack: 0.004 });
    osc(s, { f: 1487, dur: 0.36, gain: 0.045, attack: 0.004 });
  },
  // 4 💣 炸弹: real explosion + cannon blast + sub punch (<= 1.0s)
  (s) => {
    if (sample(s, "bomb", ["bomb_1", "bomb_2"], { gain: 0.82 })) return;
    osc(s, { f: 96, to: 32, dur: 0.68, gain: 0.42, attack: 0.004 });
    hiss(s, { type: "lowpass", f: 700, to: 110, dur: 0.85, gain: 0.4, q: 0.6, attack: 0.005 });
  },
  // 5 👏 鼓掌: real small-group applause recording (<= 0.7s)
  (s) => {
    if (sample(s, "applause", ["applause_1", "applause_2"], { gain: 0.85 })) return;
    hiss(s, { f: 1150, dur: 0.12, gain: 0.18, q: 1.0, attack: 0.005, lp: 4200 });
  },
  // 6 💋 飞吻: real airy kiss + crisp lip pop (<= 0.25s)
  (s) => {
    if (sample(s, "kiss", ["kiss_1", "kiss_2"], { gain: 0.82 })) return;
    formantVoice(s, {
      f0: 290, f0To: 420, dur: 0.11, gain: 0.20, attack: 0.010,
      formants: [320, 920, 2200], formantsTo: [680, 1220, 2400], breath: 0.2,
    });
  },
  // 7 💩 稀屎: wet sputter burst + sloppy mud/goosh splatter + watery drips (<= 0.5s)
  (s) => {
    if (sample(s, "poop", ["poop_1", "poop_2", "poop_3"], { gain: 0.96 })) return;
    hiss(s, { type: "lowpass", f: 1100, to: 180, dur: 0.35, gain: 0.22, q: 1.5, attack: 0.005 });
  },
  // 8 🪙 打赏: real coin drop, bounce & stack recordings (<= 0.65s)
  (s) => {
    if (sample(s, "coins", ["coins_1", "coins_2", "coins_3"], { gain: 0.88 })) return;
    modalBar(s, 1850, 0, 0.18, 0.12, [[1, 1, 1], [1.58, 0.5, 0.6]]);
  },
];
const PROP_HIT_DUR = [0.36, 0.36, 0.70, 0.72, 0.95, 0.66, 0.22, 0.48, 0.62];

// ---------------------------------------------------------------- Emotes (0..10)
const EMOTE: ((s: S) => void)[] = [
  // 0 😂 大笑: warm chest-voice "ha-ha-ha-ha" via Rosenberg /a/ formants (<= 0.6s)
  (s) => {
    const pitches = [215, 200, 188, 174];
    pitches.forEach((f0, i) => {
      formantVoice(s, {
        at: i * 0.115, dur: 0.095, f0, f0To: f0 * 0.86, gain: 0.24, attack: 0.008,
        formants: [720, 1120, 2350], breath: 0.42,
      });
    });
  },
  // 1 😎 淡定: relaxed sigh out + subtle chill hum (<= 0.8s)
  (s) => {
    hiss(s, { f: 560, to: 340, dur: 0.62, gain: 0.12, q: 1.0, attack: 0.06, lp: 2200 });
    formantVoice(s, {
      at: 0.04, dur: 0.56, f0: 146, f0To: 118, gain: 0.15, attack: 0.05,
      formants: [460, 1280, 2200], breath: 0.15,
    });
  },
  // 2 🤔 思考: closed-mouth rising nasal "hmm↗" (<= 0.8s)
  (s) => {
    formantVoice(s, {
      dur: 0.68, f0: 138, f0To: 186, gain: 0.20, attack: 0.06, vib: [4.5, 3],
      formants: [280, 920, 2000], formantsTo: [320, 1020, 2100],
    });
  },
  // 3 😭 大哭: mid-register wail "wu~wa~" with natural vibrato (<= 1.0s)
  (s) => {
    formantVoice(s, {
      dur: 0.38, f0: 305, f0To: 258, gain: 0.20, attack: 0.025, vib: [5.8, 10],
      formants: [320, 820, 2100],
    });
    formantVoice(s, {
      at: 0.40, dur: 0.52, f0: 325, f0To: 220, gain: 0.21, attack: 0.025, vib: [5.6, 11],
      formants: [340, 860, 2150], formantsTo: [690, 1140, 2300],
    });
  },
  // 4 😡 生气: short nasal snort + low chest growl (<= 0.6s)
  (s) => {
    hiss(s, { f: 780, to: 420, dur: 0.14, gain: 0.18, q: 1.8, attack: 0.008, lp: 2000 });
    formantVoice(s, {
      at: 0.05, dur: 0.44, f0: 128, f0To: 88, gain: 0.24, attack: 0.02, vib: [22, 7],
      formants: [540, 1080, 2000],
    });
  },
  // 5 👍 赞: crisp warm two-note woodblock/marimba affirmation (<= 0.4s)
  (s) => {
    const woodModes: [number, number, number][] = [[1, 1.0, 1.0], [2.76, 0.24, 0.32], [5.4, 0.06, 0.12]];
    modalBar(s, 349.23, 0, 0.16, 0.16, woodModes);
    modalBar(s, 523.25, 0.088, 0.28, 0.18, woodModes);
  },
  // 6 🙏 求放过: gentle pleading "wu↗ wu↗" (<= 0.8s)
  (s) => {
    formantVoice(s, {
      dur: 0.28, f0: 235, f0To: 295, gain: 0.19, attack: 0.025, vib: [7, 7],
      formants: [330, 840, 2100],
    });
    formantVoice(s, {
      at: 0.32, dur: 0.36, f0: 252, f0To: 332, gain: 0.20, attack: 0.025, vib: [7, 8],
      formants: [350, 880, 2150],
    });
  },
  // 7 🔥 手热: warm flame whoosh + low-passed wood crackles (<= 0.8s)
  (s) => {
    hiss(s, { f: 240, to: 580, dur: 0.50, gain: 0.20, type: "lowpass", q: 0.9, attack: 0.08 });
    hiss(s, { f: 520, to: 240, at: 0.22, dur: 0.50, gain: 0.16, type: "lowpass", q: 0.7, attack: 0.05 });
    [0.08, 0.21, 0.34, 0.47, 0.60].forEach((at) => {
      hiss(s, { f: 1150 + Math.random() * 550, at: at + Math.random() * 0.04, dur: 0.022, gain: 0.13, q: 1.8, attack: 0.003, lp: 2100 });
    });
  },
  // 8 😴 快点: soft-palate snore inhale + calm exhale (<= 1.2s)
  (s) => {
    formantVoice(s, {
      dur: 0.54, f0: 70, f0To: 64, gain: 0.20, attack: 0.16, vib: [25, 14],
      formants: [320, 760, 1800], breath: 0.3,
    });
    hiss(s, { f: 680, to: 420, at: 0.64, dur: 0.46, gain: 0.11, q: 0.9, attack: 0.08, lp: 1900 });
  },
  // 9 🤡 小丑: two rubber-bulb bicycle horn honks (no square waves! <= 0.4s)
  (s) => {
    [0, 0.18].forEach((at) => {
      formantVoice(s, {
        at, dur: 0.14, f0: 274, f0To: 258, gain: 0.19, attack: 0.008,
        formants: [680, 1320, 2100], breath: 0.12,
      });
      osc(s, { f: 281, to: 264, at, dur: 0.14, gain: 0.07, glottal: true, lp: 1650, attack: 0.008 });
    });
  },
  // 10 🐸 奶蛙笑: the meme's own laugh clip; until it has loaded, a synthesized stand-in with the same rhythm
  // (~9 syllables/s, long high "HA" alternating with a short low "ha", then a falling wail). (<= 1.5s)
  (s) => {
    if (sample(s, "naiwa", ["naiwa_1"], { gain: 0.38 })) return;
    const k = 10 ** (24 / 20); // the formant voices need the same make-up gain as the other synthesized emotes
    [415, 410, 390, 370].forEach((hi, i) => {
      const at = i * 0.225;
      formantVoice(s, {
        at, dur: 0.11, f0: hi, f0To: hi * 1.03, gain: 0.24 * k, attack: 0.008,
        formants: [760, 1150, 2500], formantsTo: [860, 1380, 2900], breath: 0.3,
      });
      formantVoice(s, {
        at: at + 0.13, dur: 0.06, f0: 304, f0To: 314, gain: 0.18 * k, attack: 0.006,
        formants: [700, 1100, 2400], formantsTo: [780, 1280, 2700], breath: 0.35,
      });
    });
    formantVoice(s, {
      at: 0.92, dur: 0.42, f0: 360, f0To: 255, gain: 0.24 * k, attack: 0.012, vib: [7, 6],
      formants: [780, 1200, 2600], formantsTo: [680, 1050, 2300], breath: 0.25,
    });
  },
];
const EMOTE_DUR = [0.55, 0.72, 0.75, 0.95, 0.55, 0.38, 0.72, 0.76, 1.15, 0.36, 1.55];
/**
 * Make-up gain (dB) per emote so each one is about as loud as a typical prop hit (≈ -14 LUFS momentary,
 * measured through the whole bus with OfflineAudioContext). The synthesized voices lose most of their
 * level in the narrow formant filters, so without this they sit ~20 dB under the recorded props.
 */
const EMOTE_LEVEL_DB = [26.9, 24.3, 17.3, 16.6, 27.5, 10.2, 23.3, 21.8, 27.3, 25.7, 0];

export const fxSfx = {
  /** emote bubble appears */
  emote: (id: number) => { const b = EMOTE[id]; if (b) playFx("emote", EMOTE_DUR[id], b, 10 ** ((EMOTE_LEVEL_DB[id] ?? 0) / 20)); },
  /** prop leaves the hand; the bomb's fuse sizzles realistically on the way */
  toss: (id: number) => playFx("prop", id === 4 ? 0.56 : 0.30, (s) => {
    if (!sample(s, "toss", ["toss_1", "toss_2", "toss_3"], { gain: 0.45 })) {
      hiss(s, { f: 520, to: 1450, dur: 0.26, gain: 0.08, q: 1.0, attack: 0.04, lp: 3500 });
    }
    if (id === 4 && !sample(s, "fuse", ["fuse_1", "fuse_2"], { gain: 0.48 })) {
      hiss(s, { f: 1850, to: 2250, dur: 0.50, gain: 0.07, q: 1.8, attack: 0.02, lp: 3400 });
    }
  }),
  /** prop hits the target */
  hit: (id: number) => { const b = PROP_HIT[id]; if (b) playFx("prop", PROP_HIT_DUR[id], b); },
};

// ---------------------------------------------------------------- Core Game Cues
const MARIMBA_MODES: [number, number, number][] = [
  [1.0, 1.0, 1.0],
  [3.98, 0.22, 0.28],
  [9.2, 0.05, 0.10],
];

export const sfx = {
  /** clay poker chip(s) landing (bets, calls, pot collect) */
  chip: () => playGame((s) => {
    const ok = sample(s, "chip", ["chip_1", "chip_2", "chip_3"], { gain: 0.78, lp: 6800 });
    if (ok && Math.random() < 0.45) {
      sample(s, "chip", ["chip_3", "chip_1", "chip_2"], { at: 0.042, gain: 0.42, rate: 0.95, lp: 6200 });
    }
    if (!ok) modalBar(s, 1180, 0, 0.07, 0.08, [[1, 1, 1], [1.9, 0.35, 0.5]]);
  }),
  /** card dealt / flipped onto felt */
  card: () => playGame((s) => {
    const ok = sample(s, "card", ["card_1", "card_2", "card_3"], { gain: 0.76, lp: 6800 });
    if (!ok) hiss(s, { f: 1400, dur: 0.07, gain: 0.07, q: 0.9, attack: 0.005, lp: 3800 });
  }),
  /** finger double-tap on felt-covered wood table */
  check: () => playGame((s) => {
    const ok = sample(s, "check", ["check_1", "check_2", "check_3"], { gain: 0.85, lp: 1300 });
    if (ok) {
      sample(s, "check", ["check_2", "check_3", "check_1"], { at: 0.095, gain: 0.74, rate: 1.03, lp: 1300 });
    } else {
      modalBar(s, 155, 0, 0.08, 0.14, [[1, 1, 1], [2.1, 0.25, 0.4]]);
      modalBar(s, 162, 0.095, 0.08, 0.12, [[1, 1, 1], [2.1, 0.25, 0.4]]);
    }
  }),
  /** cards gently pushed into the muck */
  fold: () => playGame((s) => {
    const ok = sample(s, "fold", ["fold_1", "fold_2"], { gain: 0.56, lp: 4800 });
    if (!ok) hiss(s, { f: 750, to: 420, dur: 0.16, gain: 0.05, q: 0.8, attack: 0.015, lp: 2400 });
  }),
  /** your turn: warm rosewood marimba fifth (D4 -> A4) */
  turn: () => playGame((s) => {
    modalBar(s, 293.66, 0, 0.24, 0.20, MARIMBA_MODES);
    modalBar(s, 440.0, 0.115, 0.34, 0.22, MARIMBA_MODES);
  }, 0.03, 0.06),
  /** pot won: real chip cascade + soft warm nylon-chord accent */
  win: () => playGame((s) => {
    const ok = sample(s, "win", ["win_chips_1", "win_chips_2"], { gain: 0.82, lp: 7200 });
    if (!ok) {
      sample(s, "chip", ["chip_1", "chip_2", "chip_3"], { gain: 0.65 });
    }
    [261.63, 329.63, 392.0, 587.33].forEach((f, i) => {
      pluck(s, f, 0.04 + i * 0.055, 0.55, 0.075, 0.9955);
    });
  }, 0.04, 0.08),
};
