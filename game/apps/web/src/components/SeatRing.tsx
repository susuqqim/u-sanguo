import { useMemo, useState } from 'react';
import { Bot, Check, Lock, WifiOff } from 'lucide-react';
import type {
  Direction,
  Faction,
  GameModeId,
  GeneralInfo,
  PlayerId,
  PlayerPublicView,
} from '@u3k/protocol';
import { CARD_BACK_ASSET, IDENTITY_ASSETS, createCardInstance } from '@u3k/rules-pack';
import { playSoundFx } from '../lib/soundFx';

export interface SeatRingProps {
  players: PlayerPublicView[];
  currentPlayerId: string;
  waitingForPlayerId: string | null;
  viewerId: string | null;
  assetBaseUrl?: string;
  direction?: Direction;
  mode?: GameModeId;
  /** `'horseshoe'` places seats around the 2.5D tabletop perimeter; `'row'` keeps a compact strip for Sandbox. */
  layout?: 'horseshoe' | 'row';
  /** Direct tabletop target selection (CHOOSE_TARGET). */
  selectableTargetIds?: PlayerId[];
  selectedTargetIds?: PlayerId[];
  onSelectTarget?: (playerId: PlayerId) => void;
  onCatchWushuang?: (targetId: string) => void;
  onInspectGeneral?: (general: GeneralInfo) => void;
}

export interface SeatAnchor {
  /** Percentage along tabletop width (0..100). */
  x: number;
  /** Percentage along tabletop height (0..100). */
  y: number;
  side: 'left' | 'top' | 'right' | 'bottom';
}

const DEFAULT_ASSET_BASE_URL = '/assets/cards';

const SHANDIAN_WEBP_1X = createCardInstance('shandian_wild').assetPaths.webp1x;

const FACTION_SEAL: Record<Faction, { bg: string; border: string; text: string }> = {
  wei: { bg: '#1e4f8a', border: '#93c5fd', text: '#eff6ff' },
  shu: { bg: '#a3262a', border: '#fca5a5', text: '#fef2f2' },
  wu: { bg: '#1b6d46', border: '#86efac', text: '#f0fdf4' },
  qun: { bg: '#8a6220', border: '#fcd34d', text: '#fffbeb' },
};

const SKILL_TYPE_LABEL: Record<string, string> = {
  normal: '普通技',
  limited: '限定技',
  locked: '锁定技',
};

