/**
 * Lightweight WebAudio synth for table sound effects.
 *
 * Everything is generated on the fly (no audio assets), every browser entry
 * point is guarded, and the mute switch persists in localStorage. Failures
 * (no AudioContext, autoplay policy rejections, storage disabled) are swallowed
 * so a missing sound can never break gameplay.
 */

export type SoundEffectKind =
  | 'card'
  | 'sha'
  | 'wushuang'
  | 'lightning'
  | 'chain'
  | 'win'
  | 'turn';

const MUTE_STORAGE_KEY = 'u3k_sound_muted';

type AudioContextCtor = typeof AudioContext;

let audioContext: AudioContext | null = null;
let masterGain: GainNode | null = null;
let unlockInstalled = false;

function readStoredMuted(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

let muted = readStoredMuted();

/** Whether effects are currently silenced (persisted choice). */
export function isSoundMuted(): boolean {
  return muted;
}

/** Toggle/persist the mute switch. Cheap: never touches the AudioContext. */
export function setSoundMuted(nextMuted: boolean): void {
  muted = nextMuted;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MUTE_STORAGE_KEY, nextMuted ? '1' : '0');
    }
  } catch {
    // Storage may be unavailable (private mode, quota) — mute still applies
    // to the current page session.
  }
}

function resolveCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return ctor ?? null;
}

/**
 * Browsers keep the context suspended until a user gesture. Installing a single
 * capture-phase unlock lets the first tap/click on the table resume it before
 * any effect is requested.
 */
function installUnlockHandler(): void {
  if (unlockInstalled || typeof window === 'undefined') return;
  unlockInstalled = true;
  const unlock = (): void => {
    void resumeContext();
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('keydown', unlock, true);
    window.removeEventListener('touchstart', unlock, true);
  };
  try {
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    window.addEventListener('touchstart', unlock, true);
  } catch {
    // Non-fatal.
  }
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (audioContext) return audioContext;

  const Ctor = resolveCtor();
  if (!Ctor) return null;

  try {
    audioContext = new Ctor();
    installUnlockHandler();
  } catch {
    audioContext = null;
    return null;
  }
  return audioContext;
}

function resumeContext(): Promise<void> {
  const ctx = getContext();
  if (!ctx) return Promise.resolve();
  if (ctx.state === 'running') return Promise.resolve();
  try {
    return ctx.resume().catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

/** Master bus: gentle gain + limiter so stacked voices never clip. */
function getMaster(ctx: AudioContext): GainNode {
  if (masterGain && masterGain.context === ctx) return masterGain;

  const gain = ctx.createGain();
  gain.gain.value = 0.8;

  try {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 12;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.2;
    gain.connect(compressor);
    compressor.connect(ctx.destination);
  } catch {
    gain.connect(ctx.destination);
  }

  masterGain = gain;
  return gain;
}

// ---------------------------------------------------------------------------
// Synthesis primitives
// ---------------------------------------------------------------------------

interface ToneOptions {
  freq: number;
  /** Optional glide target; exponentially ramped over `duration`. */
  endFreq?: number;
  type?: OscillatorType;
  duration?: number;
  peak?: number;
  delay?: number;
  /** Low-pass cutoff in Hz, for a softer / brassier timbre. */
  lowpass?: number;
  /** Slight detune in cents, useful for "metal" pairs. */
  detune?: number;
}

function playTone(ctx: AudioContext, options: ToneOptions): void {
  const {
    freq,
    endFreq,
    type = 'sine',
    duration = 0.16,
    peak = 0.07,
    delay = 0,
    lowpass,
    detune,
  } = options;

  try {
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), start);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), start + duration);
    }
    if (detune !== undefined) osc.detune.value = detune;

    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + Math.min(0.012, duration * 0.25));
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    let tail: AudioNode = osc;
    if (lowpass !== undefined) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(16000, Math.max(120, lowpass)), start);
      osc.connect(filter);
      tail = filter;
    }

    tail.connect(envelope);
    envelope.connect(getMaster(ctx));
    osc.start(start);
    osc.stop(start + duration + 0.04);
  } catch {
    // Ignore a single failed voice.
  }
}

interface NoiseOptions {
  duration?: number;
  peak?: number;
  delay?: number;
  filterType?: BiquadFilterType;
  startFreq?: number;
  endFreq?: number;
  q?: number;
}

function playNoise(ctx: AudioContext, options: NoiseOptions = {}): void {
  const {
    duration = 0.12,
    peak = 0.05,
    delay = 0,
    filterType = 'bandpass',
    startFreq = 1800,
    endFreq,
    q = 1.1,
  } = options;

  try {
    const start = ctx.currentTime + delay;
    const frames = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < frames; i += 1) channel[i] = Math.random() * 2 - 1;

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(40, startFreq), start);
    if (endFreq !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), start + duration);
    }
    filter.Q.value = q;

    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + Math.min(0.01, duration * 0.3));
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    source.connect(filter);
    filter.connect(envelope);
    envelope.connect(getMaster(ctx));
    source.start(start);
    source.stop(start + duration + 0.02);
  } catch {
    // Ignore.
  }
}

