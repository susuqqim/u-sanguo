import { Bot, Link2, Swords, WifiOff, Zap } from 'lucide-react';
import type {
  CardColor,
  Faction,
  GeneralInfo,
  IdentityRole,
  PlayerPublicView,
} from '@u3k/protocol';

export interface SeatRingProps {
  players: PlayerPublicView[];
  currentPlayerId: string;
  waitingForPlayerId: string | null;
  viewerId: string | null;
  assetBaseUrl?: string;
  onCatchWushuang?: (targetId: string) => void;
  onInspectGeneral?: (general: GeneralInfo) => void;
}

const DEFAULT_ASSET_BASE_URL = '/assets/cards';

const FACTION_STYLES: Record<Faction, { badge: string; portraitRing: string }> = {
  wei: { badge: 'bg-sky-600/90 text-sky-50', portraitRing: 'ring-sky-400/60' },
  shu: { badge: 'bg-rose-600/90 text-rose-50', portraitRing: 'ring-rose-400/60' },
  wu: { badge: 'bg-emerald-600/90 text-emerald-50', portraitRing: 'ring-emerald-400/60' },
  qun: { badge: 'bg-amber-500/90 text-slate-950', portraitRing: 'ring-amber-400/60' },
};

const CARD_COLOR_DOTS: Record<CardColor, string> = {
  red: 'bg-rose-500',
  yellow: 'bg-amber-400',
  blue: 'bg-sky-500',
  green: 'bg-emerald-500',
  wild: 'bg-fuchsia-500',
};

const IDENTITY_META: Record<IdentityRole, { label: string; className: string }> = {
  zhugong: { label: '主公', className: 'bg-amber-500 text-slate-950' },
  zhongchen: { label: '忠臣', className: 'bg-rose-600 text-rose-50' },
  neijian: { label: '内奸', className: 'bg-violet-600 text-violet-50' },
  fanzei: { label: '反贼', className: 'bg-slate-600 text-slate-100' },
};

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

