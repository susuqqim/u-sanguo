import { useEffect, useRef } from 'react';
import { ScrollText } from 'lucide-react';
import type { GameLogEntry } from '@u3k/protocol';

export interface ActionLogProps {
  logs: GameLogEntry[];
  maxHeightClass?: string;
}

interface LogTypeMeta {
  label: string;
  badge: string;
}

const LOG_TYPE_META: Record<GameLogEntry['type'], LogTypeMeta> = {
  system: {
    label: '系统',
    badge: 'bg-slate-700/60 text-slate-300 ring-slate-500/30',
  },
  play: {
    label: '出牌',
    badge: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/30',
  },
  draw: {
    label: '摸牌',
    badge: 'bg-sky-500/15 text-sky-300 ring-sky-400/30',
  },
  skill: {
    label: '技能',
    badge: 'bg-violet-500/15 text-violet-300 ring-violet-400/30',
  },
  trick: {
    label: '锦囊',
    badge: 'bg-amber-500/15 text-amber-300 ring-amber-400/30',
  },
  challenge: {
    label: '决战',
    badge: 'bg-rose-500/15 text-rose-300 ring-rose-400/30',
  },
  wushuang: {
    label: '无双',
    badge: 'bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-400/30',
  },
  win: {
    label: '终局',
    badge: 'bg-yellow-400/20 text-yellow-200 ring-yellow-300/40',
  },
};

function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

function safeIso(timestamp: number): string | undefined {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function LogRow({ entry }: { entry: GameLogEntry }) {
  const meta = LOG_TYPE_META[entry.type];

  return (
    <li className="flex items-start gap-2 rounded-lg px-2 py-1.5 transition hover:bg-slate-800/50">
      <span
        className={`mt-0.5 inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${meta.badge}`}
      >
        {meta.label}
      </span>
      <div className="min-w-0 flex-1">
        <p className="break-words text-xs leading-relaxed text-slate-200">{entry.text}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-slate-500">
          <span className="tabular-nums">#{entry.seq}</span>
          <time className="tabular-nums" dateTime={safeIso(entry.timestamp)}>
            {formatClock(entry.timestamp)}
          </time>
          {entry.actorId && (
            <span className="rounded bg-slate-800/80 px-1 text-slate-400">{entry.actorId}</span>
          )}
          {entry.targetIds && entry.targetIds.length > 0 && (
            <span className="truncate text-slate-500">→ {entry.targetIds.join(', ')}</span>
          )}
          {entry.effectSource && (
            <span
              className="max-w-[16rem] truncate rounded bg-indigo-500/10 px-1 font-mono text-indigo-300 ring-1 ring-inset ring-indigo-400/20"
              title={`规则来源：${entry.effectSource}`}
            >
              {entry.effectSource}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

export function ActionLog({ logs, maxHeightClass = 'max-h-72' }: ActionLogProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const lastSeq = logs.length > 0 ? logs[logs.length - 1]?.seq : undefined;

  // Follow new entries unless the user has scrolled up to read history.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [logs.length, lastSeq]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  return (
    <section
      aria-label="战报"
      className={`flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/70 ${maxHeightClass}`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-slate-700/60 bg-slate-900/60 px-3 py-2">
        <div className="flex items-center gap-2">
          <ScrollText className="h-4 w-4 text-amber-300" />
          <h3 className="text-xs font-semibold tracking-wider text-amber-100">战报</h3>
        </div>
        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] tabular-nums text-slate-400">
          {logs.length} 条
        </span>
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2"
      >
        {logs.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-slate-500">暂无战报</p>
        ) : (
          <ol className="space-y-1">
            {logs.map((entry, index) => (
              <LogRow key={`${entry.seq}-${index}`} entry={entry} />
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

export default ActionLog;
