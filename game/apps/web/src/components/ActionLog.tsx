import { useEffect, useRef } from 'react';
import { ScrollText } from 'lucide-react';
import type { GameLogEntry } from '@u3k/protocol';

export interface ActionLogProps {
  logs: GameLogEntry[];
  maxHeightClass?: string;
}

const LOG_TYPE_META: Record<GameLogEntry['type'], { label: string; dot: string }> = {
  system: { label: '系统', dot: 'bg-stone-500' },
  play: { label: '出牌', dot: 'bg-emerald-600' },
  draw: { label: '摸牌', dot: 'bg-sky-600' },
  skill: { label: '技能', dot: 'bg-violet-600' },
  trick: { label: '锦囊', dot: 'bg-amber-600' },
  challenge: { label: '决战', dot: 'bg-rose-600' },
  wushuang: { label: '无双', dot: 'bg-red-700' },
  win: { label: '终局', dot: 'bg-yellow-500' },
};

function LogRow({ entry }: { entry: GameLogEntry }) {
  const meta = LOG_TYPE_META[entry.type];

  return (
    <li className="flex items-start gap-2 rounded-lg px-2.5 py-1.5 transition hover:bg-black/5">
      <span
        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${meta.dot}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="break-words text-xs leading-relaxed">{entry.text}</p>
        <div className="mt-0.5 flex items-center gap-2 text-[10px] opacity-55">
          <span>{meta.label}</span>
          <span className="tabular-nums">#{entry.seq}</span>
        </div>
      </div>
    </li>
  );
}

/**
 * Tabletop "战报手札" (parchment / walnut battle ledger) that automatically
 * harmonizes with both linen and solid-wood skins.
 */
export function ActionLog({ logs, maxHeightClass = 'max-h-72' }: ActionLogProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const lastSeq = logs.length > 0 ? logs[logs.length - 1]?.seq : undefined;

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
      aria-label="战报手札"
      className={`u3k-plaque flex min-h-0 flex-col overflow-hidden rounded-xl ${maxHeightClass}`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-current/15 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <ScrollText className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />
          <h3 className="u3k-serif text-xs font-bold tracking-wider">战报手札</h3>
        </div>
        <span className="text-[10px] tabular-nums opacity-60">{logs.length} 条</span>
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-2"
      >
        {logs.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs opacity-55">尚无对局记录</p>
        ) : (
          <ol className="space-y-0.5">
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