function resolveAssetUrl(assetBaseUrl: string | undefined, path: string): string {
  if (/^https?:\/\//.test(path) || path.startsWith('/')) return path;
  const base = (assetBaseUrl ?? DEFAULT_ASSET_BASE_URL).replace(/\/+$/, '');
  return `${base}/${path.replace(/^\/+/, '')}`;
}

interface SeatCardProps {
  player: PlayerPublicView;
  isCurrent: boolean;
  isWaiting: boolean;
  assetBaseUrl?: string;
  onCatchWushuang?: (targetId: string) => void;
  onInspectGeneral?: (general: GeneralInfo) => void;
}

function SeatCard({
  player,
  isCurrent,
  isWaiting,
  assetBaseUrl,
  onCatchWushuang,
  onInspectGeneral,
}: SeatCardProps) {
  const general = player.general;
  const factionStyle = general ? FACTION_STYLES[general.faction] : null;
  const identityMeta =
    player.identityRevealed && player.identity ? IDENTITY_META[player.identity] : null;

  const markerEntries = Object.entries(player.markers).filter(([, cards]) => cards.length > 0);
  const markerCount = markerEntries.reduce((total, [, cards]) => total + cards.length, 0);
  const markerTitle = markerEntries.map(([key, cards]) => `${key} × ${cards.length}`).join('\n');

  const visibleHand = player.visibleHand ?? [];
  const handPreview = visibleHand.slice(0, 4);
  const hiddenHandCount = visibleHand.length - handPreview.length;

  const overlayLabels = [player.isFlipped ? '翻面' : null, player.hasLeftGame ? '已离场' : null]
    .filter((label): label is string => label !== null)
    .join(' · ');

  return (
    <div
      className={cx(
        'relative w-32 rounded-xl border bg-slate-900/85 p-2 shadow-md transition-colors',
        isWaiting
          ? 'border-amber-300 ring-2 ring-amber-300/70 animate-pulse'
          : isCurrent
            ? 'border-amber-400/80 ring-2 ring-amber-400/40 shadow-amber-500/10'
            : 'border-slate-700/80',
      )}
      aria-current={isCurrent ? 'true' : undefined}
    >
      {player.hasLightning && (
        <span className="absolute -right-1 -top-1 z-20 inline-flex animate-pulse items-center gap-0.5 rounded-full bg-violet-600 px-1.5 py-0.5 text-[9px] font-bold text-white shadow">
          <Zap className="h-2.5 w-2.5" aria-hidden="true" />
          闪电
        </span>
      )}

      {player.isChained && (
        <span
          className="absolute -left-1 -top-1 z-20 inline-flex items-center gap-0.5 rounded-full bg-zinc-600 px-1.5 py-0.5 text-[9px] font-bold text-zinc-50 shadow"
          title="横置：处于铁索连环状态"
        >
          <Link2 className="h-2.5 w-2.5" aria-hidden="true" />
          横置
        </span>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => {
            if (general) onInspectGeneral?.(general);
          }}
          className={cx(
            'relative h-[68px] w-[52px] shrink-0 overflow-hidden rounded-lg border bg-slate-800',
            general && factionStyle ? `ring-2 ${factionStyle.portraitRing}` : 'border-slate-700',
            player.isChained && '-rotate-6',
          )}
          title={general ? `${general.nameCn} · 点击查看武将` : '未选择武将'}
          aria-label={general ? `查看武将 ${general.nameCn}` : '未选择武将'}
        >
          {general ? (
            <img
              src={resolveAssetUrl(assetBaseUrl, general.assetPaths.portraitWebp)}
              alt={general.nameCn}
              className={cx(
                'h-full w-full object-cover',
                (player.isFlipped || player.hasLeftGame) && 'opacity-40 grayscale',
              )}
              draggable={false}
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-lg text-slate-600">
              ?
            </span>
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-amber-50">
            {general?.nameCn ?? '未选将'}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1">
            {general && factionStyle && (
              <span className={cx('rounded px-1 py-px text-[9px] font-bold', factionStyle.badge)}>
                {general.factionCn}
              </span>
            )}
            {player.isBot && (
              <span className="inline-flex items-center gap-0.5 rounded bg-slate-700 px-1 py-px text-[9px] text-slate-200">
                <Bot className="h-2.5 w-2.5" aria-hidden="true" />
                AI
              </span>
            )}
            {!player.connected && (
              <span className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1 py-px text-[9px] text-slate-400">
                <WifiOff className="h-2.5 w-2.5" aria-hidden="true" />
                离线
              </span>
            )}
            {identityMeta && (
              <span className={cx('rounded px-1 py-px text-[9px] font-bold', identityMeta.className)}>
                {identityMeta.label}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[10px] text-slate-400" title={player.name}>
            {player.name}
          </div>
        </div>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-1">
        <span className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1 py-px text-[9px] text-amber-200">
          <Swords className="h-2.5 w-2.5" aria-hidden="true" />
          手牌 {player.handCount}
        </span>
        {markerCount > 0 && (
          <span
            className="rounded bg-teal-700/80 px-1 py-px text-[9px] font-semibold text-teal-50"
            title={markerTitle}
          >
            标记 {markerCount}
          </span>
        )}
        {player.wushuangDeclared && (
          <span className="rounded bg-fuchsia-700/80 px-1 py-px text-[9px] font-semibold text-fuchsia-50">
            无双宣告
          </span>
        )}
        {isCurrent && (
          <span className="rounded bg-amber-400 px-1 py-px text-[9px] font-bold text-slate-950">
            行动中
          </span>
        )}
        {isWaiting && (
          <span className="animate-pulse rounded bg-amber-300 px-1 py-px text-[9px] font-bold text-slate-950">
            等待响应
          </span>
        )}
      </div>

      {visibleHand.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {handPreview.map((card) => (
            <span
              key={card.uid}
              className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-950/80 px-1 py-0.5 text-[9px] leading-none text-slate-200"
              title={`${card.nameCn}（${card.baseColor}）`}
            >
              <span
                className={cx('h-1.5 w-1.5 rounded-full', CARD_COLOR_DOTS[card.baseColor])}
                aria-hidden="true"
              />
              {card.nameCn}
            </span>
          ))}
          {hiddenHandCount > 0 && (
            <span className="rounded bg-slate-800 px-1 py-0.5 text-[9px] leading-none text-slate-400">
              +{hiddenHandCount}
            </span>
          )}
        </div>
      )}

      {player.wushuangVulnerable && (
        <button
          type="button"
          onClick={() => onCatchWushuang?.(player.id)}
          className="relative z-20 mt-1 w-full animate-bounce rounded-md bg-rose-600 px-2 py-1 text-[10px] font-bold tracking-wide text-white shadow-md shadow-rose-900/40 hover:bg-rose-500"
        >
          🔥 抓无双！
        </button>
      )}

      {overlayLabels && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-slate-950/80 backdrop-blur-[1px]">
          <span className="rounded bg-slate-800/90 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-slate-300">
            {overlayLabels}
          </span>
        </div>
      )}
    </div>
  );
}

interface SeatLayout {
  top: PlayerPublicView[];
  left: PlayerPublicView[];
  right: PlayerPublicView[];
}

/**
 * Distributes opponents around the table. Up to four stay in the top row; from
 * five up, seats are pulled out to the two side columns so a full 8-player ring
 * stays readable: 5 → 3/1/1, 6 → 2/2/2, 7 → 3/2/2 (top/left/right).
 */
function layoutSeats(opponents: PlayerPublicView[]): SeatLayout {
  const count = opponents.length;
  if (count <= 4) {
    return { top: opponents, left: [], right: [] };
  }
  const sideCount = Math.floor((count - 2) / 2);
  return {
    left: opponents.slice(0, sideCount),
    right: opponents.slice(sideCount, sideCount * 2),
    top: opponents.slice(sideCount * 2),
  };
}

export function SeatRing({
  players,
  currentPlayerId,
  waitingForPlayerId,
  viewerId,
  assetBaseUrl,
  onCatchWushuang,
  onInspectGeneral,
}: SeatRingProps) {
  const opponents = [...players]
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .filter((player) => player.id !== viewerId);

  if (opponents.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-700 px-4 py-3 text-center text-xs text-slate-500">
        等待其他玩家入座…
      </div>
    );
  }

  const { top, left, right } = layoutSeats(opponents);

  const renderSeat = (player: PlayerPublicView) => (
    <SeatCard
      key={player.id}
      player={player}
      isCurrent={player.id === currentPlayerId}
      isWaiting={player.id === waitingForPlayerId}
      assetBaseUrl={assetBaseUrl}
      onCatchWushuang={onCatchWushuang}
      onInspectGeneral={onInspectGeneral}
    />
  );

  return (
    <div className="w-full">
      {/* Below md everything wraps into one readable row. */}
      <div className="flex flex-wrap items-start justify-center gap-2 md:hidden">
        {opponents.map(renderSeat)}
      </div>

      {/* Desktop ring: side columns flank the top row. */}
      <div className="hidden items-start justify-between gap-2 md:flex">
        <div className="flex flex-col gap-2">{left.map(renderSeat)}</div>
        <div className="flex flex-1 flex-wrap items-start justify-center gap-2">
          {top.map(renderSeat)}
        </div>
        <div className="flex flex-col gap-2">{right.map(renderSeat)}</div>
      </div>
    </div>
  );
}