// ---------------------------------------------------------------------------
// Per-effect recipes
// ---------------------------------------------------------------------------

function playCard(ctx: AudioContext): void {
  // Dry flick of a card being slapped down.
  playNoise(ctx, { duration: 0.07, peak: 0.05, filterType: 'highpass', startFreq: 1400, q: 0.7 });
  playTone(ctx, { freq: 720, endFreq: 420, type: 'triangle', duration: 0.06, peak: 0.03 });
}

function playSha(ctx: AudioContext): void {
  // Blade whoosh + low body thump.
  playNoise(ctx, {
    duration: 0.2,
    peak: 0.075,
    filterType: 'bandpass',
    startFreq: 2600,
    endFreq: 500,
    q: 0.9,
  });
  playTone(ctx, { freq: 160, endFreq: 55, type: 'sine', duration: 0.24, peak: 0.08 });
}

function playWushuang(ctx: AudioContext): void {
  // Declarative fanfare: low stab + a bright fifth.
  playNoise(ctx, { duration: 0.09, peak: 0.05, filterType: 'lowpass', startFreq: 900 });
  playTone(ctx, { freq: 196, type: 'sawtooth', duration: 0.34, peak: 0.06, lowpass: 900 });
  playTone(ctx, { freq: 523.25, type: 'triangle', duration: 0.22, peak: 0.075, delay: 0.02, lowpass: 5200 });
  playTone(ctx, {
    freq: 783.99,
    type: 'triangle',
    duration: 0.3,
    peak: 0.07,
    delay: 0.1,
    lowpass: 6000,
  });
}

function playLightning(ctx: AudioContext): void {
  // Crack, then a falling electric zap.
  playNoise(ctx, { duration: 0.16, peak: 0.09, filterType: 'highpass', startFreq: 2400, q: 0.6 });
  playTone(ctx, { freq: 1500, endFreq: 180, type: 'sawtooth', duration: 0.28, peak: 0.06, delay: 0.01, lowpass: 4800 });
  playNoise(ctx, { duration: 0.06, peak: 0.05, filterType: 'highpass', startFreq: 3600, delay: 0.1, q: 0.4 });
}

function playChain(ctx: AudioContext): void {
  // Chained metal: two detuned pings that decay fast.
  playTone(ctx, { freq: 1046.5, type: 'triangle', duration: 0.22, peak: 0.055, lowpass: 7200, detune: 8 });
  playTone(ctx, {
    freq: 1567.98,
    type: 'sine',
    duration: 0.3,
    peak: 0.045,
    delay: 0.045,
    lowpass: 9000,
    detune: -6,
  });
  playNoise(ctx, { duration: 0.05, peak: 0.025, filterType: 'highpass', startFreq: 3200 });
}

function playWin(ctx: AudioContext): void {
  // Rising C-major arpeggio with a soft bell tail.
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((freq, index) => {
    playTone(ctx, {
      freq,
      type: 'triangle',
      duration: index === notes.length - 1 ? 0.85 : 0.24,
      peak: index === notes.length - 1 ? 0.075 : 0.06,
      delay: index * 0.115,
      lowpass: 8000,
    });
  });
}

function playTurn(ctx: AudioContext): void {
  // Soft two-note "your move" bell.
  playTone(ctx, { freq: 659.25, type: 'sine', duration: 0.18, peak: 0.045, lowpass: 5000 });
  playTone(ctx, { freq: 987.77, type: 'sine', duration: 0.24, peak: 0.04, delay: 0.09, lowpass: 6000 });
}

const RECIPES: Record<SoundEffectKind, (ctx: AudioContext) => void> = {
  card: playCard,
  sha: playSha,
  wushuang: playWushuang,
  lightning: playLightning,
  chain: playChain,
  win: playWin,
  turn: playTurn,
};

/**
 * Fire one synthesized effect. Safe to call at any time: does nothing when
 * muted, unsupported, or when the browser refuses to start audio.
 */
export function playSoundFx(kind: SoundEffectKind): void {
  if (muted) return;

  const ctx = getContext();
  if (!ctx) return;

  try {
    if (ctx.state === 'suspended') {
      // Best effort — a later user gesture (or the unlock handler) will resume.
      void ctx.resume().catch(() => undefined);
    }
    const recipe = RECIPES[kind];
    if (recipe) recipe(ctx);
  } catch {
    // Never let audio break the table.
  }
}
