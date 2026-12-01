import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Volume2, VolumeX } from 'lucide-react';
import type { GameLogEntry, WinnerInfo } from '@u3k/protocol';
import {
  isSoundMuted,
  playSoundFx,
  setSoundMuted,
  type SoundEffectKind,
} from '../lib/soundFx';

/** Battle-log entry shape (protocol `GameLogEntry`, aliased for table usage). */
export type ActionLogEntry = GameLogEntry;
/** Match result shape (protocol `WinnerInfo`, aliased for table usage). */
export type MatchWinner = WinnerInfo;

export interface TableAnimationsProps {
  /** Running battle log — new entries are watched for dramatic keywords. */
  actionLog: ActionLogEntry[];
  /** Non-null once the match is decided. */
  winner: MatchWinner | null;
}

type BurstKind = 'wushuang' | 'chain' | 'lightning' | 'sha' | 'win';

interface Burst {
  id: number;
  kind: BurstKind;
  label: string;
  sub: string;
}

interface EffectSpec {
  kind: BurstKind;
  label: string;
  sub: string;
  sound: SoundEffectKind;
}

const BURST_VISUALS: Record<BurstKind, { text: string; chip: string; rule: string }> = {
  wushuang: {
    text: 'text-fuchsia-100 [text-shadow:0_0_18px_rgba(232,121,249,0.9),0_0_44px_rgba(232,121,249,0.5),0_3px_0_rgba(0,0,0,0.6)]',
    chip: 'border-fuchsia-300/50 bg-fuchsia-950/75 text-fuchsia-100',
    rule: 'via-fuchsia-300/70',
  },
  chain: {
    text: 'text-cyan-100 [text-shadow:0_0_18px_rgba(34,211,238,0.85),0_0_44px_rgba(34,211,238,0.45),0_3px_0_rgba(0,0,0,0.6)]',
    chip: 'border-cyan-300/50 bg-cyan-950/75 text-cyan-100',
    rule: 'via-cyan-300/70',
  },
  lightning: {
    text: 'text-violet-100 [text-shadow:0_0_18px_rgba(167,139,250,0.9),0_0_44px_rgba(139,92,246,0.55),0_3px_0_rgba(0,0,0,0.6)]',
    chip: 'border-violet-300/50 bg-violet-950/75 text-violet-100',
    rule: 'via-violet-300/70',
  },
  sha: {
    text: 'text-amber-100 [text-shadow:0_0_18px_rgba(251,191,36,0.9),0_0_44px_rgba(245,158,11,0.55),0_3px_0_rgba(0,0,0,0.6)]',
    chip: 'border-amber-300/50 bg-amber-950/75 text-amber-100',
    rule: 'via-amber-300/70',
  },
  win: {
    text: 'text-yellow-50 [text-shadow:0_0_20px_rgba(253,224,71,0.95),0_0_56px_rgba(251,191,36,0.6),0_3px_0_rgba(0,0,0,0.6)]',
    chip: 'border-yellow-300/60 bg-yellow-950/75 text-yellow-100',
    rule: 'via-yellow-200/80',
  },
};

/**
 * Keyword → effect mapping. Priority is "biggest moment first" so one log line
 * never produces two overlapping overlays.
 */
function detectEffect(text: string): EffectSpec | null {
  if (!text) return null;

  if (/获胜|胜利|胜出|胜者|终局|夺魁/.test(text)) {
    return { kind: 'win', label: '胜利', sub: '尘埃落定', sound: 'win' };
  }
  if (text.includes('无双')) {
    return { kind: 'wushuang', label: '无双', sub: '威震八方', sound: 'wushuang' };
  }
  if (text.includes('铁索') || text.includes('连环')) {
    return { kind: 'chain', label: '铁索连环', sub: '连锁传导', sound: 'chain' };
  }
  if (text.includes('闪电')) {
    return { kind: 'lightning', label: '闪电', sub: '天雷落定', sound: 'lightning' };
  }
  if (text.includes('酒杀')) {
    return { kind: 'sha', label: '酒杀', sub: '烈酒穿喉', sound: 'sha' };
  }
  if (text.includes('决战') || text.includes('决斗')) {
    return { kind: 'sha', label: '决战', sub: '生死相搏', sound: 'sha' };
  }
  return null;
}

let burstSequence = 0;
const BURST_LIFETIME_MS = 1250;

/**
 * Non-blocking dramatic overlay for table events. Drop it once inside the
 * table root: it reads the battle log (and final result) and renders short
 * keyword bursts, firing matching synth sounds from `soundFx`.
 */
