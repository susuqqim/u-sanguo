import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronRight,
  Crown,
  Eye,
  FlaskConical,
  Flame,
  Hash,
  LogOut,
  RefreshCw,
  ScrollText,
  Sparkles,
  Swords,
  Trophy,
  X,
  Zap,
} from 'lucide-react';
import type {
  ClientAction,
  GeneralInfo,
  MaskedStateView,
  PlayerPublicView,
  TurnActionPrompt,
} from '@u3k/protocol';
import { CARD_BACK_ASSET } from '@u3k/rules-pack';
import { SeatRing } from '../components/SeatRing';
import { BaseCardArea } from '../components/BaseCardArea';
import { CardHand } from '../components/CardHand';
import { ResponseModal } from '../components/ResponseModal';
import { ActionLog } from '../components/ActionLog';
import { useGameStore } from '../stores/gameStore';
import { getAssetBaseUrl } from '../lib/assetUrl';

export type TableMode = 'online' | 'sandbox';

export interface TablePageProps {
  /** Table mode. Defaults to online (store-driven WebSocket match). */
  mode?: TableMode;
  /** Override the projected state — the sandbox passes its own `sandboxView`. */
  state?: MaskedStateView | null;
  /** Override the seat whose perspective is rendered (defaults to `state.viewerId`). */
  viewerId?: string | null;
  /** Override action dispatch (sandbox wires this to `dispatchSandboxAction`). */
  onDispatch?: (action: ClientAction) => void;
  /** Override the card/general asset base URL. */
  assetBaseUrl?: string;
  /** Room code shown in the header; defaults to the room snapshot / match id. */
  roomCode?: string;
  /** 返回大厅 handler. */
  onLeave?: () => void;
  /** 切到沙盒 handler. */
  onEnterSandbox?: () => void;
}

const DEFAULT_ASSET_BASE = '/assets/cards';

const MODE_LABELS: Record<string, string> = {
  uno: 'UNO · 快节奏',
  identity_team: '身份场',
};

const FACTION_LABELS: Record<string, string> = {
  wei: '魏',
  shu: '蜀',
  wu: '吴',
  qun: '群',
};

const FACTION_BADGES: Record<string, string> = {
  wei: 'bg-sky-600/90 text-sky-50',
  shu: 'bg-rose-600/90 text-rose-50',
  wu: 'bg-emerald-600/90 text-emerald-50',
  qun: 'bg-amber-500/90 text-slate-950',
};

const CAMP_LABELS: Record<string, string> = {
  warm: '暖营',
  cold: '寒营',
};

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