function resolveAssetUrl(assetBaseUrl: string | undefined, path: string): string {
  if (/^https?:\/\//.test(path) || path.startsWith('/')) return path;
  const base = (assetBaseUrl ?? DEFAULT_ASSET_BASE_URL).replace(/\/+$/, '');
  return `${base}/${path.replace(/^\/+/, '')}`;
}

/**
 * Order opponents strictly counter-clockwise starting immediately after
 * `viewerId` (so index 0 is ccw-next / right-hand seat, and last index is
 * ccw-previous / left-hand seat).
 */
export function orderOpponentsCounterClockwise(
  players: PlayerPublicView[],
  viewerId: string | null,
): PlayerPublicView[] {
  const sorted = [...players].sort((a, b) => a.seatIndex - b.seatIndex);
  if (!viewerId) return sorted;
  const selfIdx = sorted.findIndex((p) => p.id === viewerId);
  if (selfIdx < 0) return sorted;

  const result: PlayerPublicView[] = [];
  for (let offset = 1; offset < sorted.length; offset += 1) {
    result.push(sorted[(selfIdx + offset) % sorted.length]!);
  }
  return result;
}

/**
 * Horseshoe coordinates around the 2.5D tabletop perimeter for 1..7 opponents,
 * ordered counter-clockwise: Right (下家 in ccw) → Top (对家) → Left (上家 in ccw).
 */
const HORSESHOE_SLOTS: Record<number, SeatAnchor[]> = {
  1: [{ x: 50, y: 15, side: 'top' }],
  2: [
    { x: 75, y: 19, side: 'right' },
    { x: 25, y: 19, side: 'left' },
  ],
  3: [
    { x: 86, y: 46, side: 'right' },
    { x: 50, y: 14, side: 'top' },
    { x: 14, y: 46, side: 'left' },
  ],
  4: [
    { x: 87, y: 48, side: 'right' },
    { x: 66, y: 14, side: 'top' },
    { x: 34, y: 14, side: 'top' },
    { x: 13, y: 48, side: 'left' },
  ],
  5: [
    { x: 88, y: 50, side: 'right' },
    { x: 73, y: 15, side: 'top' },
    { x: 50, y: 12, side: 'top' },
    { x: 27, y: 15, side: 'top' },
    { x: 12, y: 50, side: 'left' },
  ],
  6: [
    { x: 88, y: 60, side: 'right' },
    { x: 84, y: 24, side: 'right' },
    { x: 63, y: 12, side: 'top' },
    { x: 37, y: 12, side: 'top' },
    { x: 16, y: 24, side: 'left' },
    { x: 12, y: 60, side: 'left' },
  ],
  7: [
    { x: 89, y: 61, side: 'right' },
    { x: 85, y: 25, side: 'right' },
    { x: 67, y: 12, side: 'top' },
    { x: 50, y: 11, side: 'top' },
    { x: 33, y: 12, side: 'top' },
    { x: 15, y: 25, side: 'left' },
    { x: 11, y: 61, side: 'left' },
  ],
};

/** Compute the physical anchor of any player on the 2.5D tabletop (used for card flight trajectories). */
export function getSeatAnchor(
  players: PlayerPublicView[],
  viewerId: string | null,
  targetId: string | null | undefined,
): SeatAnchor {
  if (!targetId || targetId === viewerId) {
    return { x: 50, y: 92, side: 'bottom' };
  }
  const ordered = orderOpponentsCounterClockwise(players, viewerId);
  const idx = ordered.findIndex((p) => p.id === targetId);
  if (idx < 0) return { x: 50, y: 15, side: 'top' };
  const slots = HORSESHOE_SLOTS[Math.min(7, ordered.length)] ?? HORSESHOE_SLOTS[3]!;
  return slots[idx] ?? { x: 50, y: 15, side: 'top' };
}

interface PhysicalSeatProps {
  player: PlayerPublicView;
  isCurrent: boolean;
  isWaiting: boolean;
  relationTag: string | null;
  side: SeatAnchor['side'];
  mode?: GameModeId;
  assetBaseUrl?: string;
  compact?: boolean;
  isSelectable: boolean;
  isSelected: boolean;
  onSelectTarget?: (playerId: PlayerId) => void;
  onCatchWushuang?: (targetId: string) => void;
  onInspectGeneral?: (general: GeneralInfo) => void;
}

function PhysicalSeat({
  player,
  isCurrent,
  isWaiting,
  relationTag,
  side,
  mode,
  assetBaseUrl,
  compact = false,
  isSelectable,
  isSelected,
  onSelectTarget,
  onCatchWushuang,
  onInspectGeneral,
}: PhysicalSeatProps) {
  const [hovered, setHovered] = useState(false);

  const general = player.general;
  const cardBackUrl = resolveAssetUrl(assetBaseUrl, CARD_BACK_ASSET.webp1x);
  const shandianUrl = resolveAssetUrl(assetBaseUrl, SHANDIAN_WEBP_1X);
  const generalCardUrl = general ? resolveAssetUrl(assetBaseUrl, general.assetPaths.webp1x) : null;

  const markerCards = useMemo(
    () => Object.values(player.markers).flat().slice(0, 4),
    [player.markers],
  );
  const totalMarkers = useMemo(
    () => Object.values(player.markers).reduce((sum, list) => sum + list.length, 0),
    [player.markers],
  );

  const visibleHand = player.visibleHand ?? [];
  const hasVisibleHand = visibleHand.length > 0;
  const fanCount = hasVisibleHand
    ? Math.min(6, visibleHand.length)
    : Math.min(7, Math.max(0, player.handCount));

  const identityAssetUrl =
    player.identity && player.identityRevealed
      ? resolveAssetUrl(assetBaseUrl, IDENTITY_ASSETS[player.identity].paths.webp1x)
      : null;
  const showPhysicalIdentity = mode === 'identity_team' || Boolean(player.identity);

  const cardW = compact ? 64 : 84;
  const cardH = Math.round((cardW * 7) / 5);

  const handlePrimaryClick = () => {
    if (isSelectable && onSelectTarget) {
      playSoundFx('chip');
      onSelectTarget(player.id);
      return;
    }
    if (general && onInspectGeneral) {
      playSoundFx('select');
      onInspectGeneral(general);
    }
  };

  // Tooltip anchors inward toward the table center so it never clips off-screen.
  const tooltipPos =
    side === 'left'
      ? 'left-full top-0 ml-3'
      : side === 'right'
        ? 'right-full top-0 mr-3'
        : 'left-1/2 top-full -translate-x-1/2 mt-2';

  const factionSeal = general ? FACTION_SEAL[general.faction] : null;

  return (
    <div
      className={`group relative flex flex-col items-center select-none transition-transform duration-200 ${
        player.hasLeftGame ? 'opacity-55 saturate-50' : ''
      } ${isSelectable ? 'cursor-pointer' : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-current={isCurrent ? 'true' : undefined}
    >
      {/* Active turn / waiting tabletop light halo directly on the cloth/wood */}
      {(isCurrent || isWaiting || isSelectable || isSelected) && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute -inset-3 rounded-2xl transition-all duration-300 ${
            isSelected
              ? 'ring-2 ring-amber-400 bg-amber-400/20 shadow-[0_0_28px_rgba(245,158,11,0.55)]'
              : isSelectable
                ? 'u3k-target-pulse bg-amber-400/12'
                : isWaiting
                  ? 'ring-2 ring-amber-400/80 bg-amber-400/12 shadow-[0_0_26px_rgba(245,158,11,0.38)]'
                  : 'ring-1 ring-amber-500/60 bg-amber-500/8 shadow-[0_0_22px_rgba(217,119,6,0.28)]'
          }`}
        />
      )}

      {/* Opponent fanned physical hand resting behind their general card */}
      {fanCount > 0 && (
        <div
          className="pointer-events-none relative -mb-3 flex items-end justify-center"
          style={{ width: compact ? 116 : 148, height: compact ? 38 : 48 }}
          aria-label={`持有 ${player.handCount} 张手牌`}
        >
          {Array.from({ length: fanCount }).map((_, idx) => {
            const mid = (fanCount - 1) / 2;
            const offset = idx - mid;
            const rot = offset * 7;
            const tx = offset * (compact ? 11 : 14);
            const ty = Math.abs(offset) * 1.8;
            const faceCard = hasVisibleHand ? visibleHand[idx] : undefined;
            const imgSrc = faceCard
              ? resolveAssetUrl(assetBaseUrl, faceCard.assetPaths.webp1x)
              : cardBackUrl;
            return (
              <img
                key={faceCard ? faceCard.uid : `back_${idx}`}
                src={imgSrc}
                alt={faceCard ? faceCard.nameCn : '暗牌'}
                draggable={false}
                className="u3k-phys-card absolute bottom-0 left-1/2 max-w-none rounded-[4px] object-contain"
                style={{
                  width: compact ? 28 : 36,
                  height: compact ? 39 : 50,
                  transform: `translateX(-50%) translateX(${tx}px) translateY(${ty}px) rotate(${rot}deg)`,
                  zIndex: idx + 1,
                }}
              />
            );
          })}
          {player.handCount > fanCount && (
            <span
              className="u3k-plaque-strong absolute -right-1 bottom-0.5 z-20 rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums"
              title={`共 ${player.handCount} 张手牌`}
            >
              +{player.handCount - fanCount}
            </span>
          )}
        </div>
      )}

      {/* Core physical tabletop assembly: General Card + tucked Lightning / Markers / Identity */}
      <div className="relative flex items-center justify-center">
        {/* Tucked ZhouTai 【不屈】 physical marker cards peeking beneath left/bottom edge */}
        {markerCards.length > 0 && (
          <div
            className="pointer-events-none absolute -left-5 bottom-1 z-0 flex flex-col"
            title={`武将标记 × ${totalMarkers}`}
          >
            {markerCards.map((card, i) => (
              <img
                key={card.uid}
                src={resolveAssetUrl(assetBaseUrl, card.assetPaths.webp1x)}
                alt={card.nameCn}
                draggable={false}
                className="u3k-phys-card w-9 rounded-[4px] object-contain"
                style={{
                  marginTop: i === 0 ? 0 : -34,
                  transform: `rotate(${-18 - i * 6}deg)`,
                }}
              />
            ))}
          </div>
        )}

        {/* Physical General Card laid on the table (rotates 90° when chained; 3D flips when flipped!) */}
        <button
          type="button"
          onClick={handlePrimaryClick}
          className={`relative z-10 flex items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-400 ${
            isSelectable ? 'cursor-pointer' : general ? 'cursor-pointer' : 'cursor-default'
          }`}
          style={{
            width: player.isChained ? cardH : cardW,
            height: player.isChained ? cardW : cardH,
            transition: 'width 320ms ease, height 320ms ease',
          }}
          aria-label={
            isSelectable
              ? `选择目标 ${player.name}（${general?.nameCn ?? '未选将'}）`
              : `${player.name}（${general?.nameCn ?? '未选将'}），点击查看高清武将牌`
          }
        >
          <div
            className="u3k-flip-scene relative transition-transform duration-300 ease-out"
            style={{
              width: cardW,
              height: cardH,
              transform: [
                player.isChained ? 'rotate(90deg)' : 'rotate(0deg)',
                hovered && !player.hasLeftGame ? 'translateY(-6px) scale(1.09)' : '',
              ].join(' '),
            }}
          >
            <div className={`u3k-flip-inner ${player.isFlipped ? 'is-flipped' : ''}`}>
              {/* Front: full physical general card */}
              <div className="u3k-flip-face">
                {generalCardUrl ? (
                  <img
                    src={generalCardUrl}
                    alt={general?.nameCn ?? '武将'}
                    draggable={false}
                    className="u3k-phys-card h-full w-full object-contain"
                  />
                ) : (
                  <div className="u3k-plaque flex h-full w-full flex-col items-center justify-center rounded-lg text-xs opacity-80">
                    <span className="u3k-serif text-lg font-bold">?</span>
                    <span className="mt-1 text-[10px]">未选将</span>
                  </div>
                )}
              </div>

              {/* Back: physical card back when 翻面 */}
              <div className="u3k-flip-face u3k-flip-back">
                <img
                  src={cardBackUrl}
                  alt="武将翻面"
                  draggable={false}
                  className="u3k-phys-card h-full w-full object-contain brightness-90"
                />
                <span className="u3k-serif absolute inset-x-1 top-1/2 -translate-y-1/2 rounded bg-black/75 py-0.5 text-center text-[11px] font-bold tracking-widest text-amber-200">
                  翻面
                </span>
              </div>
            </div>
          </div>

          {/* Selected target wax check stamp */}
          {isSelected && (
            <span className="absolute -right-2 -top-2 z-30 flex h-7 w-7 items-center justify-center rounded-full border-2 border-amber-100 bg-amber-500 text-stone-950 shadow-lg">
              <Check className="h-4 w-4" strokeWidth={3} />
            </span>
          )}

          {/* Target selectable reticle pill */}
          {isSelectable && !isSelected && (
            <span className="u3k-serif absolute -top-3 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full border border-amber-200 bg-amber-600 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-amber-50 shadow-lg">
              点选目标
            </span>
          )}
        </button>

        {/* Tucked physical 【闪电】 card(s) resting beside seat */}
        {player.hasLightning && (
          <div
            className="pointer-events-none absolute -right-6 top-1 z-20 rotate-[14deg]"
            title={`面前挂有【闪电】${(player.lightningCount ?? 1) > 1 ? ` ×${player.lightningCount}` : ''}：下回合开始需判定`}
          >
            <img
              src={shandianUrl}
              alt="面前有闪电"
              draggable={false}
              className="u3k-phys-card w-10 object-contain"
            />
            {(player.lightningCount ?? 1) > 1 && (
              <span className="absolute -right-1.5 -top-1.5 rounded-full border border-amber-200 bg-rose-700 px-1.5 py-0.2 text-[10px] font-black leading-tight text-amber-50 shadow">
                ×{player.lightningCount}
              </span>
            )}
          </div>
        )}

        {/* Physical Identity Card resting beside seat in Identity Mode */}
        {showPhysicalIdentity && (
          <div
            className="pointer-events-none absolute -right-5 bottom-0 z-20"
            title={
              player.identity && player.identityRevealed
                ? `已亮身份：${IDENTITY_ASSETS[player.identity].nameCn}`
                : '暗置身份牌'
            }
          >
            {identityAssetUrl ? (
              <img
                src={identityAssetUrl}
                alt="身份牌"
                draggable={false}
                className="u3k-phys-card w-8 rotate-[8deg] rounded-[3px] object-contain"
              />
            ) : (
              <div className="u3k-phys-card flex h-11 w-8 rotate-[8deg] flex-col items-center justify-center rounded-[4px] border border-amber-500/50 bg-stone-900/90 text-amber-300/80 shadow">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span className="u3k-serif mt-0.5 text-[8px]">身份</span>
              </div>
            )}
          </div>
        )}

        {/* Physical Wushuang cinnabar wax token on corner */}
        {player.wushuangDeclared && (
          <span
            title="已宣告【无双】"
            className="u3k-serif u3k-seal-stamp pointer-events-none absolute -bottom-1 -left-2 z-30 flex h-7 w-7 items-center justify-center rounded-full border-2 border-amber-200 bg-gradient-to-br from-rose-600 to-red-900 text-xs font-black text-amber-50 shadow-lg"
          >
            双
          </span>
        )}

        {/* Departed seal */}
        {player.hasLeftGame && (
          <span className="u3k-serif pointer-events-none absolute inset-x-0 top-1/2 z-30 -translate-y-1/2 rounded bg-stone-950/85 py-0.5 text-center text-xs font-bold tracking-widest text-amber-200">
            已离场
          </span>
        )}
      </div>

      {/* Tactile wooden nameplate resting below the physical card */}
      <div className="u3k-plaque relative z-20 mt-1.5 flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] leading-none">
        {factionSeal && general && (
          <span
            className="u3k-serif rounded px-1 py-0.5 text-[10px] font-bold"
            style={{
              backgroundColor: factionSeal.bg,
              color: factionSeal.text,
              border: `1px solid ${factionSeal.border}`,
            }}
          >
            {general.factionCn}
          </span>
        )}
        <span className="u3k-serif max-w-[74px] truncate font-bold">
          {general?.nameCn ?? player.name}
        </span>
        <span className="opacity-35">·</span>
        <span className="font-semibold tabular-nums" title="手牌数">
          {player.handCount}张
        </span>
        {relationTag && (
          <span className="rounded bg-amber-700/20 px-1 py-0.5 text-[9px] font-semibold opacity-80">
            {relationTag}
          </span>
        )}
        {player.isChained && (
          <span className="rounded bg-stone-700 px-1 py-0.5 text-[9px] font-bold text-amber-100">
            横置
          </span>
        )}
        {player.isBot && <Bot className="h-3 w-3 opacity-60" aria-label="AI" />}
        {!player.connected && <WifiOff className="h-3 w-3 text-rose-500" aria-label="离线" />}
      </div>

      {/* Active turn / waiting slim ribbon */}
      {(isCurrent || isWaiting) && (
        <span
          className={`u3k-serif mt-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold tracking-wider shadow ${
            isWaiting
              ? 'bg-amber-600 text-amber-50'
              : 'u3k-btn-accent'
          }`}
        >
          {isWaiting && !isCurrent ? '等待响应…' : isWaiting ? '思考出牌…' : '当前回合'}
        </span>
      )}

      {/* Tactile red wax-seal button to catch forgotten Wushuang */}
      {player.wushuangVulnerable && !player.hasLeftGame && onCatchWushuang && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            playSoundFx('wushuang');
            onCatchWushuang(player.id);
          }}
          className="u3k-serif mt-1 animate-bounce cursor-pointer rounded-full border-2 border-amber-200 bg-gradient-to-b from-rose-600 to-red-800 px-3 py-1 text-xs font-black tracking-widest text-amber-50 shadow-lg transition hover:brightness-110"
        >
          抓无双！
        </button>
      )}

      {/* Hover parchment skill bubble — crisp Chinese skills without opening modal */}
      {hovered && general && !isSelectable && (
        <div
          className={`u3k-tray pointer-events-none absolute z-50 w-64 rounded-xl p-3 text-left ${tooltipPos}`}
        >
          <div className="flex items-baseline justify-between gap-2 border-b border-current/15 pb-1.5">
            <div>
              <span className="u3k-serif text-sm font-bold">{general.nameCn}</span>
              <span className="ml-1.5 text-[11px] opacity-70">{general.titleCn}</span>
            </div>
            <span className="text-[10px] opacity-65">{player.name}</span>
          </div>
          <div className="mt-2 space-y-1.5">
            {general.skills.map((skill) => {
              const used = player.usedLimitedSkills.includes(skill.id);
              const lost = player.lostSkills.includes(skill.id);
              return (
                <div key={skill.id} className={lost ? 'opacity-45 line-through' : ''}>
                  <div className="flex items-center gap-1.5">
                    <span className="u3k-serif text-xs font-bold">【{skill.name}】</span>
                    <span className="rounded border border-current/25 px-1 text-[9px] opacity-75">
                      {SKILL_TYPE_LABEL[skill.type] ?? skill.type}
                    </span>
                    {used && (
                      <span className="rounded bg-rose-700 px-1.5 py-0.5 text-[9px] font-bold text-rose-50">
                        已发动
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed opacity-85">{skill.desc}</p>
                </div>
              );
            })}
          </div>
          {totalMarkers > 0 && (
            <p className="mt-2 border-t border-current/15 pt-1 text-[10px] opacity-75">
              当前武将标记：{markerCards.map((c) => c.nameCn).join('、')}
              {totalMarkers > markerCards.length ? ` 等 ${totalMarkers} 张` : ''}
            </p>
          )}
          <p className="mt-1.5 text-[10px] opacity-55">点击武将牌可放大查看超清卡面</p>
        </div>
      )}
    </div>
  );
}