export function TableAnimations({ actionLog, winner }: TableAnimationsProps) {
  const [bursts, setBursts] = useState<Burst[]>([]);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const lastSeqRef = useRef<number>(
    actionLog.reduce((max, entry) => (entry.seq > max ? entry.seq : max), 0),
  );
  // `undefined` = first observation; the end-of-match overlay owns the intro.
  const previousWinnerRef = useRef<WinnerInfo | null | undefined>(undefined);
  const lastWinFxAtRef = useRef(0);

  const schedule = useCallback((callback: () => void, delayMs: number) => {
    const timer = setTimeout(() => {
      timersRef.current.delete(timer);
      callback();
    }, delayMs);
    timersRef.current.add(timer);
  }, []);

  const pushBurst = useCallback(
    (spec: Omit<EffectSpec, 'sound'>) => {
      burstSequence += 1;
      const id = burstSequence;
      setBursts((previous) => [...previous.slice(-2), { id, ...spec }]);
      schedule(() => {
        setBursts((previous) => previous.filter((burst) => burst.id !== id));
      }, BURST_LIFETIME_MS);
    },
    [schedule],
  );

  useEffect(
    () => () => {
      for (const timer of timersRef.current) clearTimeout(timer);
      timersRef.current.clear();
    },
    [],
  );

  // Watch newly appended log entries only (history is not replayed on mount).
  useEffect(() => {
    const highestSeq = actionLog.reduce((max, entry) => (entry.seq > max ? entry.seq : max), 0);

    // The log was reset for a new match — rebase silently.
    if (highestSeq < lastSeqRef.current) {
      lastSeqRef.current = highestSeq;
      return;
    }

    const fresh = actionLog
      .filter((entry) => entry.seq > lastSeqRef.current)
      .sort((left, right) => left.seq - right.seq);
    lastSeqRef.current = highestSeq;

    if (fresh.length === 0) return;

    let soundsPlayed = 0;
    for (const entry of fresh.slice(-6)) {
      const spec = detectEffect(entry.text);
      if (!spec) continue;

      pushBurst(spec);
      if (spec.kind === 'win') lastWinFxAtRef.current = Date.now();

      // Cap the audio to two cues per batch so stacked events stay readable.
      if (soundsPlayed < 2) {
        const delay = soundsPlayed * 90;
        if (delay === 0) playSoundFx(spec.sound);
        else schedule(() => playSoundFx(spec.sound), delay);
        soundsPlayed += 1;
      }
    }
  }, [actionLog, pushBurst, schedule]);

  // Final result: fire once on the transition into a winner.
  useEffect(() => {
    const previous = previousWinnerRef.current;
    previousWinnerRef.current = winner;

    if (previous === undefined || !winner) return;
    if (previous !== null) return;
    // The battle log may already have announced the win a moment ago.
    if (Date.now() - lastWinFxAtRef.current < 1500) return;

    lastWinFxAtRef.current = Date.now();
    pushBurst({ kind: 'win', label: '胜利', sub: winner.reason });
    playSoundFx('win');
  }, [winner, pushBurst]);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 flex flex-col items-center justify-center gap-2 overflow-hidden"
    >
      <AnimatePresence>
        {bursts.map((burst) => {
          const visuals = BURST_VISUALS[burst.kind];
          return (
            <motion.div
              key={burst.id}
              initial={{ opacity: 0, scale: 0.62, y: 26, filter: 'blur(8px)' }}
              animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 1.12, y: -30, filter: 'blur(4px)' }}
              transition={{ type: 'spring', stiffness: 260, damping: 20 }}
              className="flex select-none flex-col items-center"
            >
              <span
                className={`text-4xl font-black leading-none tracking-[0.35em] indent-[0.35em] sm:text-6xl ${visuals.text}`}
              >
                {burst.label}
              </span>

              <span
                className={`mt-2 inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] tracking-[0.3em] backdrop-blur-sm ${visuals.chip}`}
              >
                <span className={`h-px w-6 bg-gradient-to-r from-transparent to-current ${visuals.rule}`} />
                {burst.sub}
                <span className={`h-px w-6 bg-gradient-to-l from-transparent to-current ${visuals.rule}`} />
              </span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export interface SoundToggleButtonProps {
  className?: string;
}

/**
 * Compact mute/unmute control for the table header. Unmuting previews the
 * "turn" cue, which also unlocks the AudioContext through the click gesture.
 */
export function SoundToggleButton({ className }: SoundToggleButtonProps) {
  const [muted, setMuted] = useState<boolean>(() => isSoundMuted());

  const toggle = () => {
    const next = !muted;
    setSoundMuted(next);
    setMuted(next);
    if (!next) playSoundFx('turn');
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={muted}
      aria-label={muted ? '开启音效' : '静音'}
      title={muted ? '开启音效' : '静音'}
      className={[
        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition',
        muted
          ? 'border-slate-600/70 bg-slate-800/60 text-slate-400 hover:border-slate-500 hover:text-slate-200'
          : 'border-amber-400/40 bg-amber-400/10 text-amber-200 hover:border-amber-300/70 hover:bg-amber-400/20',
        className ?? '',
      ].join(' ')}
    >
      {muted ? (
        <VolumeX className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Volume2 className="h-4 w-4" aria-hidden="true" />
      )}
      <span className="hidden sm:inline">{muted ? '静音' : '音效'}</span>
    </button>
  );
}

export default TableAnimations;
