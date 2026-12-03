import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bot,
  Check,
  Copy,
  Crown,
  DoorOpen,
  FlaskConical,
  LogIn,
  Play,
  Plus,
  RefreshCw,
  Server,
  Settings2,
  Sparkles,
  Swords,
  Trash2,
  User,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type {
  Faction,
  GameModeId,
  GeneralInfo,
  GeneralSlug,
  RulePolicy,
  RoomSnapshot,
  SkillMeta,
} from '@u3k/protocol';
import {
  CARD_BACK_ASSET,
  GENERAL_MAP,
  POLICY_PRESETS,
  createCardInstance,
} from '@u3k/rules-pack';
import PolicyConfigPanel, { type PolicyPresetId } from '../components/PolicyConfigPanel';
import { RulePackExporter } from '../components/RulePackExporter';
import { TableSkinToggle } from '../components/TableSkinToggle';
import { SoundToggleButton } from '../components/TableAnimations';
import { getAssetBaseUrl, getGeneralCardUrl } from '../lib/assetUrl';
import { playSoundFx } from '../lib/soundFx';
import { useGameStore, type ConnectionStatus } from '../stores/gameStore';

const NICKNAME_KEY = 'u3k:lobby:nickname';
const SERVER_URL_KEY = 'u3k:lobby:serverUrl';
const ROOM_POLL_INTERVAL_MS = 10_000;
const PLAYER_COUNTS = [2, 3, 4, 5, 6, 7, 8] as const;

const CREATE_MODES: Array<{ id: GameModeId; label: string; hint: string }> = [
  { id: 'uno', label: 'UNO 模式', hint: '出完手牌即胜，节奏爽快' },
  { id: 'identity_team', label: '身份组队', hint: '主忠内反两大阵营对抗（4–8人）' },
];

const MODE_LABELS: Record<string, string> = {
  uno: 'UNO 模式',
  identity_team: '身份组队',
};

const CONNECTION_META: Record<ConnectionStatus, { label: string; dot: string }> = {
  idle: { label: '未连接', dot: 'bg-stone-400' },
  connecting: { label: '连接中…', dot: 'bg-amber-500 animate-pulse' },
  connected: { label: '已联机', dot: 'bg-emerald-500' },
  reconnecting: { label: '重连中…', dot: 'bg-amber-500 animate-pulse' },
  disconnected: { label: '已断开', dot: 'bg-rose-600' },
};

const FACTION_SEAL: Record<Faction, { bg: string; text: string }> = {
  wei: { bg: '#1e4f8a', text: '#eff6ff' },
  shu: { bg: '#a3262a', text: '#fef2f2' },
  wu: { bg: '#1b6d46', text: '#f0fdf4' },
  qun: { bg: '#8a6220', text: '#fffbeb' },
};

const SKILL_TYPE_LABELS: Record<SkillMeta['type'], string> = {
  normal: '普通技',
  limited: '限定技',
  locked: '锁定技',
};

const SHOWCASE_GENERALS: GeneralSlug[] = ['zhaoyun', 'daqiao', 'caocao', 'lvbu'];
const SHOWCASE_HAND_CARDS = [
  createCardInstance('jiu_sha_red'),
  createCardInstance('shan_wild'),
  createCardInstance('tao_green'),
  createCardInstance('weijisifu_wild'),
  createCardInstance('shandian_wild'),
];

interface RoomListEntry {
  roomId: string;
  code: string;
  status: RoomSnapshot['status'];
  mode: GameModeId;
  maxPlayers: number;
  playerCount: number;
  hostName?: string;
}

function readStored(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Non-fatal.
  }
}

