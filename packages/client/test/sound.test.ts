import { beforeEach, describe, expect, it, vi } from "vitest";

interface RecordedOsc {
  type: OscillatorType;
  targets: MockNode[];
}

class MockParam {
  value = 0;
  setValueAtTime(v: number) { this.value = v; }
  exponentialRampToValueAtTime(v: number) { this.value = v; }
}

class MockNode {
  targets: MockNode[] = [];
  connect<T extends MockNode>(dst: T): T {
    this.targets.push(dst);
    return dst;
  }
}

class MockBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  private channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(c: number) { return this.channels[c]; }
}

class MockAudioContext {
  sampleRate = 44100;
  currentTime = 1.0;
  state: AudioContextState = "running";
  destination = new MockNode();

  oscs: RecordedOsc[] = [];
  bufferSources: { buffer: MockBuffer | null }[] = [];
  convolvers: { buffer: MockBuffer | null }[] = [];

  resume() { return Promise.resolve(); }
  createGain() { return Object.assign(new MockNode(), { gain: new MockParam() }); }
  createBiquadFilter() {
    return Object.assign(new MockNode(), {
      type: "lowpass" as BiquadFilterType,
      frequency: new MockParam(),
      Q: new MockParam(),
      gain: new MockParam(),
    });
  }
  createDynamicsCompressor() {
    return Object.assign(new MockNode(), {
      threshold: new MockParam(),
      knee: new MockParam(),
      ratio: new MockParam(),
      attack: new MockParam(),
      release: new MockParam(),
    });
  }
  createWaveShaper() { return Object.assign(new MockNode(), { curve: null as Float32Array | null }); }
  createConvolver() {
    const c = Object.assign(new MockNode(), { buffer: null as MockBuffer | null });
    this.convolvers.push(c);
    return c;
  }
  createPeriodicWave() { return {}; }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new MockBuffer(channels, length, sampleRate);
  }
  createBufferSource() {
    const s = Object.assign(new MockNode(), {
      buffer: null as MockBuffer | null,
      loop: false,
      playbackRate: new MockParam(),
      start() {},
      stop() {},
    });
    this.bufferSources.push(s);
    return s;
  }
  createOscillator() {
    const o: MockNode & {
      type: OscillatorType;
      frequency: MockParam;
      setPeriodicWave: () => void;
      start: () => void;
      stop: () => void;
    } = Object.assign(new MockNode(), {
      type: "sine" as OscillatorType,
      frequency: new MockParam(),
      setPeriodicWave() {},
      start() {},
      stop() {},
    });
    this.oscs.push(o);
    return o;
  }
  decodeAudioData(_ab: ArrayBuffer) {
    const b = new MockBuffer(1, 4410, 44100);
    b.getChannelData(0).fill(0.25);
    return Promise.resolve(b);
  }
}

function hasLowpassDownstream(node: MockNode, visited = new Set<MockNode>()): boolean {
  if (visited.has(node)) return false;
  visited.add(node);
  const maybeFilter = node as MockNode & { type?: string };
  if (maybeFilter.type === "lowpass") return true;
  return node.targets.some((t) => hasLowpassDownstream(t, visited));
}

