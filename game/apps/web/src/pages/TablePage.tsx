import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  ChevronRight,
  FlaskConical,
  Hash,
  LogOut,
  ScrollText,
  Sparkles,
  Swords,
  X,
} from 'lucide-react';
import type {
  CardInstance,
  ChooseCardsPrompt,
  ChooseColorPrompt,
  ChooseTargetPrompt,
  ClientAction,
  GeneralInfo,
  MaskedStateView,
  MonoColor,
  PlayerId,
  PlayerPublicView,
  RespondChallengePrompt,
  RespondNanmanPrompt,
  RespondPreventWinPrompt,
  RespondSubstitutePrompt,
  RespondWuxiePrompt,
  RespondYesNoPrompt,
  ReorderCardsPrompt,
  TurnActionPrompt,
} from '@u3k/protocol';
import { CARD_BACK_ASSET, IDENTITY_ASSETS, createCardInstance } from '@u3k/rules-pack';
import { SeatRing, getSeatAnchor } from '../components/SeatRing';
import { BaseCardArea } from '../components/BaseCardArea';
import { CardHand } from '../components/CardHand';
import { DiegeticTray, HandFloatingBar, isBlindCardPickPrompt } from '../components/TablePrompts';
import {
  LongdanChoiceModal,
  resolveLongdanPlayModes,
  type LongdanMode,
} from '../components/LongdanChoiceModal';
import { ActionLog } from '../components/ActionLog';
import { VictoryBanner } from '../components/VictoryBanner';
import { SoundToggleButton, TableAnimations } from '../components/TableAnimations';
import { TableSkinToggle } from '../components/TableSkinToggle';
import { useGameStore } from '../stores/gameStore';
import { getAssetBaseUrl } from '../lib/assetUrl';
import { playSoundFx } from '../lib/soundFx';

export type TableMode = 'online' | 'sandbox';

export interface TablePageProps {
  mode?: TableMode;
  state?: MaskedStateView | null;
  viewerId?: string | null;
  onDispatch?: (action: ClientAction) => void;
  roomCode?: string;
  assetBaseUrl?: string;
  onLeave?: () => void;
  onEnterSandbox?: () => void;
}

interface DrawFlight {
  id: number;
  toX: number;
  toY: number;
  delay: number;
}

const DEFAULT_ASSET_BASE = '/assets/cards';
const SHANDIAN_WEBP_1X = createCardInstance('shandian_wild').assetPaths.webp1x;

const SKILL_TYPE_LABEL: Record<string, string> = {
  normal: '普通技',
  limited: '限定技',
  locked: '锁定技',
};

