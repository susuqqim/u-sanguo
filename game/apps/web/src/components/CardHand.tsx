import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Check, Sparkles } from 'lucide-react';
import type { CardInstance } from '@u3k/protocol';
import { cardSlugLabel } from '../lib/tableSkin';
import { playSoundFx } from '../lib/soundFx';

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
  /**
   * Anti-misclick tabletop gesture: click once to lift & preview, click again or
   * drag upward toward the center pile to toss & play. Defaults to true when
   * `onToggleSelect` is not supplied.
   */
  twoStepPlay?: boolean;
  /** Optional floating slim wooden tray anchored right above the hand fan. */
  floatingBar?: ReactNode;
  onPlayCard: (uid: string) => void;
  onPlayCombo?: (combo: { cardUids: string[]; asSlug: string }) => void;
  onToggleSelect?: (uid: string) => void;
}

const CARD_WIDTH = 114;
const CARD_HEIGHT = Math.round((CARD_WIDTH * 7) / 5); // 160px
const DRAG_TOSS_THRESHOLD_PX = 68;

function cardSrc(assetBaseUrl: string | undefined, card: CardInstance): string {
  if (/^https?:\/\//.test(card.assetPaths.webp1x) || card.assetPaths.webp1x.startsWith('/')) {
    return card.assetPaths.webp1x;
  }
  const base = (assetBaseUrl ?? '/assets/cards').replace(/\/+$/, '');
  return `${base}/${card.assetPaths.webp1x.replace(/^\/+/, '')}`;
}

/**
 * Upright foreground physical hand held close to the camera:
 * - Natural curved fan with organic overlap and realistic contact shadows
 * - Click once to raise & inspect card cleanly; click again or drag upward
 *   toward the table center to toss & play (zero misclicks!)
 * - Supports multi-select mode (`onToggleSelect`) so discards/responses happen
 *   directly in your real hand with zero black-screen modal
 * - Hovering a quick combo pill lifts both component physical cards together
 */
