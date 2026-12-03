import { useEffect } from 'react';
import { motion } from 'framer-motion';
import { Flame, Swords, X } from 'lucide-react';
import type { CardInstance, MaskedStateView, PlayerPublicView } from '@u3k/protocol';
import { playSoundFx } from '../lib/soundFx';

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

/**
 * Lightweight carved tabletop tray (no full-screen dark backdrop!) anchored
 * cleanly above the hand so 赵云 picks 【酒杀】 or 【决斗】 without losing
 * sight of the board.
 */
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
      className="pointer-events-none fixed inset-x-0 bottom-[228px] z-[75] flex justify-center px-4"
      role="dialog"
      aria-label="赵云【龙胆】选择打出方式"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 10 }}
        transition={{ type: 'spring', stiffness: 320, damping: 24 }}
        className="u3k-tray pointer-events-auto flex items-center gap-4 rounded-2xl px-5 py-3.5"
      >
        <img
          src={cardUrl}
          alt={card.nameCn}
          draggable={false}
          className="u3k-phys-card h-[108px] w-[77px] shrink-0 object-contain"
        />

        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="u3k-serif text-sm font-bold tracking-wider">
                赵云 · 【龙胆】选择用法
              </h3>
              <p className="text-[11px] opacity-75">
                当前手牌【{card.nameCn}】，请选择作为【酒杀】或【决斗】打出
              </p>
            </div>
            <button
              type="button"
              onClick={onCancel}
              aria-label="放回手牌"
              className="u3k-plaque cursor-pointer rounded-lg p-1 opacity-75 transition hover:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={!canJiuSha}
              onClick={() => {
                playSoundFx('sha');
                onChoose('jiu_sha');
              }}
              className="u3k-btn-accent flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2 text-left text-xs font-bold transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Flame className="h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <div>当作【酒杀】</div>
                <div className="text-[10px] font-normal opacity-85">下家响应决战 +2</div>
              </div>
            </button>

            <button
              type="button"
              disabled={!canJueDou}
              onClick={() => {
                playSoundFx('sha');
                onChoose('jue_dou');
              }}
              className="u3k-btn-wood flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2 text-left text-xs font-bold transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Swords className="h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <div>当作【决斗】</div>
                <div className="text-[10px] font-normal opacity-85">指定 1 名角色单挑</div>
              </div>
            </button>

            <button
              type="button"
              onClick={onCancel}
              className="u3k-plaque cursor-pointer rounded-xl px-3 py-2 text-xs font-medium transition hover:brightness-105"
            >
              放回手牌
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

export default LongdanChoiceModal;
