import { useEffect } from 'react';
import { motion } from 'framer-motion';
import { Flame, Swords, X } from 'lucide-react';
import type { CardInstance, MaskedStateView, PlayerPublicView } from '@u3k/protocol';

export type LongdanMode = 'jiu_sha' | 'jue_dou';

export interface LongdanChoiceModalProps {
  card: CardInstance;
  allowedModes: LongdanMode[];
  assetBaseUrl?: string;
  onChoose: (asSlug: LongdanMode) => void;
  onCancel: () => void;
}

const DEFAULT_ASSET_BASE = '/assets/cards';

function joinAssetUrl(base: string, path: string): string {
  if (/^(?:https?:)?\/\//i.test(path) || path.startsWith('data:')) return path;
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/**
 * Determine which 【龙胆】 play modes (`jiu_sha` / `jue_dou`) are legal when
 * 赵云 plays `card` on a normal turn.
 *
 * Returns `null` when 【龙胆】 dual-choice does not apply (non-赵云, skill lost,
 * inside an active challenge where 决斗 auto-converts to 酒杀, or card is not
 * 酒杀/决斗).
 */
export function resolveLongdanPlayModes(
  state: MaskedStateView | null,
  player: PlayerPublicView | null | undefined,
  card: CardInstance | undefined,
): LongdanMode[] | null {
  if (!state || !player || !card) return null;
  if (state.challenge?.active) return null;
  if (player.general?.slug !== 'zhaoyun') return null;
  if (player.lostSkills.includes('zhaoyun.longdan') || player.lostSkills.includes('longdan')) {
    return null;
  }
  if (card.slug !== 'jiu_sha' && card.slug !== 'jue_dou') return null;

  const base = state.baseCard;
  const colorMatches =
    base.card === null ||
    card.baseColor === 'wild' ||
    (base.effectiveColor !== null && card.baseColor === base.effectiveColor);

  const modes: LongdanMode[] = [];
  for (const candidate of ['jiu_sha', 'jue_dou'] as const) {
    const contentMatches = Boolean(base.matchContent && base.card?.slug === candidate);
    if (colorMatches || contentMatches) {
      modes.push(candidate);
    }
  }

  return modes.length > 0 ? modes : [card.slug];
}

export function LongdanChoiceModal({
  card,
  allowedModes,
  assetBaseUrl = DEFAULT_ASSET_BASE,
  onChoose,
  onCancel,
}: LongdanChoiceModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const cardUrl = joinAssetUrl(assetBaseUrl, card.assetPaths.webp1x);
  const canJiuSha = allowedModes.includes('jiu_sha');
  const canJueDou = allowedModes.includes('jue_dou');

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="赵云【龙胆】选择打出方式"
      onClick={onCancel}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
        transition={{ duration: 0.16, ease: 'easeOut' }}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-amber-400/35 bg-slate-900 text-slate-100 shadow-2xl shadow-black/70"
      >
        <header className="flex items-center justify-between border-b border-slate-700/70 bg-slate-950/70 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-400/15 text-amber-300">
              <Swords className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-sm font-bold tracking-wide text-amber-100">
                赵云 · 【龙胆】选择用法
              </h3>
              <p className="text-[11px] text-slate-400">
                可将【酒杀】当【决斗】，或将【决斗】当【酒杀】打出
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="取消出牌"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-4 p-5">
          <div className="flex items-center gap-3 rounded-xl border border-slate-700/70 bg-slate-950/60 p-3">
            <img
              src={cardUrl}
              alt={card.nameCn}
              draggable={false}
              className="h-24 w-[4.3rem] shrink-0 object-contain drop-shadow-[0_4px_10px_rgba(0,0,0,0.65)]"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-100">当前手牌：【{card.nameCn}】</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                请选择本张牌的结算方式。点击取消可放回手牌，不消耗行动。
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={!canJiuSha}
              onClick={() => onChoose('jiu_sha')}
              className="group flex flex-col items-start gap-1.5 rounded-2xl border border-rose-400/50 bg-rose-500/15 p-3.5 text-left transition hover:border-rose-300 hover:bg-rose-500/25 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-rose-100">
                <Flame className="h-4 w-4 text-rose-300" aria-hidden="true" />
                当作【酒杀】
              </span>
              <span className="text-[11px] leading-relaxed text-rose-200/80">
                发起酒杀决战（+2），由下家顺次响应。
              </span>
              {card.slug === 'jiu_sha' && (
                <span className="mt-0.5 rounded bg-slate-950/60 px-1.5 py-0.5 text-[10px] text-amber-300">
                  原牌效果
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={!canJueDou}
              onClick={() => onChoose('jue_dou')}
              className="group flex flex-col items-start gap-1.5 rounded-2xl border border-amber-400/50 bg-amber-500/15 p-3.5 text-left transition hover:border-amber-300 hover:bg-amber-500/25 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-amber-100">
                <Swords className="h-4 w-4 text-amber-300" aria-hidden="true" />
                当作【决斗】
              </span>
              <span className="text-[11px] leading-relaxed text-amber-200/80">
                指定任意 1 名角色单挑决战（+2）。
              </span>
              {card.slug === 'jue_dou' && (
                <span className="mt-0.5 rounded bg-slate-950/60 px-1.5 py-0.5 text-[10px] text-amber-300">
                  原牌效果
                </span>
              )}
            </button>
          </div>
        </div>

        <footer className="flex justify-end border-t border-slate-700/70 bg-slate-950/60 px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-slate-600/70 bg-slate-800/70 px-4 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white"
          >
            取消
          </button>
        </footer>
      </motion.div>
    </div>
  );
}

export default LongdanChoiceModal;
