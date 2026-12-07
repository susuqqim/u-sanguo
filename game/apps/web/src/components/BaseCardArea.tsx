import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type {
  BaseCardState,
  CardInstance,
  ChallengeState,
  ChooseColorPrompt,
  Direction,
  MonoColor,
} from '@u3k/protocol';
import { MONO_COLOR_META } from '../lib/tableSkin';
import { playSoundFx } from '../lib/soundFx';

export interface BaseCardAreaProps {
  baseCard: BaseCardState;
  challenge: ChallengeState | null;
  direction: Direction;
  deckCount: number;
  discardCount: number;
  cardBackPath: string;
  assetBaseUrl?: string;
  canDraw: boolean;
  canDeclareWushuang: boolean;
  onDraw: () => void;
  onDeclareWushuang: () => void;
  /** Optional physical discard top card to seed realistic scatter pile. */
  topDiscard?: CardInstance | null;
  /** Flight origin delta (px relative to center) for newly tossed base card. */
  tossOrigin?: { dx: number; dy: number } | null;
  /** Diegetic CHOOSE_COLOR prompt: fans 4 physical wooden color chips directly over center. */
  colorPrompt?: ChooseColorPrompt | null;
  onChooseColor?: (color: MonoColor) => void;
}

interface PileCardEntry {
  key: string;
  card: CardInstance;
  angle: number;
  dx: number;
  dy: number;
}