export function SeatRing({
  players,
  currentPlayerId,
  waitingForPlayerId,
  viewerId,
  assetBaseUrl,
  direction = 'ccw',
  mode,
  layout = 'row',
  selectableTargetIds,
  selectedTargetIds,
  onSelectTarget,
  onCatchWushuang,
  onInspectGeneral,
}: SeatRingProps) {
  const ordered = useMemo(
    () => orderOpponentsCounterClockwise(players, viewerId),
    [players, viewerId],
  );

  const selectableSet = useMemo(() => new Set(selectableTargetIds ?? []), [selectableTargetIds]);
  const selectedSet = useMemo(() => new Set(selectedTargetIds ?? []), [selectedTargetIds]);

  if (ordered.length === 0) {
    return (
      <div className="u3k-plaque mx-auto max-w-xs rounded-xl px-4 py-3 text-center text-xs opacity-75">
        等待其他玩家入座…
      </div>
    );
  }

  const relationFor = (idx: number, total: number): string | null => {
    if (!viewerId || total === 0) return null;
    if (total === 1) return '对家';
    // ordered[0] is ccw-next (right seat), ordered[total-1] is ccw-prev (left seat).
    if (direction === 'ccw') {
      if (idx === 0) return '下家';
      if (idx === total - 1) return '上家';
    } else {
      if (idx === total - 1) return '下家';
      if (idx === 0) return '上家';
    }
    return null;
  };

  if (layout === 'horseshoe') {
    const slots = HORSESHOE_SLOTS[Math.min(7, ordered.length)] ?? HORSESHOE_SLOTS[3]!;
    return (
      <div className="pointer-events-none absolute inset-0 z-20">
        {ordered.map((player, idx) => {
          const anchor = slots[idx] ?? { x: 50, y: 14, side: 'top' as const };
          return (
            <div
              key={player.id}
              className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2"
              style={{ left: `${anchor.x}%`, top: `${anchor.y}%` }}
            >
              <PhysicalSeat
                player={player}
                isCurrent={player.id === currentPlayerId}
                isWaiting={player.id === waitingForPlayerId}
                relationTag={relationFor(idx, ordered.length)}
                side={anchor.side}
                mode={mode}
                assetBaseUrl={assetBaseUrl}
                compact={ordered.length >= 6}
                isSelectable={selectableSet.has(player.id)}
                isSelected={selectedSet.has(player.id)}
                onSelectTarget={onSelectTarget}
                onCatchWushuang={onCatchWushuang}
                onInspectGeneral={onInspectGeneral}
              />
            </div>
          );
        })}
      </div>
    );
  }

  // Compact row layout (used by SandboxPage's docked preview pane).
  return (
    <div className="flex flex-wrap items-start justify-center gap-4 py-2">
      {ordered.map((player, idx) => (
        <PhysicalSeat
          key={player.id}
          player={player}
          isCurrent={player.id === currentPlayerId}
          isWaiting={player.id === waitingForPlayerId}
          relationTag={relationFor(idx, ordered.length)}
          side="top"
          mode={mode}
          assetBaseUrl={assetBaseUrl}
          compact
          isSelectable={selectableSet.has(player.id)}
          isSelected={selectedSet.has(player.id)}
          onSelectTarget={onSelectTarget}
          onCatchWushuang={onCatchWushuang}
          onInspectGeneral={onInspectGeneral}
        />
      ))}
    </div>
  );
}

export default SeatRing;