function joinAssetUrl(base: string, path: string): string {
  if (/^https?:\/\//.test(path) || path.startsWith('/')) return path;
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function modeLabelOf(mode: string): string {
  if (mode === 'uno') return 'UNO 模式';
  if (mode === 'identity_team') return '身份组队';
  return mode;
}

// ---------------------------------------------------------------------------
// Foreground Self Physical Station (Lower-Right of Tabletop)
// ---------------------------------------------------------------------------

interface SelfStationProps {
  player: PlayerPublicView | null;
  mode: string;
  assetBaseUrl: string;
  turnPrompt: TurnActionPrompt | null;
  isViewer: boolean;
  isSelectableTarget: boolean;
  isSelectedTarget: boolean;
  onSelectSelfTarget: () => void;
  onInspectGeneral: (general: GeneralInfo) => void;
  onActivateSkill: (skillId: string) => void;
  onDraw: () => void;
  onEndTurn: () => void;
}

function SelfTableStation({
  player,
  mode,
  assetBaseUrl,
  turnPrompt,
  isViewer,
  isSelectableTarget,
  isSelectedTarget,
  onSelectSelfTarget,
  onInspectGeneral,
  onActivateSkill,
  onDraw,
  onEndTurn,
}: SelfStationProps) {
  const [hovered, setHovered] = useState(false);

  const general = player?.general ?? null;
  const generalCardUrl = general ? joinAssetUrl(assetBaseUrl, general.assetPaths.webp1x) : null;
  const cardBackUrl = joinAssetUrl(assetBaseUrl, CARD_BACK_ASSET.webp1x);
  const shandianUrl = joinAssetUrl(assetBaseUrl, SHANDIAN_WEBP_1X);

  const identityUrl =
    player?.identity ? joinAssetUrl(assetBaseUrl, IDENTITY_ASSETS[player.identity].paths.webp1x) : null;

  const markerCards = useMemo(
    () => (player ? Object.values(player.markers).flat().slice(0, 4) : []),
    [player],
  );

  const handleCardClick = () => {
    if (isSelectableTarget) {
      playSoundFx('chip');
      onSelectSelfTarget();
      return;
    }
    if (general) {
      playSoundFx('select');
      onInspectGeneral(general);
    }
  };

  return (
    <div className="pointer-events-auto flex items-end gap-3.5 select-none">
      {/* Left column: Carved wooden skill seals + Turn End / Draw wooden CTA */}
      <div className="flex flex-col items-end gap-2 pb-1">
        {isViewer && turnPrompt && turnPrompt.activatableSkills.length > 0 && (
          <div className="flex max-w-[230px] flex-wrap justify-end gap-1.5">
            {turnPrompt.activatableSkills.map((skill) => (
              <button
                key={skill.skillId}
                type="button"
                title={skill.desc}
                onClick={() => {
                  playSoundFx('chip');
                  onActivateSkill(skill.skillId);
                }}
                className="u3k-btn-wood inline-flex cursor-pointer items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold tracking-wide transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="u3k-serif">{skill.name}</span>
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          {isViewer && turnPrompt?.canDraw && !turnPrompt.canPass && (
            <button
              type="button"
              onClick={() => {
                playSoundFx('draw');
                onDraw();
              }}
              className="u3k-btn-wood u3k-serif inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold tracking-wider transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0"
            >
              <Swords className="h-3.5 w-3.5" aria-hidden="true" />
              摸 1 张并结束
            </button>
          )}

          {isViewer && turnPrompt?.canPass && (
            <button
              type="button"
              onClick={() => {
                playSoundFx('chip');
                onEndTurn();
              }}
              className="u3k-btn-accent u3k-serif inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold tracking-wider transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0"
            >
              <Swords className="h-3.5 w-3.5" aria-hidden="true" />
              结束回合
            </button>
          )}
        </div>

        {/* Compact wooden identity & hand summary */}
        {player && (
          <div className="u3k-plaque flex items-center gap-2 rounded-lg px-2.5 py-1 text-[11px]">
            <span className="u3k-serif font-bold">{general?.nameCn ?? player.name}</span>
            <span className="opacity-35">·</span>
            <span className="tabular-nums opacity-80">手牌 {player.handCount}</span>
            {player.wushuangDeclared && (
              <span className="rounded bg-rose-700 px-1.5 py-0.5 text-[10px] font-bold text-amber-50">
                无双
              </span>
            )}
            {player.isChained && (
              <span className="rounded bg-stone-700 px-1.5 py-0.5 text-[10px] font-bold text-amber-100">
                横置
              </span>
            )}
            {!isViewer && <span className="opacity-65">观战</span>}
          </div>
        )}
      </div>

      {/* Right column: Physical General Card + tucked Identity / Lightning / Markers */}
      <div
        className="relative flex items-end"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {/* ZhouTai markers peeking beneath left edge */}
        {markerCards.length > 0 && (
          <div className="pointer-events-none absolute -left-7 bottom-2 z-0 flex flex-col">
            {markerCards.map((card, i) => (
              <img
                key={card.uid}
                src={joinAssetUrl(assetBaseUrl, card.assetPaths.webp1x)}
                alt={card.nameCn}
                draggable={false}
                className="u3k-phys-card w-11 object-contain"
                style={{
                  marginTop: i === 0 ? 0 : -42,
                  transform: `rotate(${-16 - i * 6}deg)`,
                }}
              />
            ))}
          </div>
        )}

        {/* Your physical Identity Card in Identity Mode */}
        {mode === 'identity_team' && identityUrl && (
          <img
            src={identityUrl}
            alt="我的身份牌"
            title={
              player?.identity
                ? `我的身份：${IDENTITY_ASSETS[player.identity].nameCn}`
                : '身份牌'
            }
            draggable={false}
            className="u3k-phys-card -mr-4 mb-1 w-14 -rotate-6 object-contain transition-transform duration-200 hover:-translate-y-3 hover:scale-125 hover:rotate-0 hover:z-30"
          />
        )}

        {/* Your full physical General Card */}
        <button
          type="button"
          onClick={handleCardClick}
          className={`relative z-10 cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-400 ${
            isSelectedTarget
              ? 'rounded-xl ring-2 ring-amber-400 shadow-[0_0_24px_rgba(245,158,11,0.55)]'
              : isSelectableTarget
                ? 'u3k-target-pulse rounded-xl'
                : ''
          }`}
          style={{ width: 108, height: 152 }}
          aria-label={
            isSelectableTarget
              ? '点选自己作为目标'
              : general
                ? `查看自己的武将牌：${general.nameCn}`
                : '未选武将'
          }
        >
          <div
            className="u3k-flip-scene h-full w-full transition-transform duration-200 ease-out"
            style={{
              transform: [
                player?.isChained ? 'rotate(90deg)' : 'rotate(2deg)',
                hovered ? 'translateY(-14px) scale(1.12) rotate(0deg)' : '',
              ].join(' '),
            }}
          >
            <div className={`u3k-flip-inner ${player?.isFlipped ? 'is-flipped' : ''}`}>
              <div className="u3k-flip-face">
                {generalCardUrl ? (
                  <img
                    src={generalCardUrl}
                    alt={general?.nameCn ?? '我的武将'}
                    draggable={false}
                    className="u3k-phys-card h-full w-full object-contain"
                  />
                ) : (
                  <div className="u3k-plaque flex h-full w-full flex-col items-center justify-center rounded-xl text-xs opacity-75">
                    <span className="u3k-serif text-xl font-bold">?</span>
                    <span className="mt-1">未选将</span>
                  </div>
                )}
              </div>
              <div className="u3k-flip-face u3k-flip-back">
                <img
                  src={cardBackUrl}
                  alt="武将已翻面"
                  draggable={false}
                  className="u3k-phys-card h-full w-full object-contain brightness-90"
                />
                <span className="u3k-serif absolute inset-x-1 top-1/2 -translate-y-1/2 rounded bg-black/75 py-0.5 text-center text-xs font-bold tracking-widest text-amber-200">
                  翻面
                </span>
              </div>
            </div>
          </div>

          {isSelectedTarget && (
            <span className="absolute -right-2 -top-2 z-30 flex h-7 w-7 items-center justify-center rounded-full border-2 border-amber-100 bg-amber-500 text-stone-950 shadow-lg">
              <Check className="h-4 w-4" strokeWidth={3} />
            </span>
          )}
          {isSelectableTarget && !isSelectedTarget && (
            <span className="u3k-serif absolute -top-3 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full border border-amber-200 bg-amber-600 px-2.5 py-0.5 text-[10px] font-bold text-amber-50 shadow-lg">
              点选自己
            </span>
          )}
        </button>

        {/* Tucked physical 【闪电】 card(s) on self */}
        {player?.hasLightning && (
          <div
            className="pointer-events-none absolute -right-4 top-0 z-20 rotate-[14deg]"
            title={`你面前挂有【闪电】${(player.lightningCount ?? 1) > 1 ? ` ×${player.lightningCount}` : ''}：下回合开始需判定`}
          >
            <img
              src={shandianUrl}
              alt="面前有闪电"
              draggable={false}
              className="u3k-phys-card w-11 object-contain"
            />
            {(player.lightningCount ?? 1) > 1 && (
              <span className="absolute -right-1.5 -top-1.5 rounded-full border border-amber-200 bg-rose-700 px-1.5 py-0.2 text-[10px] font-black leading-tight text-amber-50 shadow">
                ×{player.lightningCount}
              </span>
            )}
          </div>
        )}

        {/* Hover skill parchment bubble anchored above-left of your general card */}
        {hovered && general && !isSelectableTarget && (
          <div className="u3k-tray pointer-events-none absolute bottom-full right-0 z-50 mb-3 w-72 rounded-2xl p-3.5 text-left">
            <div className="flex items-baseline justify-between border-b border-current/15 pb-1.5">
              <div>
                <span className="u3k-serif text-base font-bold">{general.nameCn}</span>
                <span className="ml-1.5 text-xs opacity-70">{general.titleCn}</span>
              </div>
              <span className="text-[11px] opacity-70">{general.factionCn}势力</span>
            </div>
            <div className="mt-2 space-y-2">
              {general.skills.map((skill) => {
                const used = player?.usedLimitedSkills.includes(skill.id);
                const lost = player?.lostSkills.includes(skill.id);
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
            <p className="mt-2 text-[10px] opacity-55">点击武将牌可查看 2x 超清实体大卡</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// High-Resolution 2x Physical General Card Inspector
// ---------------------------------------------------------------------------

function GeneralInspectorModal({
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
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 p-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`${general.nameCn} 实体武将牌`}
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.92, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, y: 12 }}
        transition={{ type: 'spring', stiffness: 280, damping: 24 }}
        onClick={(event) => event.stopPropagation()}
        className="u3k-tray relative flex max-h-[88vh] w-full max-w-2xl items-center gap-6 rounded-3xl p-6"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="u3k-plaque absolute right-4 top-4 cursor-pointer rounded-full p-1.5 transition hover:brightness-105"
        >
          <X className="h-4 w-4" />
        </button>

        <img
          src={joinAssetUrl(assetBaseUrl, general.assetPaths.webp2x)}
          alt={`${general.nameCn} 武将牌`}
          draggable={false}
          className="u3k-phys-card-lift max-h-[68vh] w-[260px] shrink-0 object-contain"
        />

        <div className="min-w-0 flex-1 space-y-3 pr-4">
          <div>
            <p className="text-xs tracking-widest opacity-65">
              {general.serial} · {general.factionCn}势力 · {general.gender === 'F' ? '女' : '男'}
            </p>
            <h2 className="u3k-serif mt-0.5 text-2xl font-black tracking-wider">
              {general.nameCn}
              <span className="ml-2 text-sm font-normal opacity-75">{general.titleCn}</span>
            </h2>
          </div>

          <div className="space-y-2.5 border-t border-current/15 pt-3">
            {general.skills.map((skill) => (
              <div key={skill.id} className="u3k-plaque rounded-xl p-3">
                <div className="flex items-center gap-2">
                  <span className="u3k-serif text-sm font-bold">【{skill.name}】</span>
                  <span className="rounded border border-current/25 px-1.5 py-0.5 text-[10px] opacity-75">
                    {SKILL_TYPE_LABEL[skill.type] ?? skill.type}
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed opacity-85">{skill.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TablePage (PC 1280px+ Full-Viewport 2.5D Physical Tabletop)
// ---------------------------------------------------------------------------

let drawFlightSeq = 0;

export function TablePage(props: TablePageProps) {
  const mode: TableMode = props.mode ?? 'online';
  const isSandbox = mode === 'sandbox';

  const storeState = useGameStore((s) => s.maskedState);
  const storeViewerId = useGameStore((s) => s.selfPlayerId);
  const storeRoom = useGameStore((s) => s.room);
  const storeSandboxView = useGameStore((s) => s.sandboxView);
  const storeSandboxViewerId = useGameStore((s) => s.sandboxViewerId);
  const connectionStatus = useGameStore((s) => s.connectionStatus);
  const sendAction = useGameStore((s) => s.sendAction);
  const dispatchSandboxAction = useGameStore((s) => s.dispatchSandboxAction);
  const leaveRoom = useGameStore((s) => s.leaveRoom);
  const setActivePage = useGameStore((s) => s.setActivePage);
  const initSandboxMatch = useGameStore((s) => s.initSandboxMatch);
  const sandboxState = useGameStore((s) => s.sandboxState);
  const serverUrl = useGameStore((s) => s.serverUrl);

  const [logOpen, setLogOpen] = useState(false);
  const [inspectGeneral, setInspectGeneral] = useState<GeneralInfo | null>(null);
  const [selectedTargetIds, setSelectedTargetIds] = useState<PlayerId[]>([]);
  const [selectedCardUids, setSelectedCardUids] = useState<string[]>([]);
  const [longdanPending, setLongdanPending] = useState<{
    card: CardInstance;
    modes: LongdanMode[];
  } | null>(null);
  const [drawFlights, setDrawFlights] = useState<DrawFlight[]>([]);

  const state =
    props.state !== undefined ? props.state : isSandbox ? storeSandboxView : storeState;

  const viewerId =
    props.viewerId !== undefined
      ? props.viewerId
      : state?.viewerId ?? (isSandbox ? storeSandboxViewerId : storeViewerId);

  const assetBaseUrl =
    props.assetBaseUrl ?? getAssetBaseUrl(isSandbox ? undefined : serverUrl) ?? DEFAULT_ASSET_BASE;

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
    () => (viewerId ? players.find((p) => p.id === viewerId) ?? null : null),
    [players, viewerId],
  );

  const pendingPrompt = state?.pendingPrompt ?? null;
  const viewerPrompt =
    pendingPrompt && viewerId && pendingPrompt.playerId === viewerId ? pendingPrompt : null;
  const turnPrompt: TurnActionPrompt | null =
    viewerPrompt?.kind === 'TURN_ACTION' ? viewerPrompt : null;

  // Reset ephemeral local selections whenever the prompt changes.
  useEffect(() => {
    setSelectedTargetIds([]);
    setSelectedCardUids([]);
    setLongdanPending(null);
  }, [viewerPrompt?.id]);

  // Escape closes 2x inspector.
  useEffect(() => {
    if (!inspectGeneral) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspectGeneral(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectGeneral]);

  // Gentle tabletop cue when your turn begins.
  const prevIsMyTurnRef = useRef<boolean>(false);
  const isMyTurnNow = Boolean(viewerId && state?.currentPlayerId === viewerId && turnPrompt);
  useEffect(() => {
    if (isMyTurnNow && !prevIsMyTurnRef.current) {
      playSoundFx('turn');
    }
    prevIsMyTurnRef.current = isMyTurnNow;
  }, [isMyTurnNow]);

  // Physical deck-to-seat card draw flights whenever any player's hand count rises.
  const prevHandCountsRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!state) {
      prevHandCountsRef.current.clear();
      return;
    }
    const prev = prevHandCountsRef.current;
    const spawned: DrawFlight[] = [];
    if (prev.size > 0) {
      for (const p of state.players) {
        const before = prev.get(p.id);
        if (before !== undefined && p.handCount > before) {
          const delta = Math.min(3, p.handCount - before);
          const anchor = getSeatAnchor(state.players, viewerId, p.id);
          for (let i = 0; i < delta; i += 1) {
            drawFlightSeq += 1;
            spawned.push({
              id: drawFlightSeq,
              toX: anchor.x,
              toY: anchor.y,
              delay: i * 0.08,
            });
          }
        }
      }
    }
    const nextMap = new Map<string, number>();
    for (const p of state.players) nextMap.set(p.id, p.handCount);
    prevHandCountsRef.current = nextMap;

    if (spawned.length > 0) {
      setDrawFlights((curr) => [...curr.slice(-6), ...spawned]);
      const ids = new Set(spawned.map((s) => s.id));
      const timer = setTimeout(() => {
        setDrawFlights((curr) => curr.filter((item) => !ids.has(item.id)));
      }, 650);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [state, viewerId]);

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
      <div className="u3k-room flex h-dvh w-screen flex-col items-center justify-center gap-4">
        <p className="u3k-serif text-base tracking-[0.25em] opacity-75">尚未铺开对局牌桌</p>
        <button
          type="button"
          onClick={handleLeave}
          className="u3k-btn-accent cursor-pointer rounded-xl px-5 py-2 text-xs font-bold tracking-wider"
        >
          返回实景大厅
        </button>
      </div>
    );
  }

  const selfHand = selfPlayer?.visibleHand ?? [];
  const canDraw = Boolean(turnPrompt?.canDraw && viewerId === state.currentPlayerId);
  const canDeclareWushuang = Boolean(
    turnPrompt?.canDeclareWushuang && viewerId === state.currentPlayerId,
  );

  // Classify active viewerPrompt into tabletop zones (zero black-screen modals!).
  const colorPrompt: ChooseColorPrompt | null =
    viewerPrompt?.kind === 'CHOOSE_COLOR' ? viewerPrompt : null;
  const targetPrompt: ChooseTargetPrompt | null =
    viewerPrompt?.kind === 'CHOOSE_TARGET' ? viewerPrompt : null;
  const ownCardsPrompt: ChooseCardsPrompt | null =
    viewerPrompt?.kind === 'CHOOSE_CARDS' && !isBlindCardPickPrompt(viewerPrompt)
      ? viewerPrompt
      : null;
  const challengePrompt: RespondChallengePrompt | null =
    viewerPrompt?.kind === 'RESPOND_CHALLENGE' ? viewerPrompt : null;
  const nanmanPrompt: RespondNanmanPrompt | null =
    viewerPrompt?.kind === 'RESPOND_NANMAN' ? viewerPrompt : null;
  const substitutePrompt: RespondSubstitutePrompt | null =
    viewerPrompt?.kind === 'RESPOND_SUBSTITUTE' ? viewerPrompt : null;

  const trayPrompt:
    | ChooseCardsPrompt
    | RespondWuxiePrompt
    | RespondYesNoPrompt
    | ReorderCardsPrompt
    | RespondPreventWinPrompt
    | null =
    viewerPrompt &&
    ((viewerPrompt.kind === 'CHOOSE_CARDS' && isBlindCardPickPrompt(viewerPrompt)) ||
      viewerPrompt.kind === 'RESPOND_WUXIE' ||
      viewerPrompt.kind === 'RESPOND_YES_NO' ||
      viewerPrompt.kind === 'REORDER_CARDS' ||
      viewerPrompt.kind === 'RESPOND_PREVENT_WIN')
      ? viewerPrompt
      : null;

  const handFloatingPrompt =
    targetPrompt ?? ownCardsPrompt ?? challengePrompt ?? nanmanPrompt ?? substitutePrompt ?? null;

  // Compute hand playability & selection mode seamlessly across all in-hand prompts.
  const handPlayableUids = (() => {
    if (ownCardsPrompt) return ownCardsPrompt.eligibleCardUids;
    if (challengePrompt) return challengePrompt.playableCardUids;
    if (nanmanPrompt) return nanmanPrompt.playableShaUids;
    if (substitutePrompt) return substitutePrompt.eligibleCardUids;
    if (turnPrompt) return turnPrompt.playableCardUids;
    return [];
  })();

  const handPlayableCombos = (() => {
    if (challengePrompt) return challengePrompt.playableCombos;
    if (turnPrompt) return turnPrompt.playableCombos;
    return [];
  })();

  const handActive = Boolean(
    viewerId && (turnPrompt || ownCardsPrompt || challengePrompt || nanmanPrompt || substitutePrompt),
  );

  const handleToggleHandSelect = ownCardsPrompt
    ? (uid: string) => {
        setSelectedCardUids((prev) => {
          if (prev.includes(uid)) return prev.filter((id) => id !== uid);
          if (ownCardsPrompt.maxCount === 1) return [uid];
          if (prev.length >= ownCardsPrompt.maxCount) return prev;
          return [...prev, uid];
        });
      }
    : undefined;

  // Direct tabletop seat target click handler.
  const handleSelectTarget = (targetId: PlayerId) => {
    if (!targetPrompt || !targetPrompt.eligiblePlayerIds.includes(targetId)) return;
    const instantSingle =
      targetPrompt.minCount === 1 && targetPrompt.maxCount === 1 && !targetPrompt.canPass;
    if (instantSingle) {
      dispatch({
        type: 'RESPOND_TARGETS',
        playerId: targetPrompt.playerId,
        promptId: targetPrompt.id,
        targetIds: [targetId],
      });
      return;
    }
    setSelectedTargetIds((prev) => {
      if (prev.includes(targetId)) return prev.filter((id) => id !== targetId);
      if (targetPrompt.maxCount === 1) return [targetId];
      if (prev.length >= targetPrompt.maxCount) return prev;
      return [...prev, targetId];
    });
  };

  // Unified card play handler (normal turn + ZhaoYun Longdan + challenge + nanman + substitute).
  const handlePlayCard = (uid: string) => {
    if (!viewerId) return;

    if (substitutePrompt) {
      dispatch({
        type: 'PLAY_CARD',
        playerId: viewerId,
        promptId: substitutePrompt.id,
        cardUid: uid,
        asSlug: substitutePrompt.requestedSlug,
        ...(substitutePrompt.requiredColor ? { chosenColor: substitutePrompt.requiredColor } : {}),
      });
      return;
    }

    if (challengePrompt || nanmanPrompt) {
      const pid = (challengePrompt ?? nanmanPrompt)!.id;
      dispatch({ type: 'PLAY_CARD', playerId: viewerId, cardUid: uid, promptId: pid });
      return;
    }

    if (!turnPrompt) return;
    const card = selfHand.find((entry) => entry.uid === uid);
    const longdanModes = resolveLongdanPlayModes(state, selfPlayer, card);
    if (card && longdanModes && longdanModes.length > 1) {
      setLongdanPending({ card, modes: longdanModes });
      return;
    }
    const asSlug = longdanModes && longdanModes.length === 1 ? longdanModes[0] : undefined;
    dispatch({
      type: 'PLAY_CARD',
      playerId: viewerId,
      cardUid: uid,
      ...(asSlug ? { asSlug } : {}),
      promptId: turnPrompt.id,
    });
  };

  const handlePlayCombo = (combo: { cardUids: string[]; asSlug: string }) => {
    if (!viewerId) return;
    const pid = (challengePrompt ?? turnPrompt)?.id;
    dispatch({
      type: 'PLAY_COMBO',
      playerId: viewerId,
      cardUids: combo.cardUids,
      asSlug: combo.asSlug,
      ...(pid ? { promptId: pid } : {}),
    });
  };

  // Compute physical toss-in vector from source player seat to center pile.
  const sourceAnchor = getSeatAnchor(players, viewerId, state.baseCard.sourcePlayerId);
  const tossOrigin = {
    dx: (sourceAnchor.x - 50) * 5.2,
    dy: (sourceAnchor.y - 53) * 3.8,
  };

  const roomCode = (() => {
    if (props.roomCode) return props.roomCode;
    if (!isSandbox && storeRoom?.code) return storeRoom.code;
    const compact = state.matchId.replace(/^sandbox_/, '').replace(/[^a-zA-Z0-9]/g, '');
    return compact.slice(-6).toUpperCase() || state.matchId;
  })();

  const latestLog = state.recentLogs.at(-1)?.text ?? null;
  const waitingForOther =
    state.waitingForPlayerId !== null &&
    state.waitingForPlayerId !== viewerId &&
    state.phase === 'playing';
  const waitingPlayerName = state.waitingForPlayerId
    ? (() => {
        const p = players.find((entry) => entry.id === state.waitingForPlayerId);
        return p?.general?.nameCn ? `${p.general.nameCn}（${p.name}）` : p?.name ?? state.waitingForPlayerId;
      })()
    : null;

  const selfEligibleTarget = Boolean(
    targetPrompt && viewerId && targetPrompt.eligiblePlayerIds.includes(viewerId),
  );
  const selfSelectedTarget = Boolean(viewerId && selectedTargetIds.includes(viewerId));
  const cardBackUrl = joinAssetUrl(assetBaseUrl, CARD_BACK_ASSET.webp1x);

  return (
    <div className="u3k-room relative flex h-dvh w-screen flex-col overflow-hidden">
      {/* =================================================================== */}
      {/* Minimal Top Edge HUD (Room info + quiet single-line ticker + tools) */}
      {/* =================================================================== */}
      <header className="relative z-40 flex h-12 shrink-0 items-center justify-between gap-3 px-4">
        {/* Left: Room & mode wooden plaque */}
        <div className="flex items-center gap-2">
          <div className="u3k-plaque inline-flex items-center gap-2 rounded-lg px-3 py-1 text-xs">
            <Hash className="h-3.5 w-3.5 opacity-65" aria-hidden="true" />
            <span className="font-mono font-bold tracking-wider">{roomCode}</span>
            <span className="opacity-30">|</span>
            <span className="u3k-serif font-bold">{modeLabelOf(state.mode)}</span>
            <span className="opacity-30">|</span>
            <span className="tabular-nums opacity-80">第 {state.turnNumber} 回合</span>
          </div>

          {!isSandbox && connectionStatus !== 'connected' && (
            <span className="rounded-lg bg-rose-700 px-2.5 py-1 text-[11px] font-bold text-amber-50 shadow">
              {connectionStatus === 'reconnecting' ? '断线重连中…' : '已断开'}
            </span>
          )}
        </div>

        {/* Center: Quiet single-line latest action / waiting ticker */}
        <div className="pointer-events-none flex min-w-0 max-w-xl flex-1 justify-center">
          {(waitingForOther || latestLog) && (
            <div className="u3k-plaque truncate rounded-full px-4 py-1 text-xs">
              {waitingForOther ? (
                <span>
                  等待 <strong>{waitingPlayerName}</strong> 行动…
                </span>
              ) : (
                <span className="opacity-85">{latestLog}</span>
              )}
            </div>
          )}
        </div>

        {/* Right: Table skin switch + Sound + Collapsible Ledger + Sandbox + Leave */}
        <div className="flex items-center gap-1.5">
          <TableSkinToggle />
          <SoundToggleButton />

          <button
            type="button"
            onClick={() => {
              playSoundFx('select');
              setLogOpen((open) => !open);
            }}
            aria-expanded={logOpen}
            className={`u3k-plaque inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:brightness-105 ${
              logOpen ? 'ring-2 ring-amber-500/70' : ''
            }`}
          >
            <ScrollText className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
            <span>战报手札</span>
            <span className="tabular-nums opacity-60">{state.recentLogs.length}</span>
          </button>

          <button
            type="button"
            onClick={handleEnterSandbox}
            className="u3k-plaque inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:brightness-105"
          >
            <FlaskConical className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
            <span>沙盒</span>
          </button>

          <button
            type="button"
            onClick={handleLeave}
            className="u3k-plaque inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:brightness-105"
          >
            <LogOut className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
            <span>离开</span>
          </button>
        </div>
      </header>

      {/* =================================================================== */}
      {/* 2.5D Tilted Physical Tabletop Stage                                 */}
      {/* =================================================================== */}
      <main className="u3k-camera relative min-h-0 flex-1 overflow-visible">
        <div className="u3k-table-plane absolute inset-x-10 top-1 bottom-24">
          {/* Beveled Solid Wood Table Rail */}
          <div className="u3k-table-rail h-full w-full rounded-[38px] p-4">
            {/* Playmat / Solid Wood Surface */}
            <div className="u3k-table-surface relative h-full w-full overflow-visible rounded-[26px]">
              {/* Woven linen / walnut wood grain */}
              <div
                aria-hidden="true"
                className="u3k-table-grain pointer-events-none absolute inset-0 rounded-[26px]"
              />
              {/* Subtle stitched playmat inner border */}
              <div
                aria-hidden="true"
                className="u3k-stitch-frame pointer-events-none absolute inset-4 rounded-[18px]"
              />

              {/* Horseshoe Opponent Seats resting physically on the tabletop */}
              <SeatRing
                players={players}
                currentPlayerId={state.currentPlayerId}
                waitingForPlayerId={state.waitingForPlayerId}
                viewerId={viewerId}
                assetBaseUrl={assetBaseUrl}
                direction={state.direction}
                mode={state.mode}
                layout="horseshoe"
                selectableTargetIds={targetPrompt?.eligiblePlayerIds}
                selectedTargetIds={selectedTargetIds}
                onSelectTarget={handleSelectTarget}
                onCatchWushuang={(targetId) => {
                  if (!viewerId) return;
                  dispatch({ type: 'CATCH_WUSHUANG', playerId: viewerId, targetId });
                }}
                onInspectGeneral={setInspectGeneral}
              />

              {/* Dead-Center Physical Deck, Scattered Base Pile & Color Chips */}
              <div className="absolute left-1/2 top-[54%] z-10 -translate-x-1/2 -translate-y-1/2">
                <BaseCardArea
                  baseCard={state.baseCard}
                  challenge={state.challenge}
                  direction={state.direction}
                  deckCount={state.deckCount}
                  discardCount={state.discardCount}
                  cardBackPath={CARD_BACK_ASSET.webp1x}
                  assetBaseUrl={assetBaseUrl}
                  canDraw={canDraw}
                  canDeclareWushuang={canDeclareWushuang}
                  topDiscard={state.topDiscard}
                  tossOrigin={tossOrigin}
                  colorPrompt={colorPrompt}
                  onChooseColor={(color: MonoColor) => {
                    if (!colorPrompt) return;
                    dispatch({
                      type: 'RESPOND_COLOR',
                      playerId: colorPrompt.playerId,
                      promptId: colorPrompt.id,
                      color,
                    });
                  }}
                  onDraw={() => {
                    if (!viewerId || !canDraw) return;
                    dispatch({
                      type: 'DRAW_CARD',
                      playerId: viewerId,
                      ...(turnPrompt ? { promptId: turnPrompt.id } : {}),
                    });
                  }}
                  onDeclareWushuang={() => {
                    if (!viewerId || !canDeclareWushuang) return;
                    dispatch({ type: 'DECLARE_WUSHUANG', playerId: viewerId });
                  }}
                />
              </div>

              {/* Deck-to-Seat Physical Card Draw Flight Layer */}
              <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden rounded-[26px]">
                <AnimatePresence>
                  {drawFlights.map((flight) => (
                    <motion.img
                      key={flight.id}
                      src={cardBackUrl}
                      alt=""
                      draggable={false}
                      initial={{ left: '38%', top: '53%', scale: 0.95, rotate: -6, opacity: 0.95 }}
                      animate={{
                        left: `${flight.toX}%`,
                        top: `${flight.toY}%`,
                        scale: 0.55,
                        rotate: 12,
                        opacity: 0.15,
                      }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.44, delay: flight.delay, ease: 'easeOut' }}
                      className="u3k-phys-card absolute h-24 w-16 -translate-x-1/2 -translate-y-1/2 object-contain"
                    />
                  ))}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </div>

        {/* Diegetic Carved Wooden Tray (Blind Qixi / Wuxie / YesNo / Guanxing / PreventWin) */}
        {trayPrompt && (
          <div className="pointer-events-none absolute inset-x-0 bottom-[214px] z-50 flex justify-center px-6">
            <DiegeticTray
              prompt={trayPrompt}
              selfHand={selfHand}
              players={players}
              assetBaseUrl={assetBaseUrl}
              onDispatch={dispatch}
            />
          </div>
        )}

        {/* ================================================================= */}
        {/* Foreground Bottom Zone: Upright Physical Hand + Self Station       */}
        {/* ================================================================= */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-40 flex items-end justify-between gap-4 px-8 pb-2">
          {/* Center-Left Upright Physical Fanned Hand */}
          <div className="pointer-events-auto min-w-0 flex-1">
            {viewerId === null ? (
              <div className="u3k-plaque mx-auto mb-6 max-w-sm rounded-xl px-5 py-3 text-center text-xs opacity-80">
                观战视角 · 可自由观察牌桌全局与战报手札
              </div>
            ) : (
              <CardHand
                cards={selfHand}
                playableUids={handPlayableUids}
                selectedUids={ownCardsPrompt ? selectedCardUids : undefined}
                playableCombos={handPlayableCombos}
                assetBaseUrl={assetBaseUrl}
                disabled={!handActive}
                twoStepPlay={!ownCardsPrompt}
                floatingBar={
                  handFloatingPrompt ? (
                    <HandFloatingBar
                      prompt={handFloatingPrompt}
                      players={players}
                      selectedTargetIds={selectedTargetIds}
                      selectedCardUids={selectedCardUids}
                      onDispatch={dispatch}
                    />
                  ) : undefined
                }
                onPlayCard={handlePlayCard}
                onPlayCombo={handlePlayCombo}
                onToggleSelect={handleToggleHandSelect}
              />
            )}
          </div>

          {/* Lower-Right Self Physical General Card + Wooden Skill Seals + End Turn */}
          <div className="shrink-0 pb-1">
            <SelfTableStation
              player={selfPlayer}
              mode={state.mode}
              assetBaseUrl={assetBaseUrl}
              turnPrompt={turnPrompt}
              isViewer={viewerId !== null}
              isSelectableTarget={selfEligibleTarget}
              isSelectedTarget={selfSelectedTarget}
              onSelectSelfTarget={() => {
                if (viewerId) handleSelectTarget(viewerId);
              }}
              onInspectGeneral={setInspectGeneral}
              onActivateSkill={(skillId) => {
                if (!viewerId || !turnPrompt) return;
                dispatch({
                  type: 'ACTIVATE_SKILL',
                  playerId: viewerId,
                  skillId,
                  promptId: turnPrompt.id,
                });
              }}
              onDraw={() => {
                if (!viewerId || !canDraw || !turnPrompt) return;
                dispatch({ type: 'DRAW_CARD', playerId: viewerId, promptId: turnPrompt.id });
              }}
              onEndTurn={() => {
                if (!viewerId || !turnPrompt) return;
                dispatch({ type: 'PASS', playerId: viewerId, promptId: turnPrompt.id });
              }}
            />
          </div>
        </div>

        {/* Collapsible 「战报手札」 Drawer */}
        <AnimatePresence initial={false}>
          {logOpen && (
            <motion.aside
              key="ledger-drawer"
              initial={{ x: 340, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 340, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 300, damping: 28 }}
              className="u3k-tray absolute inset-y-2 right-3 z-[60] flex w-[21rem] flex-col gap-2 rounded-2xl p-2.5"
            >
              <div className="flex items-center justify-between px-1">
                <span className="u3k-serif text-xs font-bold tracking-wider">对局战报手札</span>
                <button
                  type="button"
                  onClick={() => setLogOpen(false)}
                  aria-label="收起战报手札"
                  className="u3k-plaque cursor-pointer rounded-lg p-1"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
              <ActionLog logs={state.recentLogs} maxHeightClass="min-h-0 flex-1" />
            </motion.aside>
          )}
        </AnimatePresence>
      </main>

      {/* ZhaoYun 【龙胆】 Carved Tabletop Choice Tray */}
      <AnimatePresence>
        {longdanPending && viewerId && turnPrompt && (
          <LongdanChoiceModal
            card={longdanPending.card}
            allowedModes={longdanPending.modes}
            assetBaseUrl={assetBaseUrl}
            onChoose={(asSlug) => {
              const cardUid = longdanPending.card.uid;
              setLongdanPending(null);
              dispatch({
                type: 'PLAY_CARD',
                playerId: viewerId,
                cardUid,
                asSlug,
                promptId: turnPrompt.id,
              });
            }}
            onCancel={() => setLongdanPending(null)}
          />
        )}
      </AnimatePresence>

      {/* 2x Ultra-HD General Card Inspector */}
      <AnimatePresence>
        {inspectGeneral && (
          <GeneralInspectorModal
            general={inspectGeneral}
            assetBaseUrl={assetBaseUrl}
            onClose={() => setInspectGeneral(null)}
          />
        )}
      </AnimatePresence>

      {/* Restrained Seal Notices & Realistic Tabletop Audio */}
      <TableAnimations actionLog={state.recentLogs} winner={state.winner} />

      {/* Match Victory Tabletop Plaque */}
      <VictoryBanner winner={state.winner} players={players} onReturnLobby={handleLeave} />
    </div>
  );
}

export default TablePage;