export function CardHand({
  cards,
  playableUids,
  selectedUids,
  playableCombos,
  assetBaseUrl,
  disabled = false,
  twoStepPlay = true,
  floatingBar,
  onPlayCard,
  onPlayCombo,
  onToggleSelect,
}: CardHandProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [armedUid, setArmedUid] = useState<string | null>(null);
  const [hoveredComboUids, setHoveredComboUids] = useState<string[]>([]);
  const [dragState, setDragState] = useState<{
    uid: string;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);

  const suppressNextClickRef = useRef(false);

  const playableSet = useMemo(() => new Set(playableUids), [playableUids]);
  const selectedSet = useMemo(() => new Set(selectedUids ?? []), [selectedUids]);
  const comboHighlightSet = useMemo(() => new Set(hoveredComboUids), [hoveredComboUids]);

  // Disarm if card leaves hand or becomes unplayable.
  useEffect(() => {
    if (armedUid && (!playableSet.has(armedUid) || !cards.some((c) => c.uid === armedUid))) {
      setArmedUid(null);
    }
  }, [armedUid, playableSet, cards]);

  // Escape key puts armed card back into hand.
  useEffect(() => {
    if (!armedUid) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setArmedUid(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [armedUid]);

  const combos = playableCombos ?? [];
  const count = cards.length;
  const center = (count - 1) / 2;

  // Dynamic spread keeps large hands (12+ cards) completely readable on 1280px+ desktop.
  const step = Math.min(82, Math.max(36, 760 / Math.max(count, 1)));
  const anglePer = Math.min(3.4, 22 / Math.max(count - 1, 1));

  const commitPlay = (uid: string) => {
    setArmedUid(null);
    playSoundFx('card');
    onPlayCard(uid);
  };

  const handleCardClick = (uid: string, playable: boolean) => {
    if (disabled) return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }

    if (onToggleSelect) {
      if (!playable) return;
      playSoundFx('select');
      onToggleSelect(uid);
      return;
    }

    if (!playable) {
      setArmedUid(null);
      return;
    }

    if (!twoStepPlay) {
      commitPlay(uid);
      return;
    }

    if (armedUid === uid) {
      commitPlay(uid);
    } else {
      playSoundFx('select');
      setArmedUid(uid);
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, uid: string, playable: boolean) => {
    if (disabled || !playable || onToggleSelect || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragState({
      uid,
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      dy: 0,
      moved: false,
    });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>, uid: string) => {
    if (!dragState || dragState.uid !== uid) return;
    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    const moved = dragState.moved || Math.hypot(dx, dy) > 8;
    setDragState({ ...dragState, dx, dy, moved });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>, uid: string) => {
    if (!dragState || dragState.uid !== uid) return;
    const wasDraggedUp = dragState.dy <= -DRAG_TOSS_THRESHOLD_PX;
    const wasMoved = dragState.moved;
    setDragState(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (wasDraggedUp) {
      suppressNextClickRef.current = true;
      commitPlay(uid);
    } else if (wasMoved) {
      suppressNextClickRef.current = true;
    }
  };

  return (
    <section
      aria-label="手牌区"
      className={`relative w-full select-none ${disabled ? 'pointer-events-none opacity-65' : ''}`}
      style={{ height: CARD_HEIGHT + 86 }}
      onContextMenu={(event) => {
        if (armedUid) {
          event.preventDefault();
          setArmedUid(null);
        }
      }}
    >
      {/* Floating slim wooden prompt bar & combo pills directly above the hand fan */}
      <div className="pointer-events-none absolute inset-x-0 -top-2 z-[950] flex flex-col items-center gap-2 px-4">
        {floatingBar && <div className="pointer-events-auto">{floatingBar}</div>}

        {combos.length > 0 && !disabled && (
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2">
            {combos.map((combo) => (
              <button
                key={combo.comboId}
                type="button"
                onMouseEnter={() => setHoveredComboUids(combo.cardUids)}
                onMouseLeave={() => setHoveredComboUids([])}
                onClick={() => {
                  setHoveredComboUids([]);
                  setArmedUid(null);
                  playSoundFx('sha');
                  onPlayCombo?.({ cardUids: combo.cardUids, asSlug: combo.asSlug });
                }}
                className="u3k-btn-accent inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-bold tracking-wide transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{combo.label}</span>
                <span className="rounded-full bg-black/20 px-1.5 py-0.5 text-[10px]">
                  视同【{cardSlugLabel(combo.asSlug)}】
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Physical Fanned Hand */}
      <div className="absolute inset-x-0 bottom-0 h-full">
        {count === 0 && (
          <div className="u3k-serif absolute inset-x-0 bottom-14 text-center text-sm tracking-[0.25em] opacity-50">
            手牌已空
          </div>
        )}

        {cards.map((card, index) => {
          const uid = card.uid;
          const playable = playableSet.has(uid);
          const selected = selectedSet.has(uid);
          const armed = armedUid === uid;
          const comboLit = comboHighlightSet.has(uid);
          const hovered = hoveredIndex === index;
          const isDragging = dragState?.uid === uid && dragState.moved;
          const readyToDrop = isDragging && (dragState?.dy ?? 0) <= -DRAG_TOSS_THRESHOLD_PX;

          const offset = index - center;
          const x = offset * step;
          const y = offset * offset * 1.45;
          const rotation = offset * anglePer;

          const zIndex = isDragging
            ? 980
            : armed
              ? 940
              : hovered
                ? 920
                : selected || comboLit
                  ? 500 + index
                  : index + 1;

          const liftY = isDragging
            ? dragState!.dy - 24
            : armed
              ? -44
              : selected || comboLit
                ? -26
                : hovered && playable
                  ? -22
                  : hovered
                    ? -10
                    : playable
                      ? -6
                      : 4;

          const liftX = isDragging ? dragState!.dx : 0;
          const finalRotate = isDragging
            ? Math.max(-14, Math.min(14, (dragState?.dx ?? 0) * 0.08))
            : armed || (hovered && playable)
              ? 0
              : rotation;
          const finalScale = isDragging ? 1.12 : armed ? 1.2 : hovered && playable ? 1.12 : selected ? 1.06 : 1;

          const cardFilter = readyToDrop
            ? 'drop-shadow(0 0 14px rgba(234,179,8,0.95)) drop-shadow(0 26px 28px rgba(0,0,0,0.52))'
            : armed || selected || comboLit
              ? 'drop-shadow(0 0 10px rgba(217,140,28,0.85)) var(--u3k-card-shadow-lift)'
              : playable
                ? 'drop-shadow(0 0 4px rgba(235,175,65,0.55)) var(--u3k-card-shadow)'
                : 'var(--u3k-card-shadow)';

          return (
            <div
              key={uid}
              className="absolute bottom-6 left-1/2 origin-bottom"
              style={{
                zIndex,
                transform: `translateX(-50%) translateX(${x + liftX}px) translateY(${y + liftY}px) rotate(${finalRotate}deg) scale(${finalScale})`,
                transition: isDragging
                  ? 'none'
                  : 'transform 200ms cubic-bezier(0.18, 0.9, 0.24, 1)',
              }}
              onMouseEnter={() => setHoveredIndex(index)}
              onMouseLeave={() => setHoveredIndex((curr) => (curr === index ? null : curr))}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() => handleCardClick(uid, playable)}
                onPointerDown={(event) => handlePointerDown(event, uid, playable)}
                onPointerMove={(event) => handlePointerMove(event, uid)}
                onPointerUp={(event) => handlePointerUp(event, uid)}
                onFocus={() => setHoveredIndex(index)}
                onBlur={() => setHoveredIndex((curr) => (curr === index ? null : curr))}
                aria-pressed={onToggleSelect ? selected : armed}
                aria-label={`${card.nameCn}${playable ? '（可打出）' : '（当前不可出）'}${
                  armed ? '，已挑起待打出' : selected ? '，已选中' : ''
                }`}
                className={`relative block focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-400 ${
                  playable ? 'cursor-pointer' : 'cursor-not-allowed'
                }`}
                style={{ width: CARD_WIDTH, height: CARD_HEIGHT, touchAction: 'none' }}
              >
                <img
                  src={cardSrc(assetBaseUrl, card)}
                  alt={card.nameCn}
                  draggable={false}
                  className={`h-full w-full object-contain transition-opacity duration-200 ${
                    playable ? 'opacity-100' : 'opacity-55 saturate-75'
                  }`}
                  style={{ filter: cardFilter }}
                />

                {/* Multi-select wax check seal */}
                {selected && (
                  <span className="absolute -right-1.5 -top-1.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-amber-100 bg-amber-500 text-stone-950 shadow-lg">
                    <Check className="h-4 w-4" strokeWidth={3} />
                  </span>
                )}

                {/* Armed confirmation hint floating right over the lifted card */}
                {armed && !isDragging && (
                  <span className="u3k-btn-accent u3k-serif pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-3 py-1 text-[11px] font-bold tracking-wider shadow-lg">
                    再点或上拖打出
                  </span>
                )}

                {/* Drag toss release indicator */}
                {readyToDrop && (
                  <span className="u3k-btn-accent u3k-serif pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-3 py-1 text-[11px] font-bold tracking-wider shadow-lg">
                    松手甩入牌堆！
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
