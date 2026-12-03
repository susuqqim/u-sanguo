/**
 * Realistic tabletop WebAudio foley synthesizer for 《U三国》.
 *
 * Generates physical card slides, slaps onto linen/wood, card flips, wooden
 * chip clacks, metallic chain clinks, thunder cracks, and war drums on the fly
 * with zero external audio assets. All browser calls are guarded so audio can
 * never interrupt gameplay.
 */

export type SoundEffectKind =
  | 'card'
  | 'draw'
  | 'flip'
  | 'chip'
  | 'select'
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
let cachedNoiseBuffer: AudioBuffer | null = null;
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

export function isSoundMuted(): boolean {
  return muted;
}

export function setSoundMuted(nextMuted: boolean): void {
  muted = nextMuted;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MUTE_STORAGE_KEY, nextMuted ? '1' : '0');
    }
  } catch {
    // Non-fatal in private browsing.
  }
}

function resolveCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return ctor ?? null;
}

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
  if (!ctx || ctx.state === 'running') return Promise.resolve();
  try {
    return ctx.resume().catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

function getMaster(ctx: AudioContext): GainNode {
  if (masterGain && masterGain.context === ctx) return masterGain;
  const gain = ctx.createGain();
  gain.gain.value = 0.85;
  try {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 14;
    compressor.ratio.value = 3.5;
    compressor.attack.value = 0.002;
    compressor.release.value = 0.18;
    gain.connect(compressor);
    compressor.connect(ctx.destination);
  } catch {
    gain.connect(ctx.destination);
  }
  masterGain = gain;
  return gain;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  if (cachedNoiseBuffer && cachedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return cachedNoiseBuffer;
  }
  try {
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Lightly pink-weighted noise feels far closer to real linen/cardstock friction.
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.35) * 0.72));
    }
    cachedNoiseBuffer = buffer;
    return buffer;
  } catch {
    return null;
  }
}

interface NoiseBurstOptions {
  duration: number;
  freqStart: number;
  freqEnd?: number;
  q?: number;
  filterType?: BiquadFilterType;
  peak?: number;
  attack?: number;
  delay?: number;
}

function playNoiseBurst(ctx: AudioContext, opts: NoiseBurstOptions): void {
  const buffer = getNoiseBuffer(ctx);
  if (!buffer) return;
  try {
    const start = ctx.currentTime + (opts.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.filterType ?? 'bandpass';
    filter.Q.value = opts.q ?? 1.4;
    filter.frequency.setValueAtTime(opts.freqStart, start);
    if (opts.freqEnd !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(60, opts.freqEnd),
        start + opts.duration,
      );
    }

    const env = ctx.createGain();
    const peak = opts.peak ?? 0.18;
    const attack = opts.attack ?? Math.min(0.012, opts.duration * 0.25);
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(peak, start + Math.max(0.002, attack));
    env.gain.exponentialRampToValueAtTime(0.0001, start + opts.duration);

    src.connect(filter);
    filter.connect(env);
    env.connect(getMaster(ctx));

    src.start(start, Math.random() * 0.15, opts.duration + 0.03);
  } catch {
    // Ignore isolated voice error.
  }
}

interface ToneOptions {
  freq: number;
  endFreq?: number;
  type?: OscillatorType;
  duration?: number;
  peak?: number;
  delay?: number;
  lowpass?: number;
  detune?: number;
}

function playTone(ctx: AudioContext, opts: ToneOptions): void {
  try {
    const start = ctx.currentTime + (opts.delay ?? 0);
    const duration = opts.duration ?? 0.15;
    const osc = ctx.createOscillator();
    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(Math.max(24, opts.freq), start);
    if (opts.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(24, opts.endFreq), start + duration);
    }
    if (opts.detune !== undefined) osc.detune.value = opts.detune;

    const env = ctx.createGain();
    const peak = opts.peak ?? 0.09;
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.008, duration * 0.2));
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    let tail: AudioNode = osc;
    if (opts.lowpass !== undefined) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(opts.lowpass, start);
      osc.connect(filter);
      tail = filter;
    }

    tail.connect(env);
    env.connect(getMaster(ctx));
    osc.start(start);
    osc.stop(start + duration + 0.04);
  } catch {
    // Ignore isolated voice error.
  }
}

// ---------------------------------------------------------------------------
// Physical Tabletop Foley Presets
// ---------------------------------------------------------------------------

/** Card tossed onto linen/wood table: soft wood thump + paper slap snap. */
function fxCardSlap(ctx: AudioContext): void {
  playTone(ctx, { freq: 148, endFreq: 56, type: 'triangle', duration: 0.068, peak: 0.16, lowpass: 420 });
  playNoiseBurst(ctx, { duration: 0.055, freqStart: 2400, freqEnd: 920, q: 1.1, peak: 0.22, attack: 0.003 });
}

/** Card sliding off paper deck into hand. */
function fxCardDraw(ctx: AudioContext): void {
  playNoiseBurst(ctx, { duration: 0.12, freqStart: 1300, freqEnd: 3400, q: 2.0, peak: 0.16, attack: 0.018 });
  playNoiseBurst(ctx, { duration: 0.06, freqStart: 2800, freqEnd: 1600, q: 1.5, peak: 0.08, delay: 0.07 });
}