function assetUrl(assetBaseUrl: string | undefined, path: string): string {
  if (/^https?:\/\//.test(path) || path.startsWith('/')) return path;
  const base = (assetBaseUrl ?? '/assets/cards').replace(/\/+$/, '');
  return `${base}/${path.replace(/^\/+/, '')}`;
}

/** Deterministic organic scatter angle/offset from card uid so cards feel physically tossed. */
function scatterForUid(uid: string): { angle: number; dx: number; dy: number } {
  let hash = 2166136261;
  for (let i = 0; i < uid.length; i += 1) {
    hash ^= uid.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const angle = ((Math.abs(hash) % 19) - 9) * 0.9; // -8.1° .. +8.1°
  const dx = ((Math.abs(hash >> 5) % 11) - 5) * 1.1;
  const dy = ((Math.abs(hash >> 10) % 9) - 4) * 1.0;
  return { angle, dx, dy };
}

/**
 * Center of the 2.5D tabletop:
 * - Real 3D-thickness physical draw deck (height scales with deckCount)
 * - Real scattered discard/base card pile showing previous cards peeking underneath
 * - Painted/embossed tabletop direction compass ring tinted to the effective base color
 * - Physical lacquered challenge token & wax Wushuang seal
 * - Diegetic 4-color enameled wooden chips when CHOOSE_COLOR is active
 */
export function BaseCardArea({
  baseCard,
  challenge,
  direction,
  deckCount,
  discardCount,
  cardBackPath,
  assetBaseUrl,
  canDraw,
  canDeclareWushuang,
  onDraw,
  onDeclareWushuang,
  topDiscard,
  tossOrigin,
  colorPrompt,
  onChooseColor,
}: BaseCardAreaProps) {
  const [pileHistory, setPileHistory] = useState<PileCardEntry[]>([]);
  const lastCardUidRef = useRef<string | null>(null);

  // Maintain rolling last-5 physically stacked cards in the center discard/base pile.
  const activeCard = baseCard.card ?? topDiscard ?? null;
  useEffect(() => {
    if (!activeCard) {
      lastCardUidRef.current = null;
      setPileHistory([]);
      return;
    }
    if (lastCardUidRef.current === activeCard.uid) return;
    lastCardUidRef.current = activeCard.uid;
    const scatter = scatterForUid(activeCard.uid);
    setPileHistory((prev) => {
      const filtered = prev.filter((item) => item.card.uid !== activeCard.uid);
      return [
        ...filtered.slice(-4),
        {
          key: `${activeCard.uid}_${Date.now()}`,
          card: activeCard,
          ...scatter,
        },
      ];
    });
  }, [activeCard]);

  const colorMeta = baseCard.effectiveColor ? MONO_COLOR_META[baseCard.effectiveColor] : null;
  const ringHex = colorMeta?.hex ?? '#9c7c52';
  const ringRgb = colorMeta?.rgb ?? '156, 124, 82';
  const isCw = direction === 'cw';
  const challengeActive = challenge?.active === true;

  // Real stacked edge thickness: 2..10 layers proportional to remaining deck cards.
  const deckLayers = deckCount === 0 ? 0 : Math.min(10, Math.max(2, Math.ceil(deckCount / 11)));
  const cardBackSrc = assetUrl(assetBaseUrl, cardBackPath);

  const originDx = tossOrigin?.dx ?? 0;
  const originDy = tossOrigin?.dy ?? 150;

  return (
    <section
      aria-label="牌桌中央区"
      className="relative flex flex-col items-center justify-center select-none"
    >
      {/* Painted tabletop direction compass & subtle active base-color tint */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
        style={{ width: 390, height: 248 }}
      >
        <div
          className="absolute inset-0 rounded-full transition-all duration-500"
          style={{
            background: `radial-gradient(ellipse at center, rgba(${ringRgb}, 0.16) 0%, rgba(${ringRgb}, 0.05) 48%, transparent 74%)`,
          }}
        />
        <svg
          viewBox="0 0 390 248"
          className="h-full w-full overflow-visible opacity-75"
          aria-hidden="true"
        >
          <ellipse
            cx="195"
            cy="124"
            rx="178"
            ry="112"
            fill="none"
            stroke={ringHex}
            strokeOpacity="0.45"
            strokeWidth="1.8"
            strokeDasharray="8 8"
          />
          <ellipse
            cx="195"
            cy="124"
            rx="164"
            ry="101"
            fill="none"
            stroke={ringHex}
            strokeOpacity="0.22"
            strokeWidth="1"
          />
        </svg>

        {/* Rotating engraved direction arrow ring */}
        <svg
          viewBox="0 0 240 240"
          className={`pointer-events-none absolute left-1/2 top-1/2 h-[220px] w-[220px] -translate-x-1/2 -translate-y-1/2 opacity-55 ${
            isCw ? 'u3k-compass-cw' : 'u3k-compass-ccw'
          }`}
        >
          <defs>
            <marker
              id="u3k-dir-arrow"
              viewBox="0 0 10 10"
              refX="6"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 8 5 L 0 9 z" fill={ringHex} />
            </marker>
          </defs>
          {isCw ? (
            <>
              <path
                d="M 120 14 A 106 106 0 0 1 215 74"
                fill="none"
                stroke={ringHex}
                strokeWidth="2.2"
                strokeLinecap="round"
                markerEnd="url(#u3k-dir-arrow)"
              />
              <path
                d="M 120 226 A 106 106 0 0 1 25 166"
                fill="none"
                stroke={ringHex}
                strokeWidth="2.2"
                strokeLinecap="round"
                markerEnd="url(#u3k-dir-arrow)"
              />
            </>
          ) : (
            <>
              <path
                d="M 120 14 A 106 106 0 0 0 25 74"
                fill="none"
                stroke={ringHex}
                strokeWidth="2.2"
                strokeLinecap="round"
                markerEnd="url(#u3k-dir-arrow)"
              />
              <path
                d="M 120 226 A 106 106 0 0 0 215 166"
                fill="none"
                stroke={ringHex}
                strokeWidth="2.2"
                strokeLinecap="round"
                markerEnd="url(#u3k-dir-arrow)"
              />
            </>
          )}
        </svg>
      </div>

      {/* Main horizontal physical tabletop props: 3D Deck + Scattered Base Pile + Tokens */}
      <div className="relative z-10 flex items-center justify-center gap-10">
        {/* LEFT: Physical 3D-Thickness Draw Deck */}
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            disabled={!canDraw}
            onClick={() => {
              playSoundFx('draw');
              onDraw();
            }}
            aria-label={canDraw ? `点击牌堆摸 1 张牌，剩余 ${deckCount} 张` : `牌堆剩余 ${deckCount} 张`}
            className={`group relative h-[132px] w-[94px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-400 ${
              canDraw ? 'cursor-pointer' : 'cursor-default'
            }`}
          >
            {deckCount === 0 ? (
              <div className="u3k-stitch-frame flex h-full w-full items-center justify-center rounded-xl text-xs opacity-60">
                空牌堆
              </div>
            ) : (
              <>
                {/* Ground contact shadow under deck */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 translate-y-[4px] rounded-xl bg-black/35 blur-[6px]"
                />
                {/* Stacked paper-edge thickness layers */}
                {Array.from({ length: deckLayers }).map((_, idx) => (
                  <div
                    key={idx}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-[9px]"
                    style={{
                      transform: `translateY(${-idx * 1.8}px)`,
                      background: idx % 2 === 0 ? 'var(--u3k-deck-edge-a)' : 'var(--u3k-deck-edge-b)',
                      border: '1px solid rgba(90, 66, 36, 0.35)',
                    }}
                  />
                ))}
                {/* Top face-down physical card */}
                <img
                  src={cardBackSrc}
                  alt="牌堆"
                  draggable={false}
                  className={`u3k-phys-card absolute inset-0 h-full w-full object-contain transition-transform duration-200 ${
                    canDraw ? 'group-hover:-translate-y-2.5 group-hover:-rotate-2' : ''
                  }`}
                  style={{
                    transform: `translateY(${-deckLayers * 1.8 - 1}px)`,
                    filter: canDraw
                      ? 'drop-shadow(0 0 12px rgba(217, 155, 40, 0.55)) var(--u3k-card-shadow)'
                      : undefined,
                  }}
                />
              </>
            )}

            {/* Carved corner counter chip */}
            <span className="u3k-plaque-strong absolute -bottom-2 -right-2 z-20 min-w-[2rem] rounded-full px-2 py-0.5 text-center text-xs font-bold tabular-nums">
              {deckCount}
            </span>
          </button>

          <span className="text-[11px] font-medium tracking-wider opacity-75">
            {canDraw ? '点牌堆摸 1 张' : '牌堆'}
          </span>
        </div>

        {/* CENTER: Physical Scattered Discard / Base Card Pile */}
        <div className="relative flex flex-col items-center">
          <div className="relative h-[162px] w-[116px]">
            {pileHistory.length === 0 ? (
              <div className="u3k-stitch-frame flex h-full w-full flex-col items-center justify-center rounded-xl text-xs opacity-65">
                <span className="u3k-serif text-sm font-bold">基准牌</span>
                <span className="mt-1 text-[10px] opacity-75">等待翻开</span>
              </div>
            ) : (
              <AnimatePresence initial={false}>
                {pileHistory.map((entry, idx) => {
                  const isTop = idx === pileHistory.length - 1;
                  return (
                    <motion.img
                      key={entry.key}
                      src={assetUrl(assetBaseUrl, entry.card.assetPaths.webp1x)}
                      alt={isTop ? `当前基准牌：${entry.card.nameCn}` : entry.card.nameCn}
                      draggable={false}
                      initial={
                        isTop
                          ? {
                              x: originDx,
                              y: originDy,
                              scale: 1.24,
                              rotate: entry.angle - 14,
                              opacity: 0.72,
                            }
                          : false
                      }
                      animate={{
                        x: entry.dx,
                        y: entry.dy,
                        scale: 1,
                        rotate: entry.angle,
                        opacity: isTop ? 1 : 0.88,
                      }}
                      transition={{
                        type: 'spring',
                        stiffness: 290,
                        damping: 24,
                        mass: 0.85,
                      }}
                      className="u3k-phys-card absolute inset-0 h-full w-full object-contain"
                      style={{
                        zIndex: idx + 1,
                        filter: isTop
                          ? `drop-shadow(0 12px 18px rgba(0, 0, 0, 0.42)) drop-shadow(0 0 12px rgba(${ringRgb}, 0.35))`
                          : undefined,
                      }}
                    />
                  );
                })}
              </AnimatePresence>
            )}

            {/* 吕布【无双】仅留色 physical stamp */}
            {baseCard.card && !baseCard.matchContent && (
              <span
                title="吕布【无双】：本张基准牌仅颜色生效，牌面内容不匹配"
                className="u3k-serif u3k-seal-stamp absolute -left-4 -top-2 z-30 rounded-md border-2 border-amber-200 bg-gradient-to-br from-fuchsia-800 to-purple-950 px-2 py-0.5 text-[11px] font-bold tracking-widest text-amber-50 shadow-lg"
              >
                仅留色
              </span>
            )}

            {/* 视同/当作转化 stamp when effectiveSlug differs from printed card art */}
            {baseCard.card &&
              baseCard.effectiveSlug &&
              !baseCard.card.assetPaths.webp1x.includes(baseCard.effectiveSlug) && (
                <span
                  title={`本张基准牌通过技能视同【${baseCard.card.nameCn}】结算与匹配`}
                  className="u3k-serif u3k-seal-stamp absolute -right-4 -top-2 z-30 whitespace-nowrap rounded-md border-2 border-amber-200 bg-gradient-to-br from-amber-700 to-amber-950 px-2 py-0.5 text-[11px] font-bold tracking-wider text-amber-50 shadow-lg"
                >
                  视为{baseCard.card.nameCn}
                </span>
              )}
          </div>

          {/* Subtle engraved caption underneath pile */}
          <div className="u3k-plaque mt-3 flex items-center gap-2 rounded-full px-3 py-1 text-[11px]">
            <span
              className="h-2.5 w-2.5 rounded-full border border-white/60 shadow-sm"
              style={{ backgroundColor: ringHex }}
            />
            <span className="u3k-serif font-bold">
              {colorMeta ? `${colorMeta.fullCn}` : '基准色待定'}
              {baseCard.card ? ` · ${baseCard.card.nameCn}` : ''}
              {!baseCard.matchContent ? '（仅色）' : ''}
            </span>
            <span className="opacity-35">|</span>
            <span className="opacity-75">
              {isCw ? '顺时针 ↻' : '逆时针 ↺'} · 弃牌 {discardCount}
            </span>
          </div>
        </div>

        {/* RIGHT: Physical Tabletop Tokens (Color Disc / Challenge Token / Wushuang Seal) */}
        <div className="flex min-w-[96px] flex-col items-center gap-3">
          {/* Challenge lacquered crimson-and-brass medallion when active */}
          {challengeActive && challenge ? (
            <div className="flex flex-col items-center gap-1.5">
              <div
                className="u3k-seal-stamp flex h-20 w-20 flex-col items-center justify-center rounded-full border-[3px] border-amber-200 bg-gradient-to-br from-rose-700 via-red-800 to-red-950 text-amber-50 shadow-[0_10px_24px_rgba(120,16,16,0.55),inset_0_2px_6px_rgba(255,220,165,0.35)]"
                title={
                  challenge.onlyWeijisifuAllowed
                    ? '危机四伏后仅可继续打出【危机四伏】'
                    : '决战进行中：可出【酒杀】/【酒+杀】/【闪】/【危机四伏】'
                }
              >
                <span className="u3k-serif text-xs font-bold tracking-widest opacity-90">
                  {challenge.kind === 'duel' ? '决斗' : '决战'}
                </span>
                <span className="text-2xl font-black leading-none tabular-nums">
                  +{challenge.penalty}
                </span>
              </div>
              <span className="u3k-plaque rounded-full px-2.5 py-0.5 text-[10px] font-semibold">
                {challenge.onlyWeijisifuAllowed ? '仅可跟【危机四伏】' : '跟酒杀 / 闪 / 危机四伏'}
              </span>
            </div>
          ) : (
            /* Tactile Base Color Disc resting on table */
            <div className="flex flex-col items-center gap-1.5">
              <div
                className="flex h-16 w-16 flex-col items-center justify-center rounded-full border-[3px] shadow-[0_8px_18px_rgba(0,0,0,0.32),inset_0_2px_5px_rgba(255,255,255,0.3)] transition-all duration-300"
                style={{
                  background: colorMeta
                    ? colorMeta.chipBg
                    : 'linear-gradient(145deg, #8b7b66, #5e503f)',
                  borderColor: colorMeta?.chipBorder ?? '#d8ccb8',
                  color: colorMeta?.chipText ?? '#faf4e8',
                }}
              >
                <span className="u3k-serif text-xl font-black leading-none">
                  {colorMeta ? colorMeta.cn : '色'}
                </span>
              </div>
              <span className="text-[11px] font-medium opacity-70">基准色筹码</span>
            </div>
          )}

          {/* Tactile Wushuang wax seal button when player can declare */}
          {canDeclareWushuang && (
            <button
              type="button"
              onClick={() => {
                playSoundFx('wushuang');
                onDeclareWushuang();
              }}
              className="u3k-serif cursor-pointer rounded-full border-2 border-amber-200 bg-gradient-to-b from-rose-600 via-red-700 to-red-900 px-4 py-2 text-sm font-black tracking-[0.2em] text-amber-50 shadow-[0_8px_22px_rgba(160,24,28,0.5)] transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0"
            >
              宣告无双！
            </button>
          )}
        </div>
      </div>

      {/* DIEGETIC CHOOSE_COLOR: 4 physical enameled color chips fanning right over the base pile */}
      <AnimatePresence>
        {colorPrompt && onChooseColor && (
          <motion.div
            key={colorPrompt.id}
            initial={{ opacity: 0, scale: 0.9, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.92, y: 8 }}
            transition={{ type: 'spring', stiffness: 320, damping: 24 }}
            className="u3k-tray absolute -top-24 left-1/2 z-40 -translate-x-1/2 rounded-2xl px-5 py-3.5 text-center"
            role="dialog"
            aria-label={colorPrompt.title}
          >
            <p className="u3k-serif text-sm font-bold tracking-wider">{colorPrompt.title}</p>
            <p className="mt-0.5 text-[11px] opacity-75">{colorPrompt.description}</p>
            <div className="mt-3 flex items-center justify-center gap-3">
              {colorPrompt.allowedColors.map((color) => {
                const meta = MONO_COLOR_META[color];
                return (
                  <button
                    key={color}
                    type="button"
                    onClick={() => {
                      playSoundFx('chip');
                      onChooseColor(color);
                    }}
                    className="group flex h-14 w-14 cursor-pointer flex-col items-center justify-center rounded-full border-[3px] shadow-[0_8px_18px_rgba(0,0,0,0.34),inset_0_2px_4px_rgba(255,255,255,0.35)] transition hover:-translate-y-1.5 hover:scale-110 active:scale-95"
                    style={{
                      background: meta.chipBg,
                      borderColor: meta.chipBorder,
                      color: meta.chipText,
                    }}
                    aria-label={`选择${meta.fullCn}`}
                  >
                    <span className="u3k-serif text-lg font-black leading-none">{meta.cn}</span>
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

export default BaseCardArea;
