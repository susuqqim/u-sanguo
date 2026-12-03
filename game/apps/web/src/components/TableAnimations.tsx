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

export type ActionLogEntry = GameLogEntry;
export type MatchWinner = WinnerInfo;

export interface TableAnimationsProps {
  actionLog: ActionLogEntry[];
  winner: MatchWinner | null;
}

type SealKind = 'wushuang' | 'chain' | 'lightning' | 'sha' | 'win';

interface SealNotice {
  id: number;
  kind: SealKind;
  stamp: string;
  caption: string;
}

interface EffectSpec {
  kind: SealKind;
  stamp: string;
  caption: string;
  sound: SoundEffectKind;
}

const SEAL_PALETTE: Record<SealKind, { bg: string; border: string; text: string }> = {
  wushuang: {
    bg: 'linear-gradient(145deg, #c22e30 0%, #8b181b 100%)',
    border: '#f6d497',
    text: '#fff7ea',
  },
  sha: {
    bg: 'linear-gradient(145deg, #b83a24 0%, #7d2012 100%)',
    border: '#f2c780',
    text: '#fff6e8',
  },
  chain: {
    bg: 'linear-gradient(145deg, #4b5563 0%, #272e3a 100%)',
    border: '#cbd5e1',
    text: '#f8fafc',
  },
  lightning: {
    bg: 'linear-gradient(145deg, #5c3a8c 0%, #341d58 100%)',
    border: '#ddd6fe',
    text: '#f5f3ff',
  },
  win: {
    bg: 'linear-gradient(145deg, #c89228 0%, #8c5c10 100%)',
    border: '#fef08a',
    text: '#fffbeb',
  },
};

function detectEffect(entry: GameLogEntry): EffectSpec | null {
  const text = entry.text;
  if (!text) return null;

  if (/获胜|胜利|胜出|胜者|终局|夺魁/.test(text)) {
    return { kind: 'win', stamp: '胜局', caption: text, sound: 'win' };
  }
  if (text.includes('无双')) {
    return { kind: 'wushuang', stamp: '无双', caption: text, sound: 'wushuang' };
  }
  if (text.includes('铁索') || text.includes('连环')) {
    return { kind: 'chain', stamp: '连环', caption: text, sound: 'chain' };
  }
  if (text.includes('闪电')) {
    return { kind: 'lightning', stamp: '闪电', caption: text, sound: 'lightning' };
  }
  if (text.includes('酒杀') || text.includes('决战') || text.includes('决斗')) {
    return {
      kind: 'sha',
      stamp: text.includes('决斗') ? '决斗' : '决战',
      caption: text,
      sound: 'sha',
    };
  }
  return null;
}

let sealSeq = 0;
const SEAL_LIFETIME_MS = 1850;

/**
 * Restrained physical tabletop feedback:
 * Instead of full-screen neon text bursts, stamps a crisp cinnabar/bronze wax
 * seal plaque cleanly near the upper-center edge of the board while playing
 * realistic tabletop foley sounds (card slap, draw slide, iron clink, drum).
 */
export function TableAnimations({ actionLog, winner }: TableAnimationsProps) {
  const [seals, setSeals] = useState<SealNotice[]>([]);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const lastSeqRef = useRef<number>(
    actionLog.reduce((max, entry) => (entry.seq > max ? entry.seq : max), 0),
  );
  const previousWinnerRef = useRef<WinnerInfo | null | undefined>(undefined);
  const lastWinFxAtRef = useRef(0);

  const schedule = useCallback((callback: () => void, delayMs: number) => {
    const timer = setTimeout(() => {
      timersRef.current.delete(timer);
      callback();
    }, delayMs);
    timersRef.current.add(timer);
  }, []);

  const pushSeal = useCallback(
    (spec: Omit<EffectSpec, 'sound'>) => {
      sealSeq += 1;
      const id = sealSeq;
      setSeals((prev) => [...prev.slice(-1), { id, ...spec }]);
      schedule(() => {
        setSeals((prev) => prev.filter((item) => item.id !== id));
      }, SEAL_LIFETIME_MS);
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

  useEffect(() => {
    const highestSeq = actionLog.reduce((max, entry) => (entry.seq > max ? entry.seq : max), 0);
    if (highestSeq < lastSeqRef.current) {
      lastSeqRef.current = highestSeq;
      return;
    }

    const fresh = actionLog
      .filter((entry) => entry.seq > lastSeqRef.current)
      .sort((a, b) => a.seq - b.seq);
    lastSeqRef.current = highestSeq;
    if (fresh.length === 0) return;

    let soundsPlayed = 0;
    for (const entry of fresh.slice(-5)) {
      const spec = detectEffect(entry);
      if (spec) {
        pushSeal(spec);
        if (spec.kind === 'win') lastWinFxAtRef.current = Date.now();
        if (soundsPlayed < 2) {
          const delay = soundsPlayed * 80;
          if (delay === 0) playSoundFx(spec.sound);
          else schedule(() => playSoundFx(spec.sound), delay);
          soundsPlayed += 1;
        }
      } else if (soundsPlayed < 1) {
        if (entry.type === 'play') {
          playSoundFx('card');
          soundsPlayed += 1;
        } else if (entry.type === 'draw') {
          playSoundFx('draw');
          soundsPlayed += 1;
        }
      }
    }
  }, [actionLog, pushSeal, schedule]);

  useEffect(() => {
    const previous = previousWinnerRef.current;
    previousWinnerRef.current = winner;
    if (previous === undefined || !winner || previous !== null) return;
    if (Date.now() - lastWinFxAtRef.current < 1500) return;

    lastWinFxAtRef.current = Date.now();
    pushSeal({ kind: 'win', stamp: '胜局', caption: '尘埃落定，胜负已分' });
    playSoundFx('win');
  }, [winner, pushSeal]);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-14 z-40 flex flex-col items-center gap-1.5"
    >
      <AnimatePresence>
        {seals.map((seal) => {
          const palette = SEAL_PALETTE[seal.kind];
          return (
            <motion.div
              key={seal.id}
              initial={{ opacity: 0, y: -12, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 320, damping: 24 }}
              className="u3k-tray flex items-center gap-2.5 rounded-full py-1.5 pl-2 pr-4 shadow-xl"
            >
              <span
                className="u3k-serif u3k-seal-stamp flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-black shadow"
                style={{
                  background: palette.bg,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              >
                {seal.stamp}
              </span>
              <span className="max-w-md truncate text-xs font-semibold">{seal.caption}</span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export function SoundToggleButton() {
  const [muted, setMuted] = useState<boolean>(() => isSoundMuted());

  const handleToggle = () => {
    const next = !muted;
    setSoundMuted(next);
    setMuted(next);
    if (!next) playSoundFx('chip');
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-pressed={muted}
      aria-label={muted ? '开启桌面音效' : '静音桌面音效'}
      title={muted ? '桌面音效已关闭（点击开启）' : '桌面音效已开启（点击静音）'}
      className={`u3k-plaque inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:brightness-105 ${
        muted ? 'opacity-65' : ''
      }`}
    >
      {muted ? (
        <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Volume2 className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      )}
      <span>{muted ? '静音' : '音效'}</span>
    </button>
  );
}

export default TableAnimations;