/** Crisp cardstock flip sound (翻面 / 选将翻开). */
function fxCardFlip(ctx: AudioContext): void {
  playNoiseBurst(ctx, { duration: 0.08, freqStart: 1800, freqEnd: 4200, q: 2.2, peak: 0.18, attack: 0.006 });
  playTone(ctx, { freq: 210, endFreq: 90, type: 'sine', duration: 0.05, peak: 0.08, delay: 0.04 });
}

/** Tactile wooden / enamel color chip click. */
function fxWoodChip(ctx: AudioContext): void {
  playTone(ctx, { freq: 720, endFreq: 460, type: 'triangle', duration: 0.045, peak: 0.12, lowpass: 1800 });
  playTone(ctx, { freq: 1420, endFreq: 1120, type: 'sine', duration: 0.025, peak: 0.05 });
  playNoiseBurst(ctx, { duration: 0.02, freqStart: 3200, q: 2.5, peak: 0.09, attack: 0.002 });
}

/** Subtle paper lift tick when picking up a card in hand. */
function fxCardSelect(ctx: AudioContext): void {
  playNoiseBurst(ctx, { duration: 0.045, freqStart: 2200, freqEnd: 3100, q: 2.4, peak: 0.08, attack: 0.005 });
}

/** Heavy duel/jiusha card slap + low resonant table war drum. */
function fxShaImpact(ctx: AudioContext): void {
  fxCardSlap(ctx);
  playTone(ctx, { freq: 115, endFreq: 44, type: 'sine', duration: 0.28, peak: 0.22, delay: 0.01 });
  playTone(ctx, { freq: 172, endFreq: 68, type: 'triangle', duration: 0.18, peak: 0.12, lowpass: 380, delay: 0.01 });
}

/** Wushuang wax seal thud + warm bronze gong resonance. */
function fxWushuangSeal(ctx: AudioContext): void {
  playTone(ctx, { freq: 130, endFreq: 52, type: 'sine', duration: 0.34, peak: 0.24 });
  playTone(ctx, { freq: 392, endFreq: 384, type: 'triangle', duration: 0.42, peak: 0.09, lowpass: 1600, delay: 0.02 });
  playTone(ctx, { freq: 587, endFreq: 580, type: 'sine', duration: 0.38, peak: 0.06, detune: 8, delay: 0.03 });
  playNoiseBurst(ctx, { duration: 0.06, freqStart: 1200, freqEnd: 500, peak: 0.14, attack: 0.003 });
}

/** Iron chain links clinking on table. */
function fxIronChain(ctx: AudioContext): void {
  for (let i = 0; i < 3; i += 1) {
    const delay = i * 0.065;
    playTone(ctx, { freq: 1680 + i * 240, endFreq: 1420 + i * 180, type: 'square', duration: 0.07, peak: 0.035, lowpass: 3800, delay });
    playNoiseBurst(ctx, { duration: 0.055, freqStart: 4200, freqEnd: 2600, q: 4.5, peak: 0.11, delay });
  }
}

/** Lightning crack + low rumble. */
function fxLightning(ctx: AudioContext): void {
  playNoiseBurst(ctx, { duration: 0.12, freqStart: 5600, freqEnd: 1100, q: 0.8, filterType: 'highpass', peak: 0.22, attack: 0.002 });
  playTone(ctx, { freq: 92, endFreq: 34, type: 'sawtooth', duration: 0.42, peak: 0.14, lowpass: 220, delay: 0.04 });
}

/** Gentle wooden bell cue for your turn start. */
function fxTurnStart(ctx: AudioContext): void {
  playTone(ctx, { freq: 523.25, duration: 0.14, type: 'triangle', peak: 0.07, lowpass: 1800 });
  playTone(ctx, { freq: 659.25, duration: 0.18, type: 'sine', peak: 0.06, delay: 0.075 });
}

/** Warm pentatonic guzheng pluck chord for match victory. */
function fxVictoryChord(ctx: AudioContext): void {
  const notes = [261.63, 329.63, 392.0, 523.25, 659.25];
  notes.forEach((freq, idx) => {
    playTone(ctx, {
      freq,
      type: 'triangle',
      duration: 0.55 - idx * 0.04,
      peak: 0.075,
      lowpass: 2400,
      delay: idx * 0.065,
    });
  });
  playTone(ctx, { freq: 110, endFreq: 48, type: 'sine', duration: 0.45, peak: 0.18, delay: 0.02 });
}

export function playSoundFx(kind: SoundEffectKind): void {
  if (muted) return;
  const ctx = getContext();
  if (!ctx) return;
  void resumeContext();

  switch (kind) {
    case 'card':
      fxCardSlap(ctx);
      break;
    case 'draw':
      fxCardDraw(ctx);
      break;
    case 'flip':
      fxCardFlip(ctx);
      break;
    case 'chip':
      fxWoodChip(ctx);
      break;
    case 'select':
      fxCardSelect(ctx);
      break;
    case 'sha':
      fxShaImpact(ctx);
      break;
    case 'wushuang':
      fxWushuangSeal(ctx);
      break;
    case 'lightning':
      fxLightning(ctx);
      break;
    case 'chain':
      fxIronChain(ctx);
      break;
    case 'turn':
      fxTurnStart(ctx);
      break;
    case 'win':
      fxVictoryChord(ctx);
      break;
  }
}