function resolveAsset(base: string, path: string): string {
  if (/^https?:\/\//.test(path) || path.startsWith('/')) return path;
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function roomsEndpoint(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (trimmed === '') return '/api/rooms';
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    const protocol =
      parsed.protocol === 'wss:' ? 'https:' : parsed.protocol === 'ws:' ? 'http:' : parsed.protocol;
    return `${protocol}//${parsed.host}/api/rooms`;
  } catch {
    return '/api/rooms';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeRoomList(payload: unknown): RoomListEntry[] {
  let rawList: unknown[] = [];
  if (Array.isArray(payload)) rawList = payload;
  else if (isRecord(payload)) {
    if (Array.isArray(payload.rooms)) rawList = payload.rooms;
    else if (Array.isArray(payload.data)) rawList = payload.data;
  }

  const entries: RoomListEntry[] = [];
  for (const raw of rawList) {
    if (!isRecord(raw)) continue;
    const code = typeof raw.code === 'string' ? raw.code : '';
    if (!code) continue;
    const config = isRecord(raw.config) ? raw.config : {};
    const seats = Array.isArray(raw.seats) ? raw.seats.filter(isRecord) : [];
    const maxPlayers =
      typeof config.maxPlayers === 'number'
        ? config.maxPlayers
        : typeof raw.maxPlayers === 'number'
          ? raw.maxPlayers
          : Math.max(seats.length, 2);
    const mode = (typeof config.mode === 'string'
      ? config.mode
      : typeof raw.mode === 'string'
        ? raw.mode
        : 'uno') as GameModeId;
    const statusRaw = typeof raw.status === 'string' ? raw.status : 'lobby';
    const status: RoomSnapshot['status'] =
      statusRaw === 'selecting_general' || statusRaw === 'playing' || statusRaw === 'finished'
        ? statusRaw
        : 'lobby';
    const hostSeat = seats.find((seat) => seat.isHost === true);
    const hostName =
      hostSeat && typeof hostSeat.name === 'string' && hostSeat.name.length > 0
        ? hostSeat.name
        : undefined;
    entries.push({
      roomId: typeof raw.roomId === 'string' ? raw.roomId : code,
      code,
      status,
      mode,
      maxPlayers,
      playerCount: typeof raw.playerCount === 'number' ? raw.playerCount : seats.length,
      ...(hostName ? { hostName } : {}),
    });
  }
  return entries;
}

/** Round-table seating anchors for waiting room (2..8 seats). */
function waitingSeatPositions(maxPlayers: number): Array<{ x: number; y: number }> {
  const n = Math.max(2, Math.min(8, maxPlayers));
  return Array.from({ length: n }).map((_, i) => {
    // Start seat 0 at bottom (90deg) and go counter-clockwise around an ellipse.
    const angle = Math.PI / 2 - (i * 2 * Math.PI) / n;
    return {
      x: 50 + Math.cos(angle) * 39,
      y: 50 + Math.sin(angle) * 37,
    };
  });
}

// ---------------------------------------------------------------------------
// General Flip-Card Draft Stage (room.status === 'selecting_general')
// ---------------------------------------------------------------------------

function GeneralFlipDraftStage({
  room,
  selfPlayerId,
  assetBaseUrl,
  onSelectGeneral,
  onLeaveRoom,
}: {
  room: RoomSnapshot;
  selfPlayerId: string | null;
  assetBaseUrl: string;
  onSelectGeneral: (slug: GeneralSlug) => void;
  onLeaveRoom: () => void;
}) {
  const selfSeat = room.seats.find((s) => s.playerId === selfPlayerId);
  const offeredSlugs = selfSeat?.offeredGenerals ?? [];
  const chosenSlug = selfSeat?.selectedGeneral;

  const [revealedCount, setRevealedCount] = useState(0);
  const [hoveredSlug, setHoveredSlug] = useState<GeneralSlug | null>(null);

  const offeredKey = offeredSlugs.join(',');

  // Deal face-down, then smoothly 3D-flip each candidate general face-up one by one!
  useEffect(() => {
    setRevealedCount(0);
    if (offeredSlugs.length === 0) return;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    offeredSlugs.forEach((_slug, idx) => {
      const timer = setTimeout(() => {
        setRevealedCount((prev) => Math.max(prev, idx + 1));
        playSoundFx('flip');
      }, 220 + idx * 145);
      timers.push(timer);
    });
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [offeredKey, offeredSlugs.length]);

  const cardBackUrl = resolveAsset(assetBaseUrl, CARD_BACK_ASSET.webp1x);
  const activeInspectSlug = hoveredSlug ?? chosenSlug ?? offeredSlugs[0] ?? null;
  const activeInspectGeneral = activeInspectSlug ? GENERAL_MAP[activeInspectSlug] : undefined;

  return (
    <div className="relative flex h-full w-full flex-col items-center justify-between px-10 py-6">
      {/* Top: Seat readiness status along far edge of table */}
      <div className="flex w-full items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {room.seats.map((seat) => {
            const done = Boolean(seat.selectedGeneral);
            return (
              <div
                key={seat.playerId}
                className={`u3k-plaque flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs ${
                  done ? 'ring-1 ring-emerald-500/70' : ''
                }`}
              >
                {seat.isBot ? (
                  <Bot className="h-3.5 w-3.5 opacity-65" aria-hidden="true" />
                ) : (
                  <User className="h-3.5 w-3.5 opacity-65" aria-hidden="true" />
                )}
                <span className="font-semibold">{seat.name}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    done
                      ? 'bg-emerald-700 text-emerald-50'
                      : 'bg-amber-700 text-amber-50'
                  }`}
                >
                  {done ? '已选将' : '挑将中…'}
                </span>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onLeaveRoom}
          className="u3k-plaque inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:brightness-105"
        >
          <DoorOpen className="h-3.5 w-3.5" aria-hidden="true" />
          离开房间
        </button>
      </div>

      {/* Center: Physical General Cards Dealt & 3D Flipped on the Tabletop */}
      <div className="flex flex-col items-center gap-5">
        <div className="text-center">
          <p className="u3k-serif text-xs tracking-[0.35em] opacity-65">
            {MODE_LABELS[room.config.mode] ?? room.config.mode} · 房号 {room.code}
          </p>
          <h2 className="u3k-serif mt-1 text-2xl font-black tracking-[0.14em]">
            {chosenSlug ? '已选定出战武将，等待其余席位落定' : '从桌上候选武将牌中点选你的主将'}
          </h2>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-7 py-2">
          {offeredSlugs.map((slug, idx) => {
            const info = GENERAL_MAP[slug];
            if (!info) return null;
            const flippedFaceUp = idx < revealedCount;
            const isChosen = chosenSlug === slug;
            const isHovered = hoveredSlug === slug;
            const mid = (offeredSlugs.length - 1) / 2;
            const tilt = (idx - mid) * 2.2;
            const seal = FACTION_SEAL[info.faction];

            return (
              <motion.button
                key={slug}
                type="button"
                disabled={Boolean(chosenSlug)}
                initial={{ opacity: 0, y: -40, scale: 0.9 }}
                animate={{
                  opacity: chosenSlug && !isChosen ? 0.45 : 1,
                  y: isChosen ? -18 : isHovered ? -14 : 0,
                  scale: isChosen ? 1.08 : isHovered ? 1.06 : 1,
                  rotate: isChosen || isHovered ? 0 : tilt,
                }}
                transition={{ type: 'spring', stiffness: 260, damping: 22 }}
                onMouseEnter={() => setHoveredSlug(slug)}
                onMouseLeave={() => setHoveredSlug((curr) => (curr === slug ? null : curr))}
                onClick={() => {
                  if (chosenSlug) return;
                  playSoundFx('card');
                  onSelectGeneral(slug);
                }}
                className={`group relative flex flex-col items-center gap-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400 ${
                  chosenSlug ? 'cursor-default' : 'cursor-pointer'
                }`}
              >
                <div className="u3k-flip-scene relative h-[246px] w-[176px]">
                  <div className={`u3k-flip-inner ${flippedFaceUp ? '' : 'is-flipped'}`}>
                    {/* Front: crisp 2x physical general card */}
                    <div className="u3k-flip-face">
                      <img
                        src={getGeneralCardUrl(slug, '2x')}
                        alt={`${info.nameCn} 武将牌`}
                        draggable={false}
                        className="u3k-phys-card h-full w-full object-contain"
                        style={
                          isChosen || isHovered
                            ? {
                                filter:
                                  'drop-shadow(0 0 14px rgba(234,179,8,0.8)) var(--u3k-card-shadow-lift)',
                              }
                            : undefined
                        }
                      />
                    </div>
                    {/* Back: physical card back before flip */}
                    <div className="u3k-flip-face u3k-flip-back">
                      <img
                        src={cardBackUrl}
                        alt="待翻开武将牌"
                        draggable={false}
                        className="u3k-phys-card h-full w-full object-contain"
                      />
                    </div>
                  </div>

                  {isChosen && (
                    <span className="u3k-serif u3k-seal-stamp absolute -right-2 -top-2 z-20 flex h-11 w-11 items-center justify-center rounded-full border-2 border-amber-200 bg-gradient-to-br from-rose-600 to-red-900 text-xs font-black text-amber-50 shadow-xl">
                      已选
                    </span>
                  )}
                </div>

                <div className="u3k-plaque flex items-center gap-1.5 rounded-full px-3 py-1 text-xs">
                  <span
                    className="u3k-serif rounded px-1.5 py-0.5 text-[10px] font-bold"
                    style={{ backgroundColor: seal.bg, color: seal.text }}
                  >
                    {info.factionCn}
                  </span>
                  <span className="u3k-serif font-bold">{info.nameCn}</span>
                  <span className="text-[11px] opacity-65">{info.titleCn}</span>
                </div>
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Bottom: Live parchment skill reader for hovered / selected general */}
      <div className="w-full max-w-3xl">
        {activeInspectGeneral && (
          <div className="u3k-tray flex items-start gap-5 rounded-2xl px-5 py-3.5">
            <div className="shrink-0">
              <p className="u3k-serif text-base font-black tracking-wider">
                {activeInspectGeneral.nameCn}
              </p>
              <p className="text-[11px] opacity-70">
                {activeInspectGeneral.factionCn}势力 · {activeInspectGeneral.titleCn}
              </p>
            </div>
            <div className="grid flex-1 grid-cols-1 gap-2 border-l border-current/15 pl-4 sm:grid-cols-2">
              {activeInspectGeneral.skills.map((skill) => (
                <div key={skill.id}>
                  <div className="flex items-center gap-1.5">
                    <span className="u3k-serif text-xs font-bold">【{skill.name}】</span>
                    <span className="rounded border border-current/25 px-1 text-[9px] opacity-75">
                      {SKILL_TYPE_LABELS[skill.type]}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed opacity-85">{skill.desc}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// LobbyPage (Continuous 2.5D Physical Tabletop Home / Waiting Table / Draft)
// ---------------------------------------------------------------------------

export function LobbyPage() {
  const serverUrl = useGameStore((s) => s.serverUrl);
  const connectionStatus = useGameStore((s) => s.connectionStatus);
  const room = useGameStore((s) => s.room);
  const maskedState = useGameStore((s) => s.maskedState);
  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const lastError = useGameStore((s) => s.lastError);

  const connect = useGameStore((s) => s.connect);
  const setServerUrl = useGameStore((s) => s.setServerUrl);
  const clearError = useGameStore((s) => s.clearError);
  const createRoom = useGameStore((s) => s.createRoom);
  const joinRoom = useGameStore((s) => s.joinRoom);
  const leaveRoom = useGameStore((s) => s.leaveRoom);
  const updateRoomConfig = useGameStore((s) => s.updateRoomConfig);
  const addBot = useGameStore((s) => s.addBot);
  const removeBot = useGameStore((s) => s.removeBot);
  const setReady = useGameStore((s) => s.setReady);
  const startSelectGeneral = useGameStore((s) => s.startSelectGeneral);
  const selectGeneral = useGameStore((s) => s.selectGeneral);
  const setActivePage = useGameStore((s) => s.setActivePage);
  const initSandboxMatch = useGameStore((s) => s.initSandboxMatch);
  const sandboxState = useGameStore((s) => s.sandboxState);

  const [nickname, setNickname] = useState(() => readStored(NICKNAME_KEY) || '主公');
  const [serverDraft, setServerDraft] = useState(
    () => readStored(SERVER_URL_KEY) ?? useGameStore.getState().serverUrl,
  );
  const [serverOpen, setServerOpen] = useState(false);
  const [createMode, setCreateMode] = useState<GameModeId>('uno');
  const [createMaxPlayers, setCreateMaxPlayers] = useState(4);
  const [joinCode, setJoinCode] = useState('');
  const [rooms, setRooms] = useState<RoomListEntry[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);
  const [previewGeneral, setPreviewGeneral] = useState<GeneralInfo | null>(null);

  // 1-click quick solo match orchestrator (1 human + 3 bots -> auto ready -> start general draft!)
  const quickStartRef = useRef<{
    active: boolean;
    targetSeats: number;
    botsSent: boolean;
    readySent: boolean;
    started: boolean;
  }>({
    active: false,
    targetSeats: 4,
    botsSent: false,
    readySent: false,
    started: false,
  });

  const assetBaseUrl = getAssetBaseUrl(serverUrl) ?? '/assets/cards';

  // Auto-connect to server on mount.
  useEffect(() => {
    if (connectionStatus === 'idle') {
      connect(serverDraft);
    }
  }, [connectionStatus, connect, serverDraft]);

  // Auto-enter TablePage when match begins.
  useEffect(() => {
    if (room?.status === 'playing' && maskedState) {
      setActivePage('table');
    }
  }, [room?.status, maskedState, setActivePage]);

  // Quick-start automation: fill 3 AI bots once, mark ready once, launch general draft!
  useEffect(() => {
    const qs = quickStartRef.current;
    if (!qs.active || !room) return;
    if (room.status !== 'lobby') {
      qs.active = false;
      return;
    }
    const selfSeat = room.seats.find((s) => s.playerId === selfPlayerId);
    if (!selfSeat?.isHost) return;

    if (!qs.botsSent && room.seats.length < qs.targetSeats) {
      qs.botsSent = true;
      const needed = qs.targetSeats - room.seats.length;
      for (let i = 0; i < needed; i += 1) {
        addBot();
      }
      return;
    }
    if (!qs.readySent && !selfSeat.ready) {
      qs.readySent = true;
      setReady(true);
      return;
    }
    if (!qs.started && room.seats.length >= qs.targetSeats && room.seats.every((s) => s.ready)) {
      qs.started = true;
      qs.active = false;
      startSelectGeneral();
    }
  }, [room, selfPlayerId, addBot, setReady, startSelectGeneral]);

  // Poll live LAN rooms when on Home screen.
  const refreshRooms = useCallback(async () => {
    setRoomsLoading(true);
    try {
      const res = await fetch(roomsEndpoint(serverUrl));
      if (res.ok) {
        const data = (await res.json()) as unknown;
        setRooms(normalizeRoomList(data));
      }
    } catch {
      // Non-fatal if offline.
    } finally {
      setRoomsLoading(false);
    }
  }, [serverUrl]);

  useEffect(() => {
    if (room) return;
    void refreshRooms();
    const timer = setInterval(() => {
      void refreshRooms();
    }, ROOM_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [room, refreshRooms]);

  const effectiveName = nickname.trim() || '主公';

  const handleQuickSolo = () => {
    playSoundFx('card');
    clearError();
    writeStored(NICKNAME_KEY, effectiveName);
    quickStartRef.current = {
      active: true,
      targetSeats: 4,
      botsSent: false,
      readySent: false,
      started: false,
    };
    createRoom(effectiveName, { mode: createMode, maxPlayers: 4 });
  };

  const handleCreateRoom = () => {
    playSoundFx('chip');
    clearError();
    writeStored(NICKNAME_KEY, effectiveName);
    quickStartRef.current = {
      active: false,
      targetSeats: 4,
      botsSent: false,
      readySent: false,
      started: false,
    };
    createRoom(effectiveName, { mode: createMode, maxPlayers: createMaxPlayers });
  };

  const handleJoinRoom = (codeRaw: string) => {
    const code = codeRaw.trim().toUpperCase();
    if (!code) return;
    playSoundFx('chip');
    writeStored(NICKNAME_KEY, effectiveName);
    joinRoom(code, effectiveName);
  };

  const handleSaveServer = () => {
    const trimmed = serverDraft.trim();
    writeStored(SERVER_URL_KEY, trimmed);
    setServerUrl(trimmed);
    connect(trimmed);
    setServerOpen(false);
  };

  const handleEnterSandbox = () => {
    playSoundFx('select');
    if (!sandboxState) initSandboxMatch();
    setActivePage('sandbox');
  };

  const handlePolicyPatch = (patch: Partial<RulePolicy>) => {
    if (!room) return;
    updateRoomConfig({ policy: { ...room.config.policy, ...patch } });
  };

  const handleApplyPreset = (presetId: PolicyPresetId) => {
    const preset = POLICY_PRESETS[presetId];
    if (preset) updateRoomConfig({ policy: { ...preset } });
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      playSoundFx('chip');
      setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      // Clipboard may be restricted on plain HTTP LAN; ignore gracefully.
    }
  };

  const conn = CONNECTION_META[connectionStatus];
  const selfSeat = room?.seats.find((s) => s.playerId === selfPlayerId) ?? null;
  const isHost = Boolean(selfSeat?.isHost);
  const cardBackUrl = resolveAsset(assetBaseUrl, CARD_BACK_ASSET.webp1x);

  return (
    <div className="u3k-room relative flex h-dvh w-screen flex-col overflow-hidden">
      {/* =================================================================== */}
      {/* Top Wooden Header Bar                                               */}
      {/* =================================================================== */}
      <header className="relative z-40 flex h-14 shrink-0 items-center justify-between gap-4 px-6">
        <div className="flex items-center gap-3">
          <div className="u3k-btn-accent u3k-serif flex h-9 w-9 items-center justify-center rounded-xl text-base font-black shadow">
            U
          </div>
          <div>
            <h1 className="u3k-serif text-lg font-black leading-none tracking-[0.18em]">
              U三国 · 实景桌游
            </h1>
            <p className="mt-0.5 text-[11px] opacity-65">2024 游卡正版实体规则 · 108 张牌 · 32 名武将</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Connection status + collapsible server input */}
          <button
            type="button"
            onClick={() => setServerOpen((v) => !v)}
            className="u3k-plaque inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition hover:brightness-105"
            title="点击配置联机服务器地址"
          >
            <span className={`h-2 w-2 rounded-full ${conn.dot}`} />
            <span>{conn.label}</span>
            <Server className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />
          </button>

          <TableSkinToggle />
          <SoundToggleButton />

          <button
            type="button"
            onClick={handleEnterSandbox}
            className="u3k-plaque inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:brightness-105"
          >
            <FlaskConical className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
            <span>规则沙盒</span>
          </button>
        </div>
      </header>

      {/* Collapsible server URL popover */}
      <AnimatePresence>
        {serverOpen && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="u3k-tray absolute right-6 top-14 z-50 flex w-96 items-center gap-2 rounded-2xl p-3"
          >
            <input
              type="text"
              value={serverDraft}
              onChange={(e) => setServerDraft(e.target.value)}
              placeholder="留空默认当前局域网同源地址"
              className="u3k-plaque flex-1 rounded-xl px-3 py-1.5 text-xs outline-none focus:ring-2 focus:ring-amber-500/40"
            />
            <button
              type="button"
              onClick={handleSaveServer}
              className="u3k-btn-accent cursor-pointer rounded-xl px-3.5 py-1.5 text-xs font-bold"
            >
              重连
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Error Toast */}
      <AnimatePresence>
        {lastError && (
          <motion.div
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            className="absolute left-1/2 top-16 z-50 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-rose-300/60 bg-rose-800 px-4 py-2 text-xs font-semibold text-rose-50 shadow-xl"
          >
            <span>{lastError}</span>
            <button type="button" onClick={clearError} className="cursor-pointer opacity-75 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* =================================================================== */}
      {/* Main Physical Tabletop Surface (Home / Waiting Room / General Draft)*/}
      {/* =================================================================== */}
      <main className="relative min-h-0 flex-1 px-8 pb-6 pt-1">
        <div className="u3k-table-rail h-full w-full rounded-[38px] p-4">
          <div className="u3k-table-surface relative h-full w-full overflow-hidden rounded-[26px]">
            <div aria-hidden="true" className="u3k-table-grain pointer-events-none absolute inset-0" />
            <div aria-hidden="true" className="u3k-stitch-frame pointer-events-none absolute inset-4 rounded-[18px]" />

            {/* ------------------------------------------------------------- */}
            {/* VIEW A: 「开盒铺桌」首页 (!room)                               */}
            {/* ------------------------------------------------------------- */}
            {!room && (
              <div className="relative z-10 grid h-full grid-cols-12 gap-8 px-10 py-8">
                {/* Left 5 cols: Carved Tabletop Game Ledger */}
                <div className="col-span-5 flex min-h-0 flex-col justify-center gap-4">
                  <div className="u3k-tray space-y-4 rounded-3xl p-6">
                    {/* Nickname + Mode selector */}
                    <div className="space-y-3">
                      <label className="block">
                        <span className="text-[11px] font-semibold tracking-wider opacity-70">
                          牌桌昵称
                        </span>
                        <input
                          type="text"
                          value={nickname}
                          maxLength={16}
                          onChange={(e) => setNickname(e.target.value)}
                          placeholder="输入你的称呼"
                          className="u3k-plaque mt-1 w-full rounded-xl px-3.5 py-2 text-sm font-medium outline-none focus:ring-2 focus:ring-amber-500/40"
                        />
                      </label>

                      <div>
                        <span className="text-[11px] font-semibold tracking-wider opacity-70">
                          游玩模式
                        </span>
                        <div className="mt-1.5 grid grid-cols-2 gap-2">
                          {CREATE_MODES.map((m) => {
                            const active = createMode === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                  playSoundFx('select');
                                  setCreateMode(m.id);
                                  if (m.id === 'identity_team' && createMaxPlayers < 4) {
                                    setCreateMaxPlayers(4);
                                  }
                                }}
                                className={`cursor-pointer rounded-xl px-3 py-2 text-left transition ${
                                  active ? 'u3k-btn-wood ring-2 ring-amber-400/70' : 'u3k-plaque opacity-80 hover:opacity-100'
                                }`}
                              >
                                <div className="u3k-serif text-xs font-bold">{m.label}</div>
                                <div className="mt-0.5 text-[10px] opacity-75">{m.hint}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {/* 1-Click Quick Solo Launch */}
                    <button
                      type="button"
                      onClick={handleQuickSolo}
                      className="u3k-btn-accent flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl py-3 text-sm font-black tracking-wider transition hover:-translate-y-0.5 hover:brightness-110 active:translate-y-0"
                    >
                      <Zap className="h-4 w-4" aria-hidden="true" />
                      <span className="u3k-serif">快速铺桌开局（1 人 + 3 AI）</span>
                    </button>

                    {/* Custom Room Creation */}
                    <div className="flex items-center gap-2 border-t border-current/15 pt-3.5">
                      <div className="flex items-center gap-1">
                        {PLAYER_COUNTS.filter((n) => (createMode === 'identity_team' ? n >= 4 : true)).map(
                          (count) => (
                            <button
                              key={count}
                              type="button"
                              onClick={() => {
                                playSoundFx('select');
                                setCreateMaxPlayers(count);
                              }}
                              className={`h-8 w-8 cursor-pointer rounded-lg text-xs font-bold tabular-nums transition ${
                                createMaxPlayers === count
                                  ? 'u3k-btn-wood'
                                  : 'u3k-plaque opacity-70 hover:opacity-100'
                              }`}
                            >
                              {count}
                            </button>
                          ),
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={handleCreateRoom}
                        className="u3k-btn-wood ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition hover:brightness-110"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        创建联机房
                      </button>
                    </div>

                    {/* Join Room by Code */}
                    <div className="flex items-center gap-2 border-t border-current/15 pt-3.5">
                      <input
                        type="text"
                        value={joinCode}
                        onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleJoinRoom(joinCode);
                        }}
                        placeholder="输入 6 位房间号加入局域网对局"
                        className="u3k-plaque flex-1 rounded-xl px-3 py-2 font-mono text-xs uppercase tracking-widest outline-none focus:ring-2 focus:ring-amber-500/40"
                      />
                      <button
                        type="button"
                        disabled={!joinCode.trim()}
                        onClick={() => handleJoinRoom(joinCode)}
                        className="u3k-plaque inline-flex cursor-pointer items-center gap-1 rounded-xl px-4 py-2 text-xs font-bold transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                        入座
                      </button>
                    </div>
                  </div>

                  {/* Active LAN rooms strip */}
                  <div className="u3k-plaque flex min-h-0 flex-col rounded-2xl p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="u3k-serif flex items-center gap-1.5 text-xs font-bold">
                        <Users className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />
                        大厅公开牌桌（{rooms.length}）
                      </span>
                      <button
                        type="button"
                        onClick={() => void refreshRooms()}
                        className="inline-flex cursor-pointer items-center gap-1 text-[11px] opacity-70 hover:opacity-100"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${roomsLoading ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        刷新
                      </button>
                    </div>

                    <div className="mt-2 max-h-28 space-y-1.5 overflow-y-auto pr-1">
                      {rooms.length === 0 ? (
                        <p className="py-2 text-center text-[11px] opacity-55">
                          当前没有等待中的公开房间，点击上方立即铺桌开局
                        </p>
                      ) : (
                        rooms.map((entry) => (
                          <div
                            key={entry.roomId}
                            className="flex items-center justify-between rounded-xl border border-current/15 px-3 py-1.5 text-xs"
                          >
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold tracking-wider">{entry.code}</span>
                              <span className="opacity-70">{MODE_LABELS[entry.mode] ?? entry.mode}</span>
                              <span className="tabular-nums opacity-70">
                                {entry.playerCount}/{entry.maxPlayers}人
                              </span>
                              {entry.hostName && (
                                <span className="opacity-55">房主：{entry.hostName}</span>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={entry.status !== 'lobby'}
                              onClick={() => handleJoinRoom(entry.code)}
                              className="u3k-btn-wood cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-bold disabled:opacity-40"
                            >
                              {entry.status === 'lobby' ? '入座' : '对局中'}
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>

                {/* Right 7 cols: Tactile Physical Tabletop Spread of Real 《U三国》 Cards */}
                <div className="col-span-7 flex flex-col items-center justify-center">
                  <div className="relative flex flex-col items-center">
                    <p className="u3k-serif mb-6 text-xs tracking-[0.42em] opacity-65">
                      悬停可赏实卡 · 点击武将牌可览超清卡面与技能
                    </p>

                    {/* Upper arc: 4 Iconic Physical General Cards laid out on the table */}
                    <div className="relative flex items-end justify-center gap-4">
                      {SHOWCASE_GENERALS.map((slug, idx) => {
                        const info = GENERAL_MAP[slug];
                        if (!info) return null;
                        const rot = (idx - 1.5) * 6;
                        const dy = Math.abs(idx - 1.5) * 10;
                        return (
                          <motion.button
                            key={slug}
                            type="button"
                            whileHover={{ y: -22, scale: 1.12, rotate: 0, zIndex: 30 }}
                            transition={{ type: 'spring', stiffness: 300, damping: 22 }}
                            onMouseEnter={() => playSoundFx('select')}
                            onClick={() => {
                              playSoundFx('flip');
                              setPreviewGeneral(info);
                            }}
                            style={{ rotate: rot, y: dy }}
                            className="relative cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400"
                            title={`点击查看 ${info.nameCn} 超清实体武将牌`}
                          >
                            <img
                              src={getGeneralCardUrl(slug, '1x')}
                              alt={info.nameCn}
                              draggable={false}
                              className="u3k-phys-card h-[218px] w-[156px] object-contain"
                            />
                          </motion.button>
                        );
                      })}
                    </div>

                    {/* Lower cluster: Real 3D-Thickness Card Deck + Scattered Hand Cards */}
                    <div className="mt-8 flex items-center justify-center gap-10">
                      {/* 3D Stacked Deck */}
                      <div className="relative h-[128px] w-[92px]">
                        {Array.from({ length: 8 }).map((_, i) => (
                          <div
                            key={i}
                            aria-hidden="true"
                            className="absolute inset-0 rounded-[8px]"
                            style={{
                              transform: `translateY(${-i * 1.8}px)`,
                              background: i % 2 === 0 ? 'var(--u3k-deck-edge-a)' : 'var(--u3k-deck-edge-b)',
                              border: '1px solid rgba(90,66,36,0.35)',
                            }}
                          />
                        ))}
                        <img
                          src={cardBackUrl}
                          alt="U三国牌堆"
                          draggable={false}
                          className="u3k-phys-card absolute inset-0 h-full w-full object-contain"
                          style={{ transform: 'translateY(-15px)' }}
                        />
                      </div>

                      {/* Fanned Iconic Action & Basic Cards */}
                      <div className="relative flex items-center">
                        {SHOWCASE_HAND_CARDS.map((card, i) => {
                          const rot = (i - 2) * 8;
                          return (
                            <motion.img
                              key={card.defId}
                              src={resolveAsset(assetBaseUrl, card.assetPaths.webp1x)}
                              alt={card.nameCn}
                              draggable={false}
                              whileHover={{ y: -18, scale: 1.18, rotate: 0, zIndex: 30 }}
                              transition={{ type: 'spring', stiffness: 320, damping: 22 }}
                              style={{ rotate: rot, marginLeft: i === 0 ? 0 : -26 }}
                              className="u3k-phys-card relative h-[132px] w-[94px] cursor-pointer object-contain"
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ------------------------------------------------------------- */}
            {/* VIEW B: 圆桌入座等候房 (room.status === 'lobby')               */}
            {/* ------------------------------------------------------------- */}
            {room && room.status === 'lobby' && (
              <div className="relative z-10 h-full w-full">
                {/* Round-table seat mats arranged in a physical circle */}
                {waitingSeatPositions(room.config.maxPlayers).map((pos, idx) => {
                  const seat = room.seats[idx];
                  return (
                    <div
                      key={idx}
                      className="absolute -translate-x-1/2 -translate-y-1/2"
                      style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                    >
                      {seat ? (
                        <div
                          className={`u3k-tray flex w-48 items-center gap-3 rounded-2xl p-2.5 ${
                            seat.playerId === selfPlayerId ? 'ring-2 ring-amber-500' : ''
                          }`}
                        >
                          <img
                            src={cardBackUrl}
                            alt="已入座"
                            draggable={false}
                            className="u3k-phys-card h-16 w-11 shrink-0 object-contain"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1">
                              {seat.isHost && (
                                <Crown className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-label="房主" />
                              )}
                              {seat.isBot && (
                                <Bot className="h-3.5 w-3.5 shrink-0 opacity-65" aria-label="AI" />
                              )}
                              <span className="u3k-serif truncate text-sm font-bold">{seat.name}</span>
                            </div>
                            <div className="mt-1 flex items-center gap-1.5">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  seat.ready
                                    ? 'bg-emerald-700 text-emerald-50'
                                    : 'bg-stone-600 text-stone-100'
                                }`}
                              >
                                {seat.ready ? '已准备' : '未准备'}
                              </span>
                              {seat.playerId === selfPlayerId && (
                                <span className="text-[10px] opacity-65">（你）</span>
                              )}
                            </div>
                          </div>
                          {isHost && seat.isBot && (
                            <button
                              type="button"
                              onClick={() => {
                                playSoundFx('chip');
                                removeBot(seat.playerId);
                              }}
                              title="移出该 AI"
                              className="u3k-plaque cursor-pointer rounded-lg p-1.5 opacity-70 transition hover:text-rose-600 hover:opacity-100"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="u3k-stitch-frame flex h-20 w-44 flex-col items-center justify-center gap-1.5 rounded-2xl px-3 text-center">
                          <span className="text-[11px] opacity-55">空席 #{idx + 1}</span>
                          {isHost && (
                            <button
                              type="button"
                              onClick={() => {
                                playSoundFx('card');
                                addBot();
                              }}
                              className="u3k-plaque inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition hover:brightness-105"
                            >
                              <Plus className="h-3 w-3" aria-hidden="true" />
                              添加 AI
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Center of Waiting Table: Room Code Plaque + Start Controls */}
                <div className="u3k-tray absolute left-1/2 top-1/2 z-20 flex w-[380px] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3.5 rounded-3xl p-6 text-center">
                  <div className="flex items-center gap-2">
                    <span className="text-xs opacity-65">房间号</span>
                    <span className="font-mono text-2xl font-black tracking-[0.22em]">
                      {room.code}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyCode(room.code)}
                      className="u3k-plaque inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium"
                    >
                      {copiedCode ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedCode ? '已复制' : '复制'}
                    </button>
                  </div>

                  {/* Host mode & seat count quick switches */}
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {CREATE_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={!isHost}
                        onClick={() => {
                          playSoundFx('select');
                          updateRoomConfig({
                            mode: m.id,
                            ...(m.id === 'identity_team' && room.config.maxPlayers < 4
                              ? { maxPlayers: 4 }
                              : {}),
                          });
                        }}
                        className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                          room.config.mode === m.id
                            ? 'u3k-btn-wood'
                            : 'u3k-plaque opacity-70 hover:opacity-100'
                        } ${isHost ? 'cursor-pointer' : 'cursor-default'}`}
                      >
                        {m.label}
                      </button>
                    ))}
                    <span className="u3k-plaque rounded-lg px-2.5 py-1 text-xs tabular-nums">
                      {room.seats.length} / {room.config.maxPlayers} 席
                    </span>
                  </div>

                  {/* Action CTAs */}
                  <div className="flex w-full items-center justify-center gap-2.5 pt-1">
                    {selfSeat && (
                      <button
                        type="button"
                        onClick={() => {
                          playSoundFx('chip');
                          setReady(!selfSeat.ready);
                        }}
                        className={`cursor-pointer rounded-xl px-5 py-2.5 text-xs font-bold transition hover:brightness-110 ${
                          selfSeat.ready ? 'u3k-plaque ring-2 ring-emerald-500/70' : 'u3k-btn-wood'
                        }`}
                      >
                        {selfSeat.ready ? '取消准备' : '准备就绪'}
                      </button>
                    )}

                    {isHost && (
                      <button
                        type="button"
                        disabled={room.seats.length < 2 || !room.seats.every((s) => s.ready)}
                        onClick={() => {
                          playSoundFx('flip');
                          startSelectGeneral();
                        }}
                        className="u3k-btn-accent inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-5 py-2.5 text-xs font-black tracking-wider transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        发候选武将牌
                      </button>
                    )}
                  </div>

                  {/* Secondary room tools */}
                  <div className="flex items-center gap-3 border-t border-current/15 pt-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setPolicyDrawerOpen(true)}
                      className="u3k-plaque inline-flex cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 font-medium transition hover:brightness-105"
                    >
                      <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                      边界规则与覆盖包
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        quickStartRef.current.active = false;
                        leaveRoom();
                      }}
                      className="u3k-plaque inline-flex cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 font-medium transition hover:text-rose-600"
                    >
                      <DoorOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      离开房间
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ------------------------------------------------------------- */}
            {/* VIEW C: 桌面翻牌选将舞台 (room.status === 'selecting_general') */}
            {/* ------------------------------------------------------------- */}
            {room && room.status === 'selecting_general' && (
              <div className="relative z-10 h-full w-full">
                <GeneralFlipDraftStage
                  room={room}
                  selfPlayerId={selfPlayerId}
                  assetBaseUrl={assetBaseUrl}
                  onSelectGeneral={selectGeneral}
                  onLeaveRoom={leaveRoom}
                />
              </div>
            )}

            {/* VIEW D: Match already running fallback */}
            {room && room.status === 'playing' && (
              <div className="relative z-10 flex h-full flex-col items-center justify-center gap-4">
                <Sparkles className="h-8 w-8 text-amber-500" aria-hidden="true" />
                <p className="u3k-serif text-lg font-bold tracking-wider">牌局已展开</p>
                <button
                  type="button"
                  onClick={() => setActivePage('table')}
                  className="u3k-btn-accent inline-flex cursor-pointer items-center gap-2 rounded-xl px-6 py-2.5 text-sm font-bold"
                >
                  <Swords className="h-4 w-4" aria-hidden="true" />
                  回到牌桌
                </button>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Collapsible Advanced Policy & RulePack Drawer in Waiting Room */}
      <AnimatePresence>
        {policyDrawerOpen && room && (
          <div
            className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
            onClick={() => setPolicyDrawerOpen(false)}
          >
            <motion.aside
              initial={{ x: 460 }}
              animate={{ x: 0 }}
              exit={{ x: 460 }}
              transition={{ type: 'spring', stiffness: 280, damping: 28 }}
              onClick={(e) => e.stopPropagation()}
              className="u3k-tray flex h-full w-[480px] max-w-[92vw] flex-col gap-4 overflow-y-auto p-5"
            >
              <div className="flex items-center justify-between border-b border-current/15 pb-3">
                <div>
                  <h3 className="u3k-serif text-base font-bold">边界规则与自定义规则包</h3>
                  <p className="text-[11px] opacity-70">
                    {isHost ? '房主修改会实时同步给同桌所有玩家' : '当前为只读查看（仅房主可修改）'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPolicyDrawerOpen(false)}
                  className="u3k-plaque cursor-pointer rounded-lg p-1.5"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <PolicyConfigPanel
                policy={room.config.policy}
                readOnly={!isHost}
                onChange={isHost ? handlePolicyPatch : () => undefined}
                onApplyPreset={isHost ? handleApplyPreset : undefined}
              />

              {isHost && (
                <RulePackExporter
                  onApplyOverlay={(ov) =>
                    updateRoomConfig({
                      customOverlayJson: JSON.stringify(ov),
                      ...(ov.policyOverrides
                        ? {
                            policy: {
                              ...room.config.policy,
                              ...ov.policyOverrides,
                              presetName: ov.policyOverrides.presetName ?? 'custom',
                            },
                          }
                        : {}),
                    })
                  }
                />
              )}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* Showcase 2x General Card Preview Modal */}
      <AnimatePresence>
        {previewGeneral && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-6 backdrop-blur-[2px]"
            onClick={() => setPreviewGeneral(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              onClick={(e) => e.stopPropagation()}
              className="u3k-tray relative flex max-w-2xl items-center gap-6 rounded-3xl p-6"
            >
              <button
                type="button"
                onClick={() => setPreviewGeneral(null)}
                className="u3k-plaque absolute right-4 top-4 cursor-pointer rounded-full p-1.5"
              >
                <X className="h-4 w-4" />
              </button>
              <img
                src={getGeneralCardUrl(previewGeneral.slug, '2x')}
                alt={previewGeneral.nameCn}
                draggable={false}
                className="u3k-phys-card-lift max-h-[64vh] w-[250px] shrink-0 object-contain"
              />
              <div className="space-y-3 pr-4">
                <div>
                  <p className="text-xs opacity-65">
                    {previewGeneral.serial} · {previewGeneral.factionCn}势力
                  </p>
                  <h3 className="u3k-serif text-2xl font-black">
                    {previewGeneral.nameCn}
                    <span className="ml-2 text-sm font-normal opacity-70">
                      {previewGeneral.titleCn}
                    </span>
                  </h3>
                </div>
                <div className="space-y-2 border-t border-current/15 pt-3">
                  {previewGeneral.skills.map((skill) => (
                    <div key={skill.id} className="u3k-plaque rounded-xl p-3">
                      <span className="u3k-serif text-xs font-bold">【{skill.name}】</span>
                      <span className="ml-1.5 text-[10px] opacity-70">
                        {SKILL_TYPE_LABELS[skill.type]}
                      </span>
                      <p className="mt-1 text-xs leading-relaxed opacity-85">{skill.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default LobbyPage;