function joinAssetUrl(base: string, path: string): string {
  if (/^(?:https?:)?\/\//i.test(path) || path.startsWith('data:')) return path;
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function modeLabelOf(mode: string): string {
  return MODE_LABELS[mode] ?? mode.toUpperCase();
}

// ---------------------------------------------------------------------------
// Self seat (bottom-left)
// ---------------------------------------------------------------------------

interface SelfPanelProps {
  player: PlayerPublicView | null;
  assetBaseUrl: string;
  prompt: TurnActionPrompt | null;
  isViewer: boolean;
  onInspectGeneral: (general: GeneralInfo) => void;
  onActivateSkill: (skillId: string) => void;
  onEndTurn: () => void;
}

function SelfPanel({
  player,
  assetBaseUrl,
  prompt,
  isViewer,
  onInspectGeneral,
  onActivateSkill,
  onEndTurn,
}: SelfPanelProps) {
  const general = player?.general ?? null;
  const portrait = general ? joinAssetUrl(assetBaseUrl, general.assetPaths.portraitWebp) : null;

  const badges: Array<{ key: string; label: string; className: string; title?: string }> = [];
  if (player) {
    if (player.isChained) {
      badges.push({
        key: 'chained',
        label: '横置',
        className: 'bg-zinc-700/90 text-zinc-100',
        title: '铁索连环状态',
      });
    }
    if (player.hasLightning) {
      badges.push({
        key: 'lightning',
        label: '闪电',
        className: 'bg-violet-600/90 text-violet-50',
        title: '判定区有闪电',
      });
    }
    if (player.wushuangDeclared) {
      badges.push({
        key: 'wushuang',
        label: '无双',
        className: 'bg-fuchsia-600/90 text-fuchsia-50',
        title: '已宣告无双',
      });
    }
    if (player.wushuangVulnerable) {
      badges.push({
        key: 'vulnerable',
        label: '破绽',
        className: 'bg-rose-600/90 text-rose-50 animate-pulse',
        title: '无双破绽，可被抢抓',
      });
    }
    if (player.isFlipped) {
      badges.push({ key: 'flipped', label: '翻面', className: 'bg-slate-600/90 text-slate-100' });
    }
    const markerCount = Object.values(player.markers).reduce((sum, cards) => sum + cards.length, 0);
    if (markerCount > 0) {
      badges.push({
        key: 'markers',
        label: `标记 ${markerCount}`,
        className: 'bg-teal-700/90 text-teal-50',
      });
    }
  }

  return (
    <div className="flex w-[13.5rem] shrink-0 flex-col gap-1.5">
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={() => {
            if (general) onInspectGeneral(general);
          }}
          disabled={!general}
          className={cx(
            'relative h-[88px] w-[63px] shrink-0 overflow-hidden rounded-lg border border-amber-500/40 bg-slate-900 shadow-lg shadow-black/50 transition',
            general ? 'hover:border-amber-300 hover:shadow-amber-500/20' : 'cursor-default',
          )}
          title={general ? `${general.nameCn} · 点击查看武将牌` : '未选择武将'}
          aria-label={general ? `查看武将 ${general.nameCn}` : '未选择武将'}
        >
          {portrait ? (
            <img
              src={portrait}
              alt={general?.nameCn ?? '武将'}
              draggable={false}
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-2xl text-slate-600">
              ?
            </span>
          )}
          <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-0.5 bg-slate-950/80 py-0.5 text-[9px] text-amber-200">
            <Eye className="h-2.5 w-2.5" aria-hidden="true" />
            查看
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <span className="truncate text-sm font-bold text-amber-100">
              {general?.nameCn ?? '未选将'}
            </span>
            {general && (
              <span
                className={cx(
                  'shrink-0 rounded px-1 py-px text-[9px] font-bold',
                  FACTION_BADGES[general.faction] ?? 'bg-slate-700 text-slate-200',
                )}
              >
                {FACTION_LABELS[general.faction] ?? general.factionCn}
              </span>
            )}
          </div>
          <div className="truncate text-[10px] text-slate-400">{player?.name ?? '未入座'}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {badges.map((badge) => (
              <span
                key={badge.key}
                title={badge.title}
                className={cx('rounded px-1 py-px text-[9px] font-semibold', badge.className)}
              >
                {badge.label}
              </span>
            ))}
            {player && (
              <span className="rounded bg-slate-800 px-1 py-px text-[9px] text-amber-200">
                手牌 {player.handCount}
              </span>
            )}
            {!isViewer && (
              <span className="rounded bg-slate-700 px-1 py-px text-[9px] text-slate-300">
                观战视角
              </span>
            )}
          </div>
        </div>
      </div>

      {isViewer && prompt && (
        <div className="min-w-0 rounded-lg border border-amber-500/25 bg-slate-950/60 px-2 py-1">
          <p className="truncate text-[10px] font-medium text-amber-200/90" title={prompt.title}>
            {prompt.title}
          </p>
          {prompt.description && (
            <p className="line-clamp-2 text-[9px] leading-snug text-slate-400">
              {prompt.description}
            </p>
          )}
        </div>
      )}

      {isViewer && prompt && prompt.activatableSkills.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {prompt.activatableSkills.map((skill) => (
            <button
              key={skill.skillId}
              type="button"
              onClick={() => onActivateSkill(skill.skillId)}
              title={skill.desc}
              className="inline-flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/15 px-1.5 py-1 text-[10px] font-medium text-violet-100 transition hover:border-violet-300 hover:bg-violet-500/25 active:scale-[0.97]"
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              {skill.name}
            </button>
          ))}
        </div>
      )}

      {isViewer && prompt?.canPass && (
        <button
          type="button"
          onClick={onEndTurn}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-amber-300/70 bg-amber-400/15 px-2 py-1 text-[11px] font-bold tracking-wider text-amber-100 transition hover:bg-amber-400/25 active:scale-[0.98]"
        >
          <Swords className="h-3.5 w-3.5" aria-hidden="true" />
          结束回合
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// General detail modal (webp2x)
// ---------------------------------------------------------------------------

function GeneralModal({
  general,
  assetBaseUrl,
  onClose,
}: {
  general: GeneralInfo;
  assetBaseUrl: string;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${general.nameCn} 武将详情`}
    >
      <button
        type="button"
        aria-label="关闭武将详情"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-slate-950/80 backdrop-blur-sm"
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 24 }}
        className="relative flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-amber-400/30 bg-slate-900/95 shadow-2xl shadow-black/80"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-600 bg-slate-950/80 text-slate-300 transition hover:border-amber-300/60 hover:text-amber-200"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="relative bg-gradient-to-b from-amber-900/25 to-transparent">
            <img
              src={joinAssetUrl(assetBaseUrl, general.assetPaths.webp2x)}
              alt={`${general.nameCn} 武将牌`}
              draggable={false}
              className="mx-auto max-h-[58vh] w-auto object-contain drop-shadow-[0_12px_24px_rgba(0,0,0,0.7)]"
            />
          </div>

          <div className="space-y-2 border-t border-amber-500/20 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold tracking-wide text-amber-100">{general.nameCn}</h2>
              <span
                className={cx(
                  'rounded px-1.5 py-0.5 text-[10px] font-bold',
                  FACTION_BADGES[general.faction] ?? 'bg-slate-700 text-slate-200',
                )}
              >
                {FACTION_LABELS[general.faction] ?? general.factionCn}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                {general.titleCn}
              </span>
              {general.isLord && (
                <span className="inline-flex items-center gap-1 rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
                  <Crown className="h-3 w-3" aria-hidden="true" />
                  主公
                </span>
              )}
            </div>

            <ul className="space-y-1.5">
              {general.skills.map((skill) => (
                <li
                  key={skill.id}
                  className="rounded-lg border border-slate-700/70 bg-slate-950/50 px-2.5 py-1.5"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-violet-200">【{skill.name}】</span>
                    <span className="rounded bg-slate-800 px-1 py-px text-[9px] text-slate-400">
                      {skill.type === 'limited' ? '限定技' : skill.type === 'locked' ? '锁定技' : '普通技'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">{skill.desc}</p>
                </li>
              ))}
              {general.skills.length === 0 && (
                <li className="text-[11px] text-slate-500">该武将暂无技能。</li>
              )}
            </ul>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Winner overlay
// ---------------------------------------------------------------------------

function WinnerOverlay({
  state,
  onLeave,
  onOpenLog,
}: {
  state: MaskedStateView;
  onLeave: () => void;
  onOpenLog: () => void;
}) {
  const winner = state.winner;
  if (!winner) return null;

  const names = winner.winnerIds
    .map((id) => state.players.find((player) => player.id === id)?.general?.nameCn
      ?? state.players.find((player) => player.id === id)?.name
      ?? id)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="对局结算"
    >
      <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-sm" />
      <motion.div
        initial={{ opacity: 0, scale: 0.92, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 220, damping: 22 }}
        className="relative w-full max-w-lg overflow-hidden rounded-3xl border border-amber-400/40 bg-gradient-to-b from-amber-950/70 via-slate-900 to-slate-950 shadow-[0_0_80px_rgba(251,191,36,0.25)]"
      >
        <div className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-[radial-gradient(ellipse_at_top,rgba(251,191,36,0.35),transparent_70%)]" />

        <div className="relative px-6 py-7 text-center">
          <div className="mx-auto mb-3 inline-flex h-16 w-16 items-center justify-center rounded-full border border-amber-300/60 bg-amber-400/15 shadow-[0_0_32px_rgba(251,191,36,0.5)]">
            <Trophy className="h-8 w-8 text-amber-300" aria-hidden="true" />
          </div>

          <p className="text-[11px] tracking-[0.4em] text-amber-300/80">对局结束</p>
          <h2 className="mt-1 text-3xl font-black tracking-widest text-amber-100">
            {names.length > 0 ? names.join(' · ') : '胜者'}
          </h2>

          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <span className="rounded-full bg-amber-400/15 px-3 py-1 text-[11px] font-semibold text-amber-200 ring-1 ring-inset ring-amber-400/30">
              {modeLabelOf(state.mode)}
            </span>
            {winner.winningCamp && (
              <span className="rounded-full bg-rose-500/15 px-3 py-1 text-[11px] font-semibold text-rose-200 ring-1 ring-inset ring-rose-400/30">
                {CAMP_LABELS[winner.winningCamp] ?? winner.winningCamp}
              </span>
            )}
          </div>

          <p className="mx-auto mt-4 max-w-sm text-sm leading-relaxed text-slate-300">
            {winner.reason}
          </p>

          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={onLeave}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 px-6 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-amber-500/30 transition hover:from-amber-300 hover:to-amber-400 active:scale-[0.98]"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              返回大厅
            </button>
            <button
              type="button"
              onClick={onOpenLog}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-600 bg-slate-800/70 px-5 py-2.5 text-sm text-slate-200 transition hover:border-amber-300/50 hover:text-amber-100"
            >
              <ScrollText className="h-4 w-4" aria-hidden="true" />
              查看战报
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Table page
// ---------------------------------------------------------------------------

export function TablePage(props: TablePageProps = {}) {
  const mode: TableMode = props.mode ?? 'online';
  const isSandbox = mode === 'sandbox';

  const storeState = useGameStore((store) => store.maskedState);
  const storeViewerId = useGameStore((store) => store.selfPlayerId);
  const storeRoom = useGameStore((store) => store.room);
  const storeSandboxView = useGameStore((store) => store.sandboxView);
  const storeSandboxViewerId = useGameStore((store) => store.sandboxViewerId);
  const sandboxState = useGameStore((store) => store.sandboxState);
  const connectionStatus = useGameStore((store) => store.connectionStatus);
  const sendAction = useGameStore((store) => store.sendAction);
  const dispatchSandboxAction = useGameStore((store) => store.dispatchSandboxAction);
  const leaveRoom = useGameStore((store) => store.leaveRoom);
  const setActivePage = useGameStore((store) => store.setActivePage);
  const initSandboxMatch = useGameStore((store) => store.initSandboxMatch);
  const serverUrl = useGameStore((store) => store.serverUrl);

  const [logOpen, setLogOpen] = useState(false);
  const [inspectGeneral, setInspectGeneral] = useState<GeneralInfo | null>(null);

  const state = props.state !== undefined
    ? props.state
    : isSandbox
      ? storeSandboxView
      : storeState;

  const viewerId =
    props.viewerId !== undefined
      ? props.viewerId
      : state?.viewerId ?? (isSandbox ? storeSandboxViewerId : storeViewerId);

  const assetBaseUrl =
    props.assetBaseUrl ?? getAssetBaseUrl(isSandbox ? undefined : serverUrl);

  const dispatch = useMemo<(action: ClientAction) => void>(() => {
    if (props.onDispatch) return props.onDispatch;
    if (isSandbox) {
      return (action) => {
        dispatchSandboxAction(action);
      };
    }
    return (action) => {
      sendAction(action);
    };
  }, [props.onDispatch, isSandbox, dispatchSandboxAction, sendAction]);

  const players = state?.players ?? [];
  const selfPlayer = useMemo(
    () => (viewerId ? players.find((player) => player.id === viewerId) ?? null : null),
    [players, viewerId],
  );

  const pendingPrompt = state?.pendingPrompt ?? null;
  const turnPrompt: TurnActionPrompt | null =
    pendingPrompt && pendingPrompt.kind === 'TURN_ACTION' ? pendingPrompt : null;

  const responsePrompt = turnPrompt ? null : pendingPrompt;

  const playerById = useMemo(
    () => new Map(players.map((player) => [player.id, player] as const)),
    [players],
  );

  useEffect(() => {
    if (!inspectGeneral) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspectGeneral(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectGeneral]);

  const handleLeave = () => {
    if (props.onLeave) {
      props.onLeave();
      return;
    }
    if (isSandbox) {
      setActivePage('lobby');
      return;
    }
    leaveRoom();
  };

  const handleEnterSandbox = () => {
    if (props.onEnterSandbox) {
      props.onEnterSandbox();
      return;
    }
    if (!sandboxState) initSandboxMatch();
    setActivePage('sandbox');
  };

  if (!state) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center gap-3 bg-slate-950 text-slate-400">
        <p className="text-sm tracking-widest">尚未进入对局</p>
        <button
          type="button"
          onClick={handleLeave}
          className="rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-2 text-xs text-amber-200 transition hover:bg-amber-400/20"
        >
          返回大厅
        </button>
      </div>
    );
  }

  const isMyTurn = viewerId !== null && state.currentPlayerId === viewerId;
  const canDraw = Boolean(turnPrompt?.canDraw) && isMyTurn;
  const canDeclareWushuang = Boolean(turnPrompt?.canDeclareWushuang) && isMyTurn;

  const waitingForOther =
    state.waitingForPlayerId !== null &&
    state.waitingForPlayerId !== viewerId &&
    state.phase === 'playing';
  const waitingName = state.waitingForPlayerId
    ? playerById.get(state.waitingForPlayerId)?.name ?? state.waitingForPlayerId
    : null;

  const playableUids = turnPrompt?.playableCardUids ?? [];
  const playableCombos = turnPrompt?.playableCombos ?? [];
  const selfHand = selfPlayer?.visibleHand ?? [];

  const roomCode = (() => {
    if (props.roomCode) return props.roomCode;
    if (!isSandbox && storeRoom?.code) return storeRoom.code;
    const compact = state.matchId.replace(/^sandbox_/, '').replace(/[^a-zA-Z0-9]/g, '');
    return compact.slice(-6).toUpperCase() || state.matchId;
  })();

  const promptId = turnPrompt?.id;

  const send = (action: ClientAction) => dispatch(action);

  const handlePlayCard = (uid: string) => {
    if (!viewerId) return;
    send({ type: 'PLAY_CARD', playerId: viewerId, cardUid: uid, ...(promptId ? { promptId } : {}) });
  };

  const handlePlayCombo = (combo: { cardUids: string[]; asSlug: string }) => {
    if (!viewerId) return;
    send({
      type: 'PLAY_COMBO',
      playerId: viewerId,
      cardUids: combo.cardUids,
      asSlug: combo.asSlug,
      ...(promptId ? { promptId } : {}),
    });
  };

  const handleDraw = () => {
    if (!viewerId || !canDraw) return;
    send({ type: 'DRAW_CARD', playerId: viewerId, ...(promptId ? { promptId } : {}) });
  };

  const handleDeclareWushuang = () => {
    if (!viewerId || !canDeclareWushuang) return;
    send({ type: 'DECLARE_WUSHUANG', playerId: viewerId });
  };

  const handleCatchWushuang = (targetId: string) => {
    if (!viewerId) return;
    send({ type: 'CATCH_WUSHUANG', playerId: viewerId, targetId });
  };

  const handleActivateSkill = (skillId: string) => {
    if (!viewerId) return;
    send({
      type: 'ACTIVATE_SKILL',
      playerId: viewerId,
      skillId,
      ...(promptId ? { promptId } : {}),
    });
  };

  const handleEndTurn = () => {
    if (!viewerId || !turnPrompt) return;
    send({ type: 'PASS', playerId: viewerId, promptId: turnPrompt.id });
  };

  return (
    <div className="relative flex h-dvh w-full flex-col overflow-hidden bg-slate-950 text-amber-50">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(120,53,15,0.30),transparent_55%),radial-gradient(ellipse_at_bottom,rgba(2,6,23,0.95),rgba(2,6,23,1))]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:repeating-linear-gradient(45deg,rgba(251,191,36,0.5)_0,transparent_1px,transparent_9px)]"
      />

      {/* ------------------------------------------------------------ header */}
      <header className="relative z-30 flex h-14 shrink-0 items-center gap-2 border-b border-amber-500/20 bg-slate-950/80 px-3 backdrop-blur">
        <div className="hidden items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-xs font-semibold text-amber-200 sm:flex">
          <Hash className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="tabular-nums tracking-wider">{roomCode}</span>
          <span className="text-[10px] font-normal text-amber-300/70">房间</span>
        </div>

        <div className="flex items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-200">
          <Swords className="h-3.5 w-3.5" aria-hidden="true" />
          {modeLabelOf(state.mode)}
        </div>

        <div className="flex items-center gap-1.5 rounded-lg border border-slate-600/60 bg-slate-800/60 px-2.5 py-1 text-xs text-slate-300">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          第 <span className="tabular-nums text-amber-200">{state.turnNumber}</span> 回合
        </div>

        {!isSandbox && connectionStatus !== 'connected' && (
          <span className="hidden items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200 md:inline-flex">
            {connectionStatus === 'reconnecting' ? '重连中…' : '离线'}
          </span>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLogOpen((open) => !open)}
            aria-expanded={logOpen}
            className={cx(
              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition',
              logOpen
                ? 'border-amber-300/60 bg-amber-400/20 text-amber-100'
                : 'border-slate-600/70 bg-slate-800/60 text-slate-300 hover:border-amber-300/50 hover:text-amber-100',
            )}
          >
            <ScrollText className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">战报</span>
            <span className="rounded-full bg-slate-900/80 px-1.5 text-[10px] tabular-nums text-slate-400">
              {state.recentLogs.length}
            </span>
          </button>

          <button
            type="button"
            onClick={handleEnterSandbox}
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/40 bg-violet-500/10 px-2.5 py-1.5 text-xs text-violet-200 transition hover:border-violet-300/70 hover:bg-violet-500/20"
          >
            <FlaskConical className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">沙盒</span>
          </button>

          <button
            type="button"
            onClick={handleLeave}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/70 bg-slate-800/60 px-2.5 py-1.5 text-xs text-slate-300 transition hover:border-rose-400/60 hover:text-rose-200"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">返回大厅</span>
          </button>
        </div>
      </header>

      <main className="relative z-10 flex min-h-0 flex-1">
        <div className="flex min-h-0 flex-1 flex-col">
          {/* --------------------------------------------------- opponents */}
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-1 pt-3">
            <SeatRing
              players={players}
              currentPlayerId={state.currentPlayerId}
              waitingForPlayerId={state.waitingForPlayerId}
              viewerId={viewerId}
              {...(assetBaseUrl ? { assetBaseUrl } : {})}
              onCatchWushuang={handleCatchWushuang}
              onInspectGeneral={setInspectGeneral}
            />

            {/* ------------------------------------------------------- centre */}
            <div className="relative mt-2 flex justify-center pb-2">
              {waitingForOther && (
                <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center">
                  <div className="animate-pulse rounded-full border border-amber-300/30 bg-slate-950/85 px-4 py-1.5 text-xs text-amber-200/90 shadow-lg shadow-black/40 backdrop-blur">
                    等待 {waitingName} 响应…
                  </div>
                </div>
              )}

              <BaseCardArea
                baseCard={state.baseCard}
                challenge={state.challenge}
                direction={state.direction}
                deckCount={state.deckCount}
                discardCount={state.discardCount}
                cardBackPath={CARD_BACK_ASSET.webp1x}
                {...(assetBaseUrl ? { assetBaseUrl } : {})}
                canDraw={canDraw}
                canDeclareWushuang={canDeclareWushuang}
                onDraw={handleDraw}
                onDeclareWushuang={handleDeclareWushuang}
              />
            </div>
          </div>

          {/* ------------------------------------------------------- bottom */}
          <div className="relative z-20 shrink-0 border-t border-amber-500/15 bg-gradient-to-t from-slate-950 via-slate-950/95 to-slate-950/40 px-2 pb-1 pt-2">
            <div className="flex items-end gap-2">
              <SelfPanel
                player={selfPlayer}
                assetBaseUrl={assetBaseUrl || DEFAULT_ASSET_BASE}
                prompt={turnPrompt}
                isViewer={viewerId !== null}
                onInspectGeneral={setInspectGeneral}
                onActivateSkill={handleActivateSkill}
                onEndTurn={handleEndTurn}
              />

              <div className="relative min-w-0 flex-1">
                {viewerId === null ? (
                  <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-700 text-xs tracking-widest text-slate-500">
                    观战模式 · 无手牌
                  </div>
                ) : (
                  <CardHand
                    cards={selfHand}
                    playableUids={playableUids}
                    playableCombos={playableCombos}
                    {...(assetBaseUrl ? { assetBaseUrl } : {})}
                    disabled={!turnPrompt}
                    onPlayCard={handlePlayCard}
                    onPlayCombo={handlePlayCombo}
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* ------------------------------------------------------- log drawer */}
        <AnimatePresence initial={false}>
          {logOpen && (
            <motion.aside
              key="log-drawer"
              initial={{ x: 320, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 320, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 300, damping: 30 }}
              className="absolute inset-y-0 right-0 z-40 flex w-[20rem] max-w-[88vw] flex-col gap-2 border-l border-amber-500/20 bg-slate-950/95 p-2 shadow-2xl shadow-black/60 backdrop-blur"
            >
              <div className="flex items-center justify-between px-1">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-amber-200">
                  <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                  全员战报
                </span>
                <button
                  type="button"
                  onClick={() => setLogOpen(false)}
                  aria-label="收起战报"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700 text-slate-400 transition hover:border-amber-300/50 hover:text-amber-200"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
              <ActionLog logs={state.recentLogs} maxHeightClass="min-h-0 flex-1" />
            </motion.aside>
          )}
        </AnimatePresence>

        {!logOpen && (
          <button
            type="button"
            onClick={() => setLogOpen(true)}
            aria-label="展开战报"
            className="absolute right-0 top-1/2 z-30 hidden -translate-y-1/2 items-center gap-1 rounded-l-lg border border-r-0 border-amber-500/30 bg-slate-950/85 py-3 pl-1.5 pr-1 text-[10px] tracking-widest text-amber-200/80 shadow-lg backdrop-blur transition hover:bg-slate-900 sm:flex"
          >
            <Zap className="h-3 w-3" aria-hidden="true" />
            战报
          </button>
        )}
      </main>

      {/* ------------------------------------------------------- responses */}
      <ResponseModal
        prompt={responsePrompt}
        selfHand={selfHand}
        players={players}
        {...(assetBaseUrl ? { assetBaseUrl } : {})}
        onDispatch={(action) => {
          dispatch(action);
        }}
      />

      <AnimatePresence>
        {inspectGeneral && (
          <GeneralModal
            general={inspectGeneral}
            assetBaseUrl={assetBaseUrl || DEFAULT_ASSET_BASE}
            onClose={() => setInspectGeneral(null)}
          />
        )}
      </AnimatePresence>

      <WinnerOverlay state={state} onLeave={handleLeave} onOpenLog={() => setLogOpen(true)} />
    </div>
  );
}

export default TablePage;