describe("sound engine", () => {
  let activeCtx: MockAudioContext;
  let storage: Map<string, string>;

  beforeEach(async () => {
    vi.resetModules();
    storage = new Map();
    activeCtx = new MockAudioContext();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
    });
    vi.stubGlobal("AudioContext", function AudioContextMock() { return activeCtx; });
  });

  it("preserves exact public exports and mute / per-group toggles in localStorage", async () => {
    const mod = await import("../src/sound.ts");
    expect(Object.keys(mod).sort()).toEqual([
      "fxSfx", "isMuted", "isSoundOn", "setMuted", "setSoundOn", "sfx",
    ]);
    expect(mod.isMuted()).toBe(false);
    for (const g of ["game", "emote", "prop"] as const) expect(mod.isSoundOn(g)).toBe(true);

    mod.setMuted(true);
    expect(mod.isMuted()).toBe(true);
    expect(storage.get("poker.mute")).toBe("1");
    mod.sfx.chip();
    expect(activeCtx.oscs.length).toBe(0);

    mod.setMuted(false);
    mod.setSoundOn("emote", false);
    mod.setSoundOn("prop", false);
    expect(storage.get("poker.snd.emote")).toBe("0");
    expect(storage.get("poker.snd.prop")).toBe("0");

    // emote / prop cues stay silent while game cues still play
    mod.fxSfx.emote(0);
    mod.fxSfx.hit(4);
    expect(activeCtx.oscs.length).toBe(0);
    mod.sfx.turn();
    expect(activeCtx.oscs.length).toBeGreaterThan(0);

    // and the other way round
    const before = activeCtx.oscs.length;
    mod.setSoundOn("game", false);
    mod.sfx.turn();
    expect(activeCtx.oscs.length).toBe(before);
    mod.setSoundOn("emote", true);
    mod.fxSfx.emote(2);
    expect(activeCtx.oscs.length).toBeGreaterThan(before);
  });

  it("seeds the emote and prop switches from the old single fx switch", async () => {
    storage.set("poker.fxsound", "0");
    const mod = await import("../src/sound.ts");
    expect(mod.isSoundOn("emote")).toBe(false);
    expect(mod.isSoundOn("prop")).toBe(false);
    expect(mod.isSoundOn("game")).toBe(true);
  });

  it("plays all 26+ sounds without square waves or un-lowpassed sawtooth", async () => {
    const mod = await import("../src/sound.ts");

    mod.sfx.chip();
    mod.sfx.card();
    mod.sfx.check();
    mod.sfx.fold();
    mod.sfx.turn();
    mod.sfx.win();

    for (let id = 0; id <= 9; id++) mod.fxSfx.emote(id);
    mod.fxSfx.toss(0);
    mod.fxSfx.toss(4);
    for (let id = 0; id <= 8; id++) mod.fxSfx.hit(id);

    expect(activeCtx.oscs.length).toBeGreaterThan(10);
    for (const o of activeCtx.oscs) {
      expect(o.type).not.toBe("square");
      if (o.type === "sawtooth") {
        expect(hasLowpassDownstream(o as unknown as MockNode)).toBe(true);
      }
    }

    // Room reverb IR & Karplus-Strong string buffers must remain finite and strictly < 1.0
    expect(activeCtx.convolvers.length).toBe(1);
    const ir = activeCtx.convolvers[0].buffer!;
    for (let ch = 0; ch < ir.numberOfChannels; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < d.length; i++) {
        expect(Number.isFinite(d[i])).toBe(true);
        expect(Math.abs(d[i])).toBeLessThan(1.0);
      }
    }

    const ksBuffers = activeCtx.bufferSources.map((s) => s.buffer).filter((b): b is MockBuffer => b !== null && b.length !== 44100);
    expect(ksBuffers.length).toBeGreaterThan(0);
    for (const ks of ksBuffers) {
      const kd = ks.getChannelData(0);
      for (let i = 0; i < kd.length; i++) {
        expect(Number.isFinite(kd[i])).toBe(true);
        expect(Math.abs(kd[i])).toBeLessThan(1.0);
      }
    }
  });

  it("caps concurrent fx voices at MAX_VOICES during rapid hold combos", async () => {
    const mod = await import("../src/sound.ts");
    // Prime bus
    mod.fxSfx.hit(4);
    const afterOne = activeCtx.oscs.length;
    expect(afterOne).toBeGreaterThan(0);

    for (let i = 0; i < 30; i++) mod.fxSfx.hit(4);
    // Only 7 more voices should have been admitted (8 total), not 30
    expect(activeCtx.oscs.length).toBe(afterOne * 8);
  });

  it("plays decoded CC0 sample buffers cleanly when preload completes", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(64)),
    });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
    });
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("../src/sound.ts");
    mod.sfx.chip();
    await new Promise((r) => setTimeout(r, 20));
    const beforeSources = activeCtx.bufferSources.length;

    mod.sfx.chip();
    mod.sfx.card();
    mod.sfx.check();
    mod.sfx.fold();
    mod.sfx.win();
    mod.fxSfx.toss(0);
    mod.fxSfx.toss(4);
    for (let id = 0; id <= 8; id++) mod.fxSfx.hit(id);

    expect(fetchMock).toHaveBeenCalled();
    expect(activeCtx.bufferSources.length).toBeGreaterThan(beforeSources + 10);
  });
});
