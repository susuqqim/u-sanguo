import { useMemo, useState } from 'react';
import type { CardInstance } from '@u3k/protocol';

export interface PlayableCombo {
  comboId: string;
  label: string;
  cardUids: string[];
  asSlug: string;
}

export interface CardHandProps {
  cards: CardInstance[];
  playableUids: string[];
  selectedUids?: string[];
  playableCombos?: PlayableCombo[];
  assetBaseUrl?: string;
  disabled?: boolean;
  onPlayCard: (uid: string) => void;
  onPlayCombo?: (combo: { cardUids: string[]; asSlug: string }) => void;
  onToggleSelect?: (uid: string) => void;
}

const CARD_WIDTH = 104;
const CARD_HEIGHT = (CARD_WIDTH * 7) / 5;

function cardSrc(assetBaseUrl: string | undefined, card: CardInstance): string {
  return `${assetBaseUrl ?? ''}/${card.assetPaths.webp1x}`;
}

/**
 * Bottom fan-shaped hand.
 *
 * Cards are rendered as the raw transparent 5:7 art asset — never wrapped in an
 * opaque tile background, so the rounded transparent corners stay visible.
 */
export function CardHand({
  cards,
  playableUids,
  selectedUids,
  playableCombos,
  assetBaseUrl,
  disabled = false,
  onPlayCard,
  onPlayCombo,
  onToggleSelect,
}: CardHandProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const playableSet = useMemo(() => new Set(playableUids), [playableUids]);
  const selectedSet = useMemo(() => new Set(selectedUids ?? []), [selectedUids]);

  const combos = playableCombos ?? [];
  const count = cards.length;
  const center = (count - 1) / 2;

  // Spread shrinks as the hand grows so the fan never runs off screen.
  const step = Math.min(74, Math.max(30, 720 / Math.max(count, 1)));
  const anglePer = Math.min(4.2, 26 / Math.max(count - 1, 1));

  const handleActivate = (uid: string) => {
    if (disabled) return;
    if (onToggleSelect) {
      onToggleSelect(uid);
      return;
    }
    onPlayCard(uid);
  };

  // With a selection handler present, a double click is the explicit "play" gesture.
  const handlePlayDirect = (uid: string) => {
    if (disabled) return;
    onPlayCard(uid);
  };

  return (
    <section
      aria-label="手牌区"
      className={`relative w-full select-none ${disabled ? 'pointer-events-none opacity-60' : ''}`}
      style={{ height: CARD_HEIGHT + 96 }}
    >
      {/* Quick combo bar (酒+杀 视同 酒杀 / 陷阵 等) sits above the fan */}
      {combos.length > 0 && (
        <div className="pointer-events-auto absolute inset-x-0 top-0 z-[1000] flex flex-wrap items-center justify-center gap-2 px-4">
          <span className="rounded-full border border-amber-400/40 bg-slate-950/80 px-2.5 py-1 text-[11px] tracking-widest text-amber-300/90">
            快捷组合
          </span>
          {combos.map((combo) => (
            <button
              key={combo.comboId}
              type="button"
              disabled={disabled}
              onClick={() => onPlayCombo?.({ cardUids: combo.cardUids, asSlug: combo.asSlug })}
              className="group flex items-center gap-2 rounded-full border border-amber-300/60 bg-gradient-to-r from-amber-500/25 via-orange-500/20 to-amber-500/25 px-4 py-1.5 text-sm font-semibold text-amber-100 shadow-[0_0_16px_rgba(251,191,36,0.35)] transition-all duration-200 hover:-translate-y-0.5 hover:border-amber-200 hover:shadow-[0_0_24px_rgba(251,191,36,0.65)] active:translate-y-0"
              title={`以 ${combo.asSlug} 结算`}
            >
              <span aria-hidden="true" className="text-base leading-none">
                ✦
              </span>
              <span>{combo.label}</span>
              <span className="rounded bg-slate-950/60 px-1.5 py-0.5 text-[10px] font-normal tracking-wide text-amber-200/80">
                视为 {combo.asSlug}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 h-full">
        {count === 0 && (
          <div className="absolute inset-x-0 bottom-16 text-center text-sm tracking-widest text-slate-500">
            手牌为空
          </div>
        )}

        {cards.map((card, index) => {
          const uid = card.uid;
          const playable = playableSet.has(uid);
          const selected = selectedSet.has(uid);
          const offset = index - center;
          const x = offset * step;
          const y = offset * offset * 2.6;
          const rotation = offset * anglePer;
          const hovered = hoveredIndex === index;
          // Cards further right sit on top, like a real fanned hand; hover wins.
          const zIndex = hovered ? 900 : index + 1;

          const glow = playable
            ? 'drop-shadow(0 0 1.5px rgba(253,230,138,0.95)) drop-shadow(0 0 9px rgba(251,191,36,0.9)) drop-shadow(0 0 20px rgba(245,158,11,0.45))'
            : 'drop-shadow(0 6px 10px rgba(0,0,0,0.55))';

          return (
            <div
              key={uid}
              className="absolute bottom-8 left-1/2 origin-bottom"
              style={{
                zIndex,
                transform: `translateX(-50%) translateX(${x}px) translateY(${y}px) rotate(${rotation}deg)`,
              }}
              onMouseEnter={() => setHoveredIndex(index)}
              onMouseLeave={() => setHoveredIndex((current) => (current === index ? null : current))}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() => handleActivate(uid)}
                onDoubleClick={() => {
                  if (onToggleSelect) handlePlayDirect(uid);
                }}
                onFocus={() => setHoveredIndex(index)}
                onBlur={() => setHoveredIndex((current) => (current === index ? null : current))}
                aria-pressed={onToggleSelect ? selected : undefined}
                aria-label={`${card.nameCn}${playable ? '（可出）' : '（不可出）'}${selected ? '，已选中' : ''}`}
                title={
                  onToggleSelect
                    ? `${card.nameCn} · 单击选中，双击出牌`
                    : card.nameCn
                }
                className={[
                  'group relative block origin-bottom transition-[transform,filter] duration-200 ease-out',
                  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300',
                  playable ? 'cursor-pointer' : 'cursor-not-allowed',
                  hovered && playable ? '-translate-y-8 scale-[1.14]' : '',
                  selected ? '-translate-y-6 scale-[1.06]' : '',
                ].join(' ')}
                style={{ width: CARD_WIDTH, height: CARD_HEIGHT }}
              >
                <img
                  src={cardSrc(assetBaseUrl, card)}
                  alt={card.nameCn}
                  draggable={false}
                  loading="lazy"
                  className={[
                    'h-full w-full object-contain transition-opacity duration-200',
                    playable ? 'opacity-100' : 'opacity-55 saturate-75',
                    playable && hovered ? 'opacity-100' : '',
                  ].join(' ')}
                  style={{ filter: glow }}
                />

                {/* Selected check chip — no opaque backdrop, keeps the transparent corners intact */}
                {selected && (
                  <span className="absolute -top-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full bg-amber-400 text-[13px] font-bold text-slate-900 shadow-[0_0_12px_rgba(251,191,36,0.9)]">
                    ✓
                  </span>
                )}

                {/* Playable hint dot on hover */}
                {playable && hovered && (
                  <span className="pointer-events-none absolute inset-x-0 -bottom-6 text-center text-[11px] font-medium tracking-widest text-amber-200 drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
                    {onToggleSelect ? '点击选中' : '点击出牌'}
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default CardHand;
