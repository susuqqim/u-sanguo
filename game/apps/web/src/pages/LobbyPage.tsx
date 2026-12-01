import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crown,
  DoorOpen,
  FlaskConical,
  LogIn,
  Play,
  Plus,
  RefreshCw,
  ScrollText,
  Server,
  Sparkles,
  Swords,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import type {
  Faction,
  GameModeId,
  GeneralInfo,
  GeneralSlug,
  PlayerId,
  RulePolicy,
  RoomConfig,
  RoomSeat,
  RoomSnapshot,
  SkillMeta,
} from '@u3k/protocol';
import { GENERAL_MAP, POLICY_PRESETS } from '@u3k/rules-pack';
import PolicyConfigPanel, { type PolicyPresetId } from '../components/PolicyConfigPanel';
import { RulePackExporter } from '../components/RulePackExporter';
import { getGeneralCardUrl, getGeneralPortraitUrl } from '../lib/assetUrl';
import { useGameStore, type ConnectionStatus } from '../stores/gameStore';

const NICKNAME_KEY = 'u3k:lobby:nickname';
const SERVER_URL_KEY = 'u3k:lobby:serverUrl';
const ROOM_POLL_INTERVAL_MS = 12_000;
const CLIPBOARD_RESET_MS = 1_800;
const PLAYER_COUNTS = [2, 3, 4, 5, 6, 7, 8] as const;

// ---------------------------------------------------------------------------
// Static metadata
// ---------------------------------------------------------------------------

const CREATE_MODES: Array<{ id: GameModeId; label: string; hint: string }> = [
  { id: 'uno', label: 'UNO 模式', hint: '出完手牌即胜' },
  { id: 'identity_team', label: '身份组队', hint: '主忠内反阵营对抗' },
];

const MODE_LABELS: Record<string, string> = {
  uno: 'UNO 模式',
  identity_team: '身份组队',
};

const CONNECTION_META: Record<
  ConnectionStatus,
  { label: string; dot: string; text: string; shell: string }
> = {
  idle: {
    label: '未连接',
    dot: 'bg-stone-500',
    text: 'text-stone-400',
    shell: 'border-stone-700/70 bg-stone-900/60',
  },
  connecting: {
    label: '连接中',
    dot: 'bg-amber-400 animate-pulse',
    text: 'text-amber-300',
    shell: 'border-amber-700/50 bg-amber-500/10',
  },
  connected: {
    label: '已连接',
    dot: 'bg-emerald-400 shadow-[0_0_10px_2px_rgba(52,211,153,0.55)]',
    text: 'text-emerald-300',
    shell: 'border-emerald-700/40 bg-emerald-500/10',
  },
  reconnecting: {
    label: '重连中',
    dot: 'bg-amber-400 animate-pulse',
    text: 'text-amber-300',
    shell: 'border-amber-700/50 bg-amber-500/10',
  },
  disconnected: {
    label: '已断开',
    dot: 'bg-rose-500',
    text: 'text-rose-300',
    shell: 'border-rose-800/50 bg-rose-950/30',
  },
};

const ROOM_STATUS_META: Record<
  RoomSnapshot['status'],
  { label: string; dot: string; className: string }
> = {
  lobby: {
    label: '等待中',
    dot: 'bg-amber-400',
    className: 'border-amber-600/40 bg-amber-500/10 text-amber-300',
  },
  selecting_general: {
    label: '选将中',
    dot: 'bg-sky-400',
    className: 'border-sky-600/40 bg-sky-500/10 text-sky-300',
  },
  playing: {
    label: '对局中',
    dot: 'bg-emerald-400',
    className: 'border-emerald-600/40 bg-emerald-500/10 text-emerald-300',
  },
  finished: {
    label: '已结束',
    dot: 'bg-stone-500',
    className: 'border-stone-700 bg-stone-900/70 text-stone-400',
  },
};

const FACTION_META: Record<Faction, { badge: string; border: string }> = {
  wei: { badge: 'bg-sky-600/90 text-sky-50', border: 'border-sky-500/50' },
  shu: { badge: 'bg-rose-600/90 text-rose-50', border: 'border-rose-500/50' },
  wu: { badge: 'bg-emerald-600/90 text-emerald-50', border: 'border-emerald-500/50' },
  qun: { badge: 'bg-amber-500/90 text-slate-950', border: 'border-amber-500/50' },
};

const SKILL_TYPE_META: Record<SkillMeta['type'], { label: string; className: string }> = {
  normal: { label: '普通技', className: 'border-sky-500/40 bg-sky-500/10 text-sky-300' },
  limited: { label: '限定技', className: 'border-rose-500/40 bg-rose-500/10 text-rose-300' },
  locked: { label: '锁定技', className: 'border-amber-500/40 bg-amber-500/10 text-amber-300' },
};

const PRIMARY_BUTTON =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 via-amber-400 to-amber-600 px-5 py-2.5 text-sm font-bold text-stone-950 shadow-lg shadow-amber-950/50 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:brightness-100';
const GHOST_BUTTON =
  'inline-flex items-center justify-center gap-2 rounded-xl border border-stone-700/80 bg-stone-900/60 px-4 py-2 text-sm text-stone-300 transition hover:border-amber-700/60 hover:text-amber-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-stone-700/80 disabled:hover:text-stone-300';
const INPUT_BASE =
  'w-full rounded-xl border border-stone-700/80 bg-stone-950/70 px-3.5 py-2.5 text-sm text-amber-50 outline-none transition placeholder:text-stone-600 focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/15';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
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
    // Storage may be unavailable (private mode); configuration still works in-memory.
  }
}

function modeLabel(mode: GameModeId): string {
  return MODE_LABELS[mode] ?? mode;
}

function roomsEndpoint(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (trimmed === '') return '/api/rooms';
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    const protocol = parsed.protocol === 'wss:' ? 'https:' : parsed.protocol === 'ws:' ? 'http:' : parsed.protocol;
    return `${protocol}//${parsed.host}/api/rooms`;
  } catch {
    return '/api/rooms';
  }
}

interface RoomListEntry {
  roomId: string;
  code: string;
  status: RoomSnapshot['status'];
  mode: GameModeId;
  maxPlayers: number;
  playerCount: number;
  hostName?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRoomStatus(value: string): value is RoomSnapshot['status'] {
  return (
    value === 'lobby' ||
    value === 'selecting_general' ||
    value === 'playing' ||
    value === 'finished'
  );
}

/** Accepts either a bare array or `{ rooms: [...] }` / `{ data: [...] }` payloads. */
function normalizeRoomList(payload: unknown): RoomListEntry[] {
  let rawList: unknown[] = [];
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (isRecord(payload)) {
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
    const mode =
      typeof config.mode === 'string'
        ? config.mode
        : typeof raw.mode === 'string'
          ? raw.mode
          : 'uno';
    const statusRaw = typeof raw.status === 'string' ? raw.status : 'lobby';
    const status = isRoomStatus(statusRaw) ? statusRaw : 'lobby';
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

async function copyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.setAttribute('readonly', 'true');
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!copied) throw new Error('复制失败');
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  const meta = CONNECTION_META[status];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-medium',
        meta.shell,
        meta.text,
      )}
      role="status"
      aria-label={`服务器连接状态：${meta.label}`}
    >
      <span className={cx('h-2 w-2 rounded-full', meta.dot)} />
      {meta.label}
    </span>
  );
}

function FactionBadge({ general }: { general: GeneralInfo }) {
  return (
    <span
      className={cx(
        'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wider',
        FACTION_META[general.faction].badge,
      )}
    >
      {general.factionCn}
    </span>
  );
}

interface SeatCardProps {
  seat: RoomSeat | null;
  seatIndex: number;
  isSelf: boolean;
  canManageBots: boolean;
  onAddBot: () => void;
  onRemoveBot: (playerId: PlayerId) => void;
}

function SeatCard({ seat, seatIndex, isSelf, canManageBots, onAddBot, onRemoveBot }: SeatCardProps) {
  if (!seat) {
    return (
      <button
        type="button"
        onClick={onAddBot}
        disabled={!canManageBots}
        className={cx(
          'flex min-h-[168px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed p-4 text-center transition',
          canManageBots
            ? 'cursor-pointer border-amber-900/50 bg-stone-950/20 hover:border-amber-600/60 hover:bg-amber-500/5'
            : 'cursor-default border-stone-800/70 bg-stone-950/20',
        )}
      >
        <span
          className={cx(
            'flex h-10 w-10 items-center justify-center rounded-full border',
            canManageBots
              ? 'border-amber-800/60 bg-amber-500/10 text-amber-400'
              : 'border-stone-800 bg-stone-900/60 text-stone-600',
          )}
        >
          <Plus className="h-5 w-5" />
        </span>
        <span className="text-xs text-stone-500">空位</span>
        <span className="text-[10px] text-stone-600">
          {canManageBots ? '点击补入 AI' : '等待玩家加入'}
        </span>
      </button>
    );
  }

  const general = seat.selectedGeneral ? GENERAL_MAP[seat.selectedGeneral] : undefined;
  const readyMeta = seat.ready
    ? { label: '已准备', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' }
    : { label: '未准备', cls: 'border-amber-600/40 bg-amber-500/10 text-amber-300' };

  return (
    <article
      className={cx(
        'relative flex min-h-[168px] flex-col rounded-2xl border p-4 transition-colors',
        isSelf
          ? 'border-amber-500/60 bg-amber-500/[0.06] shadow-[0_0_35px_-18px_rgba(245,190,80,0.8)]'
          : 'border-stone-800/80 bg-stone-950/50',
      )}
    >
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] tracking-[0.3em] text-amber-800">
          座 {String(seatIndex + 1).padStart(2, '0')}
        </span>
        <div className="flex items-center gap-1">
          {seat.isHost && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[9px] font-bold text-amber-300">
              <Crown className="h-2.5 w-2.5" />房主
            </span>
          )}
          {seat.isBot && (
            <span className="inline-flex items-center gap-1 rounded-full border border-stone-700 bg-stone-800/80 px-2 py-0.5 text-[9px] text-stone-300">
              <Bot className="h-2.5 w-2.5" />AI
            </span>
          )}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <div
          className={cx(
            'flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-stone-900',
            general ? FACTION_META[general.faction].border : 'border-stone-700/80',
          )}
        >
          {general ? (
            <img
              src={getGeneralPortraitUrl(general.slug)}
              alt={general.nameCn}
              className="h-full w-full object-cover"
              draggable={false}
            />
          ) : (
            <User className="h-6 w-6 text-stone-600" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-amber-50">{seat.name}</span>
            {isSelf && (
              <span className="rounded bg-amber-400 px-1 py-px text-[9px] font-bold text-stone-950">
                你
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-[11px] text-stone-500">
            {general ? `${general.nameCn} · ${general.titleCn}` : '尚未选定武将'}
          </p>
        </div>
      </div>

      <div className="mt-auto flex items-center justify-between pt-3">
        <span
          className={cx(
            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]',
            readyMeta.cls,
          )}
        >
          {seat.ready && <Check className="h-3 w-3" />}
          {readyMeta.label}
        </span>
        {canManageBots && seat.isBot && (
          <button
            type="button"
            onClick={() => onRemoveBot(seat.playerId)}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-700 px-2 py-1 text-[10px] text-stone-400 transition hover:border-rose-700/60 hover:text-rose-300"
            aria-label={`移除 AI ${seat.name}`}
          >
            <Trash2 className="h-3 w-3" />
            移除
          </button>
        )}
      </div>
    </article>
  );
}

interface CandidateCardProps {
  general: GeneralInfo;
  selected: boolean;
  locked: boolean;
  onSelect: (slug: GeneralSlug) => void;
}

function CandidateCard({ general, selected, locked, onSelect }: CandidateCardProps) {
  return (
    <button
      type="button"
      disabled={locked}
      onClick={() => onSelect(general.slug)}
      aria-pressed={selected}
      className={cx(
        'group flex flex-col overflow-hidden rounded-2xl border text-left transition-all duration-300',
        selected
          ? 'border-amber-300/80 bg-amber-500/[0.08] shadow-[0_0_55px_-18px_rgba(245,190,80,0.85)]'
          : locked
            ? 'cursor-not-allowed border-stone-800 bg-stone-950/40 opacity-50'
            : 'cursor-pointer border-stone-700/80 bg-stone-950/40 hover:-translate-y-1 hover:border-amber-500/60 hover:shadow-[0_24px_60px_-30px_rgba(245,190,80,0.7)]',
      )}
    >
      <div className="relative overflow-hidden bg-stone-900">
        <img
          src={getGeneralCardUrl(general.slug, '2x')}
          alt={`${general.nameCn} 武将牌`}
          className="aspect-[5/7] w-full object-cover transition-transform duration-500 group-hover:scale-[1.02]"
          draggable={false}
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-stone-950/70 via-transparent to-stone-950/20" />
        <div className="absolute left-3 top-3 flex items-center gap-2">
          <FactionBadge general={general} />
          <span className="rounded bg-stone-950/70 px-1.5 py-0.5 font-mono text-[10px] tracking-wider text-amber-200/90">
            {general.serial}
          </span>
        </div>
        {selected && (
          <span className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full border border-amber-200/70 bg-amber-300 text-stone-950 shadow-lg">
            <Check className="h-4 w-4" />
          </span>
        )}
        <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-3">
          <div>
            <h3 className="font-serif text-xl font-bold tracking-wider text-amber-50 drop-shadow">
              {general.nameCn}
            </h3>
            <p className="text-[11px] text-amber-200/80">{general.titleCn}</p>
          </div>
          <span className="rounded-full border border-stone-600/60 bg-stone-950/70 px-2.5 py-1 text-[10px] text-stone-300">
            {selected ? '已选定' : locked ? '不可更改' : '点击选定'}
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-2.5 p-4">
        {general.skills.map((skill) => {
          const meta = SKILL_TYPE_META[skill.type];
          return (
            <div key={skill.id} className="rounded-xl border border-stone-800/80 bg-stone-950/60 p-3">
              <div className="flex items-center gap-2">
                <span className={cx('rounded border px-1.5 py-0.5 text-[9px] font-semibold', meta.className)}>
                  {meta.label}
                </span>
                <span className="text-sm font-semibold text-amber-100">{skill.name}</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-stone-400">{skill.desc}</p>
            </div>
          );
        })}
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function LobbyPage() {
  const connectionStatus = useGameStore((state) => state.connectionStatus);
  const serverUrl = useGameStore((state) => state.serverUrl);
  const room = useGameStore((state) => state.room);
  const maskedState = useGameStore((state) => state.maskedState);
  const selfPlayerId = useGameStore((state) => state.selfPlayerId);
  const lastError = useGameStore((state) => state.lastError);

  const connect = useGameStore((state) => state.connect);
  const setServerUrl = useGameStore((state) => state.setServerUrl);
  const clearError = useGameStore((state) => state.clearError);
  const createRoom = useGameStore((state) => state.createRoom);
  const joinRoom = useGameStore((state) => state.joinRoom);
  const leaveRoom = useGameStore((state) => state.leaveRoom);
  const updateRoomConfig = useGameStore((state) => state.updateRoomConfig);
  const addBot = useGameStore((state) => state.addBot);
  const removeBot = useGameStore((state) => state.removeBot);
  const setReady = useGameStore((state) => state.setReady);
  const startSelectGeneral = useGameStore((state) => state.startSelectGeneral);
  const selectGeneral = useGameStore((state) => state.selectGeneral);
  const setActivePage = useGameStore((state) => state.setActivePage);

  const [nickname, setNickname] = useState(() => readStored(NICKNAME_KEY) ?? '');
  const [serverDraft, setServerDraft] = useState(
    () => readStored(SERVER_URL_KEY) ?? useGameStore.getState().serverUrl,
  );
  const [createMode, setCreateMode] = useState<GameModeId>('uno');
  const [createMaxPlayers, setCreateMaxPlayers] = useState(4);
  const [joinCode, setJoinCode] = useState('');
  const [rooms, setRooms] = useState<RoomListEntry[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const autoSwitchedRef = useRef(false);

  // Auto-connect on first mount (uses the persisted LAN/public address if present).
  useEffect(() => {
    const store = useGameStore.getState();
    if (store.connectionStatus !== 'idle') return;
    const stored = readStored(SERVER_URL_KEY);
    if (stored !== null) {
      setServerDraft(stored);
      store.connect(stored);
    } else {
      store.connect();
    }
  }, []);

  const loadRooms = useCallback(async () => {
    setRoomsLoading(true);
    try {
      const response = await fetch(roomsEndpoint(serverUrl), {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload: unknown = await response.json();
      setRooms(normalizeRoomList(payload));
      setRoomsError(null);
    } catch {
      setRooms([]);
      setRoomsError('无法获取公开房间列表，请确认房间服务器已启动');
    } finally {
      setRoomsLoading(false);
    }
  }, [serverUrl]);

  // Poll the public room list while sitting outside a room.
  useEffect(() => {
    if (room) return;
    void loadRooms();
    const timer = window.setInterval(() => {
      void loadRooms();
    }, ROOM_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [room, loadRooms]);

  // Once the match starts and the first masked snapshot lands, move to the table.
  useEffect(() => {
    if (room?.status === 'playing' && maskedState && !autoSwitchedRef.current) {
      autoSwitchedRef.current = true;
      setActivePage('table');
    }
  }, [room?.status, maskedState, setActivePage]);

  useEffect(() => {
    if (!room) autoSwitchedRef.current = false;
  }, [room]);

  const selfSeat = useMemo(
    () => room?.seats.find((seat) => seat.playerId === selfPlayerId) ?? null,
    [room, selfPlayerId],
  );
  const isHost = selfSeat?.isHost === true;

  const openSandbox = (fresh: boolean) => {
    const store = useGameStore.getState();
    if (fresh || !store.sandboxState) store.initSandboxMatch();
    store.setActivePage('sandbox');
    if (typeof window !== 'undefined' && window.location.pathname !== '/sandbox') {
      window.history.pushState({}, '', '/sandbox');
    }
  };

  const applyServerUrl = () => {
    const next = serverDraft.trim();
    writeStored(SERVER_URL_KEY, next);
    setServerUrl(next);
    connect(next);
  };

  const handleNicknameChange = (value: string) => {
    setNickname(value);
    writeStored(NICKNAME_KEY, value);
  };

  const handleCreateRoom = () => {
    const name = nickname.trim();
    if (!name) return;
    writeStored(NICKNAME_KEY, name);
    createRoom(name, { mode: createMode, maxPlayers: createMaxPlayers });
  };

  const handleJoinRoom = (code: string) => {
    const name = nickname.trim();
    if (!name) return;
    writeStored(NICKNAME_KEY, name);
    joinRoom(code, name);
  };

  const handleCopyCode = () => {
    if (!room) return;
    void copyText(room.code)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), CLIPBOARD_RESET_MS);
      })
      .catch(() => setCopied(false));
  };

  const handlePolicyPatch = (patch: Partial<RulePolicy>) => {
    const latest = useGameStore.getState().room?.config.policy;
    if (!latest) return;
    const next: RulePolicy = {
      ...latest,
      ...patch,
      presetName: patch.presetName ?? 'custom',
    };
    updateRoomConfig({ policy: next });
  };

  const handleApplyPreset = (preset: PolicyPresetId) => {
    updateRoomConfig({ policy: { ...POLICY_PRESETS[preset] } });
  };

  const canCreate = nickname.trim().length > 0;
  const canJoin = nickname.trim().length > 0;
  const codeValid = /^[A-Z0-9]{6}$/.test(joinCode);

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#070604] text-stone-100 selection:bg-amber-500/30">
      {/* Ambient ink-and-gold wash */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-48 left-1/2 h-[520px] w-[900px] -translate-x-1/2 rounded-full bg-amber-500/[0.07] blur-[130px]" />
        <div className="absolute -bottom-56 -left-32 h-[420px] w-[520px] rounded-full bg-rose-800/[0.06] blur-[120px]" />
        <div className="absolute -right-40 top-1/3 h-[360px] w-[460px] rounded-full bg-emerald-900/[0.07] blur-[110px]" />
      </div>

      <header className="sticky top-0 z-40 border-b border-amber-900/40 bg-[#0a0806]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3 lg:px-8">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-500/40 bg-gradient-to-br from-amber-500/25 via-amber-700/10 to-transparent font-black tracking-tight text-amber-200 shadow-inner">
              U3
            </span>
            <div>
              <h1 className="bg-gradient-to-r from-amber-100 via-amber-300 to-amber-600 bg-clip-text font-serif text-xl font-bold tracking-[0.28em] text-transparent">
                U三国
              </h1>
              <p className="mt-0.5 text-[9px] uppercase tracking-[0.34em] text-stone-500">
                群雄逐鹿 · 天命宪章
              </p>
            </div>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2 rounded-xl border border-stone-800/90 bg-stone-950/70 px-2.5 py-1.5 transition focus-within:border-amber-600/60">
              <Server className="h-3.5 w-3.5 shrink-0 text-stone-500" aria-hidden="true" />
              <input
                value={serverDraft}
                onChange={(event) => setServerDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') applyServerUrl();
                }}
                placeholder={typeof window !== 'undefined' ? window.location.host : 'localhost:3001'}
                aria-label="房间服务器地址"
                spellCheck={false}
                className="w-36 bg-transparent text-xs text-amber-100 outline-none placeholder:text-stone-600 sm:w-56"
              />
              <button
                type="button"
                onClick={applyServerUrl}
                className="rounded-lg border border-amber-800/60 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20"
              >
                连接
              </button>
            </div>

            <ConnectionBadge status={connectionStatus} />

            <button
              type="button"
              onClick={() => openSandbox(false)}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-500/50 bg-gradient-to-r from-amber-500/20 to-amber-700/10 px-4 py-2 text-sm font-semibold text-amber-200 shadow-[0_0_30px_-14px_rgba(245,190,80,0.9)] transition hover:border-amber-300/70 hover:text-amber-100"
            >
              <FlaskConical className="h-4 w-4" />
              进入规则沙盒
            </button>
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-7xl px-4 pb-20 pt-8 lg:px-8">
        {lastError && (
          <div className="mb-6 flex items-start justify-between gap-4 rounded-xl border border-rose-800/50 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
            <span className="leading-relaxed">{lastError}</span>
            <button
              type="button"
              onClick={clearError}
              aria-label="关闭错误提示"
              className="rounded-md p-1 text-rose-300/80 transition hover:bg-rose-900/40 hover:text-rose-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {room ? (
          <div className="space-y-6">
            {/* ---------------------------------------------------------- room header */}
            <section className="relative overflow-hidden rounded-2xl border border-amber-800/40 bg-gradient-to-br from-[#1a140c] via-[#100d08] to-[#0a0806] p-6 shadow-[0_30px_90px_-55px_rgba(245,190,80,0.75)]">
              <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-amber-500/10 blur-3xl" />
              <div className="relative flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.45em] text-amber-700">房间码</p>
                    <div className="mt-1.5 flex items-center gap-3">
                      <span className="font-mono text-3xl font-bold tracking-[0.35em] text-amber-200 [text-shadow:0_0_22px_rgba(245,190,80,0.35)]">
                        {room.code}
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyCode}
                        className={cx(
                          'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] transition',
                          copied
                            ? 'border-emerald-600/50 bg-emerald-500/10 text-emerald-300'
                            : 'border-stone-700 bg-stone-900/70 text-stone-300 hover:border-amber-600/60 hover:text-amber-200',
                        )}
                      >
                        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copied ? '已复制' : '复制'}
                      </button>
                    </div>
                  </div>

                  <span className="hidden h-12 w-px bg-amber-900/50 sm:block" />

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-700 bg-stone-900/60 px-3 py-1 text-[11px] text-stone-300">
                      <Swords className="h-3 w-3 text-amber-500" />
                      {modeLabel(room.config.mode)}
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-700 bg-stone-900/60 px-3 py-1 text-[11px] text-stone-300">
                      <Users className="h-3 w-3 text-amber-500" />
                      {room.seats.length}/{room.config.maxPlayers} 人
                    </span>
                    <span
                      className={cx(
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px]',
                        ROOM_STATUS_META[room.status].className,
                      )}
                    >
                      <span
                        className={cx('h-1.5 w-1.5 rounded-full', ROOM_STATUS_META[room.status].dot)}
                      />
                      {ROOM_STATUS_META[room.status].label}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isHost && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[10px] font-bold text-amber-300">
                      <Crown className="h-3 w-3" />
                      你主持本局
                    </span>
                  )}
                  <button type="button" onClick={leaveRoom} className={GHOST_BUTTON}>
                    <DoorOpen className="h-4 w-4" />
                    离开房间
                  </button>
                </div>
              </div>
            </section>

            {/* ------------------------------------------------------- lobby / seats */}
            {room.status === 'lobby' && (
              <>
                <section>
                  <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                    <div>
                      <h2 className="font-serif text-lg font-semibold tracking-[0.2em] text-amber-100">
                        座次
                      </h2>
                      <p className="mt-0.5 text-[11px] text-stone-500">
                        最多 {room.config.maxPlayers} 席 · 房主可补入 AI 凑齐对局
                      </p>
                    </div>
                    {isHost && room.seats.length < room.config.maxPlayers && (
                      <button type="button" onClick={() => addBot()} className={GHOST_BUTTON}>
                        <Bot className="h-4 w-4" />
                        添加 AI
                      </button>
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    {Array.from({ length: room.config.maxPlayers }, (_, index) => {
                      const seat = room.seats.find((entry) => entry.seatIndex === index) ?? null;
                      return (
                        <SeatCard
                          key={seat?.playerId ?? `empty-${index}`}
                          seat={seat}
                          seatIndex={index}
                          isSelf={seat !== null && seat.playerId === selfPlayerId}
                          canManageBots={isHost && room.seats.length < room.config.maxPlayers}
                          onAddBot={() => addBot()}
                          onRemoveBot={(playerId) => removeBot(playerId)}
                        />
                      );
                    })}
                  </div>
                </section>

                <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-stone-800/80 bg-stone-950/45 p-4">
                  {selfSeat && (
                    <button
                      type="button"
                      onClick={() => setReady(!selfSeat.ready)}
                      className={cx(
                        selfSeat.ready
                          ? 'inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-600/50 bg-emerald-500/10 px-5 py-2.5 text-sm font-semibold text-emerald-300 transition hover:bg-emerald-500/15'
                          : PRIMARY_BUTTON,
                      )}
                    >
                      <Check className="h-4 w-4" />
                      {selfSeat.ready ? '取消准备' : '准备就绪'}
                    </button>
                  )}

                  {isHost && (
                    <button
                      type="button"
                      onClick={startSelectGeneral}
                      disabled={room.seats.length < 2 || !room.seats.every((seat) => seat.ready)}
                      title={
                        room.seats.length < 2
                          ? '至少需要 2 名玩家'
                          : !room.seats.every((seat) => seat.ready)
                            ? '还有玩家未准备'
                            : '进入选将阶段'
                      }
                      className={PRIMARY_BUTTON}
                    >
                      <Play className="h-4 w-4" />
                      开始选将
                    </button>
                  )}

                  <p className="text-[11px] leading-relaxed text-stone-500">
                    {room.seats.length < 2
                      ? '至少需要 2 名玩家（可添加 AI）才能开始。'
                      : room.seats.every((seat) => seat.ready)
                        ? isHost
                          ? '全员已准备，等待房主开始选将。'
                          : '全员已准备，等待房主开始选将。'
                        : '等待所有人类玩家准备就绪。'}
                  </p>
                </section>

                <section className="overflow-hidden rounded-2xl border border-amber-900/30 bg-stone-950/40">
                  <button
                    type="button"
                    onClick={() => setPolicyOpen((open) => !open)}
                    aria-expanded={policyOpen}
                    className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-4 text-left transition hover:bg-amber-500/[0.03]"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-700/50 bg-amber-500/10 text-amber-300">
                        <ScrollText className="h-5 w-5" />
                      </span>
                      <div>
                        <h3 className="text-sm font-semibold tracking-wide text-amber-100">
                          天命宪章 · 房间策略
                        </h3>
                        <p className="mt-0.5 text-[11px] text-stone-500">
                          {isHost
                            ? '房主可实时调整 12 项规则策略，改动立即同步全房。'
                            : '仅房主可修改，当前为只读查看。'}
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-900/60 px-3 py-1.5 text-[11px] text-stone-300">
                      {policyOpen ? '收起' : '展开'}
                      {policyOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </span>
                  </button>

                  {policyOpen && (
                    <div className="space-y-4 border-t border-amber-900/30 p-3 sm:p-4">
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
                    </div>
                  )}
                </section>
              </>
            )}

            {/* ----------------------------------------------------- general selection */}
            {room.status === 'selecting_general' && (
              <section className="space-y-6">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.45em] text-amber-700">择主</p>
                    <h2 className="mt-1 font-serif text-2xl font-bold tracking-[0.18em] text-amber-100">
                      三选一 · 定你的天命
                    </h2>
                    <p className="mt-1.5 text-xs text-stone-500">
                      点击候选武将牌即锁定，选定后不可更改；其余座位的选将进度实时同步。
                    </p>
                  </div>
                  {selfSeat?.selectedGeneral && (
                    <span className="inline-flex items-center gap-2 rounded-full border border-emerald-600/50 bg-emerald-500/10 px-4 py-2 text-xs font-semibold text-emerald-300">
                      <Check className="h-4 w-4" />
                      已选定 {GENERAL_MAP[selfSeat.selectedGeneral]?.nameCn ?? selfSeat.selectedGeneral}
                    </span>
                  )}
                </div>

                {(() => {
                  const offered = selfSeat?.offeredGenerals ?? [];
                  const selectedSlug = selfSeat?.selectedGeneral ?? null;
                  const locked = selectedSlug !== null;

                  if (!selfSeat) {
                    return (
                      <div className="rounded-2xl border border-stone-800 bg-stone-950/40 p-8 text-center text-sm text-stone-500">
                        未找到你的席位，请尝试重新加入房间。
                      </div>
                    );
                  }

                  if (offered.length === 0) {
                    return (
                      <div className="rounded-2xl border border-stone-800 bg-stone-950/40 p-8 text-center">
                        <p className="text-sm text-stone-400">等待房主分发候选武将…</p>
                      </div>
                    );
                  }

                  return (
                    <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                      {offered.map((slug) => {
                        const general = GENERAL_MAP[slug];
                        if (!general) return null;
                        return (
                          <CandidateCard
                            key={slug}
                            general={general}
                            selected={selectedSlug === slug}
                            locked={locked}
                            onSelect={selectGeneral}
                          />
                        );
                      })}
                    </div>
                  );
                })()}

                <div className="rounded-2xl border border-stone-800/80 bg-stone-950/40 p-4">
                  <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.25em] text-amber-600/90">
                    <Users className="h-3.5 w-3.5" />
                    选将进度
                  </h3>
                  <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
                    {room.seats.map((seat) => {
                      const general = seat.selectedGeneral
                        ? GENERAL_MAP[seat.selectedGeneral]
                        : undefined;
                      const isSelf = seat.playerId === selfPlayerId;
                      return (
                        <div
                          key={seat.playerId}
                          className={cx(
                            'flex items-center gap-3 rounded-xl border px-3 py-2.5',
                            isSelf
                              ? 'border-amber-600/50 bg-amber-500/[0.06]'
                              : 'border-stone-800 bg-stone-950/50',
                          )}
                        >
                          <span className="font-mono text-[10px] tracking-widest text-amber-800">
                            {String(seat.seatIndex + 1).padStart(2, '0')}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs text-stone-300">
                            {seat.name}
                            {isSelf && <span className="ml-1 text-amber-400">（你）</span>}
                          </span>
                          {general ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-600/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                              <Check className="h-3 w-3" />
                              {general.nameCn}
                            </span>
                          ) : (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-700/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300">
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                              {seat.isBot ? 'AI 选择中' : '思考中…'}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>
            )}

            {/* --------------------------------------------------------------- playing */}
            {(room.status === 'playing' || room.status === 'finished') && (
              <section className="rounded-2xl border border-emerald-900/40 bg-gradient-to-b from-emerald-950/25 via-[#0d110d]/40 to-transparent p-10 text-center">
                <Swords className="mx-auto h-10 w-10 text-emerald-300/90" />
                <h2 className="mt-4 font-serif text-2xl font-bold tracking-[0.2em] text-emerald-100">
                  {room.status === 'finished' ? '本局已结束' : '对局已开始'}
                </h2>
                <p className="mt-2 text-sm text-stone-400">
                  {room.status === 'finished'
                    ? '返回大厅可重新创建房间，或前往沙盒复盘。'
                    : maskedState
                      ? '牌桌数据已就绪，即将自动进入牌桌。'
                      : '等待牌桌数据同步…'}
                </p>
                {room.status === 'playing' && (
                  <button
                    type="button"
                    onClick={() => setActivePage('table')}
                    disabled={!maskedState}
                    className={cx('mt-6', PRIMARY_BUTTON)}
                  >
                    <Play className="h-4 w-4" />
                    {maskedState ? '进入牌桌' : '等待同步'}
                  </button>
                )}
              </section>
            )}
          </div>
        ) : (
          <>
            {/* ---------------------------------------------------------- lobby home */}
            <section className="mb-8">
              <p className="text-[10px] uppercase tracking-[0.55em] text-amber-700/80">
                Gathering of Heroes
              </p>
              <h2 className="mt-2 font-serif text-3xl font-bold tracking-[0.16em] text-amber-100 sm:text-4xl">
                入席 · 共赴天命
              </h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-500">
                创建一局属于自己的三国牌桌，邀请好友，或以 AI 补位即刻开战。每一张牌的去向，都由你与规则宪章共同决定。
              </p>
            </section>

            <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
              {/* Entry card */}
              <section className="rounded-2xl border border-amber-900/40 bg-gradient-to-b from-[#17120b] via-[#100d08] to-[#0b0907] p-6 shadow-[0_30px_90px_-55px_rgba(245,190,80,0.7)]">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-700/50 bg-amber-500/10 text-amber-300">
                    <Swords className="h-5 w-5" />
                  </span>
                  <div>
                    <h3 className="font-serif text-lg font-semibold tracking-wide text-amber-100">
                      设置你的名号
                    </h3>
                    <p className="mt-0.5 text-[11px] text-stone-500">
                      昵称会显示在房间席位与牌桌上，可随时修改。
                    </p>
                  </div>
                </div>

                <label className="mt-5 block">
                  <span className="mb-1.5 block text-[11px] font-medium tracking-wider text-stone-400">
                    玩家昵称
                  </span>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-600" />
                    <input
                      value={nickname}
                      onChange={(event) => handleNicknameChange(event.target.value)}
                      maxLength={16}
                      placeholder="例如：卧龙先生"
                      className={cx(INPUT_BASE, 'pl-10')}
                      aria-label="玩家昵称"
                    />
                  </div>
                </label>

                <div className="my-6 h-px bg-gradient-to-r from-transparent via-amber-900/50 to-transparent" />

                <div>
                  <h4 className="font-serif text-base font-semibold tracking-wide text-amber-100">
                    创建房间
                  </h4>
                  <p className="mt-0.5 text-[11px] text-stone-500">
                    选择模式与人数后生成 6 位房间码。
                  </p>

                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {CREATE_MODES.map((mode) => {
                      const active = createMode === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setCreateMode(mode.id)}
                          aria-pressed={active}
                          className={cx(
                            'rounded-xl border px-3.5 py-2.5 text-left transition',
                            active
                              ? 'border-amber-400/70 bg-amber-500/15 shadow-[0_0_26px_-10px_rgba(245,190,80,0.8)]'
                              : 'border-stone-700/70 bg-stone-900/50 hover:border-amber-700/60',
                          )}
                        >
                          <span
                            className={cx(
                              'block text-sm font-semibold tracking-wide',
                              active ? 'text-amber-100' : 'text-stone-300',
                            )}
                          >
                            {mode.label}
                          </span>
                          <span className="mt-0.5 block text-[10px] text-stone-500">{mode.hint}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-4">
                    <span className="mb-1.5 block text-[11px] font-medium tracking-wider text-stone-400">
                      房间人数
                    </span>
                    <div className="grid grid-cols-7 gap-1.5">
                      {PLAYER_COUNTS.map((count) => {
                        const active = createMaxPlayers === count;
                        return (
                          <button
                            key={count}
                            type="button"
                            onClick={() => setCreateMaxPlayers(count)}
                            aria-pressed={active}
                            className={cx(
                              'rounded-lg border py-2 font-mono text-xs transition',
                              active
                                ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                                : 'border-stone-700/70 bg-stone-900/50 text-stone-400 hover:border-amber-700/60 hover:text-amber-200',
                            )}
                          >
                            {count}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleCreateRoom}
                    disabled={!canCreate}
                    className={cx('mt-5 w-full', PRIMARY_BUTTON)}
                  >
                    <Crown className="h-4 w-4" />
                    创建房间
                  </button>
                  {!canCreate && (
                    <p className="mt-2 text-center text-[10px] text-stone-600">
                      请先填写玩家昵称
                    </p>
                  )}
                </div>

                <div className="my-6 flex items-center gap-3">
                  <span className="h-px flex-1 bg-stone-800" />
                  <span className="text-[10px] uppercase tracking-[0.35em] text-stone-600">或</span>
                  <span className="h-px flex-1 bg-stone-800" />
                </div>

                <div>
                  <h4 className="font-serif text-base font-semibold tracking-wide text-amber-100">
                    加入房间
                  </h4>
                  <p className="mt-0.5 text-[11px] text-stone-500">
                    输入房主分享的 6 位房间码。
                  </p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <input
                      value={joinCode}
                      onChange={(event) =>
                        setJoinCode(
                          event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6),
                        )
                      }
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && codeValid && canJoin) handleJoinRoom(joinCode);
                      }}
                      maxLength={6}
                      placeholder="ABC123"
                      aria-label="6 位房间码"
                      spellCheck={false}
                      className={cx(
                        INPUT_BASE,
                        'font-mono text-center text-base tracking-[0.5em] uppercase placeholder:tracking-[0.3em]',
                      )}
                    />
                    <button
                      type="button"
                      onClick={() => handleJoinRoom(joinCode)}
                      disabled={!codeValid || !canJoin}
                      className={cx('shrink-0 sm:w-36', GHOST_BUTTON)}
                    >
                      <LogIn className="h-4 w-4" />
                      加入房间
                    </button>
                  </div>
                </div>
              </section>

              {/* Public room list */}
              <section className="flex min-h-[420px] flex-col rounded-2xl border border-amber-900/30 bg-gradient-to-b from-[#13100a] to-[#0b0907] p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-serif text-lg font-semibold tracking-wide text-amber-100">
                      公开房间
                    </h3>
                    <p className="mt-0.5 text-[11px] text-stone-500">
                      每 {ROOM_POLL_INTERVAL_MS / 1000} 秒自动刷新
                    </p>
                    {!canJoin && (
                      <p className="mt-1 text-[10px] text-amber-600/80">填写昵称后可一键加入</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadRooms()}
                    disabled={roomsLoading}
                    aria-label="刷新公开房间列表"
                    className="rounded-lg border border-stone-700 bg-stone-900/60 p-2 text-stone-400 transition hover:border-amber-700/60 hover:text-amber-200 disabled:opacity-50"
                  >
                    <RefreshCw className={cx('h-4 w-4', roomsLoading && 'animate-spin')} />
                  </button>
                </div>

                {roomsError && (
                  <p className="mt-3 rounded-lg border border-amber-900/40 bg-amber-950/20 px-3 py-2 text-[11px] leading-relaxed text-amber-500/80">
                    {roomsError}
                  </p>
                )}

                <div className="mt-4 flex-1 space-y-2.5 overflow-y-auto pr-1">
                  {rooms.length === 0 ? (
                    <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-stone-800/80 bg-stone-950/20 px-6 py-10 text-center">
                      <Swords className="h-8 w-8 text-stone-700" />
                      <p className="text-xs text-stone-500">
                        {roomsLoading ? '正在读取房间列表…' : '暂无公开房间'}
                      </p>
                      <p className="text-[10px] text-stone-600">
                        创建一个房间，或邀请好友输入你的房间码。
                      </p>
                    </div>
                  ) : (
                    rooms.map((entry) => {
                      const statusMeta = ROOM_STATUS_META[entry.status];
                      const full = entry.playerCount >= entry.maxPlayers;
                      const joinable = entry.status === 'lobby' && !full;
                      return (
                        <div
                          key={`${entry.roomId}-${entry.code}`}
                          className="rounded-xl border border-stone-800/80 bg-stone-950/50 p-3 transition hover:border-amber-800/60"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="rounded-lg border border-amber-800/50 bg-amber-500/10 px-2 py-1 font-mono text-xs tracking-[0.2em] text-amber-200">
                                {entry.code}
                              </span>
                              <span
                                className={cx(
                                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]',
                                  statusMeta.className,
                                )}
                              >
                                <span className={cx('h-1.5 w-1.5 rounded-full', statusMeta.dot)} />
                                {statusMeta.label}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleJoinRoom(entry.code)}
                              disabled={!joinable || !canJoin}
                              className={cx(
                                'shrink-0 rounded-lg border px-3 py-1.5 text-[11px] font-medium transition',
                                joinable && canJoin
                                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                                  : 'cursor-not-allowed border-stone-800 bg-stone-900/60 text-stone-600',
                              )}
                            >
                              {full ? '已满' : entry.status === 'lobby' ? '加入' : '不可加入'}
                            </button>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-500">
                            <span className="inline-flex items-center gap-1">
                              <Swords className="h-3 w-3" />
                              {modeLabel(entry.mode)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Users className="h-3 w-3" />
                              {entry.playerCount}/{entry.maxPlayers}
                            </span>
                            {entry.hostName && <span>房主 · {entry.hostName}</span>}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            </div>

            {/* ------------------------------------------------------- quick sandbox */}
            <section className="mt-6 flex flex-col gap-4 rounded-2xl border border-amber-800/30 bg-gradient-to-r from-amber-950/25 via-[#131009] to-transparent p-5 sm:flex-row sm:items-center">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-600/40 bg-amber-500/10 text-amber-300">
                  <Sparkles className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-sm font-semibold tracking-wide text-amber-100">
                    单机试玩 · 规则沙盒
                  </h3>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-stone-500">
                    本地零延迟引擎，内置 AI 对手与预设场景，随时回退任意一步重新推演。
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openSandbox(true)}
                className={cx('sm:ml-auto', GHOST_BUTTON)}
              >
                <Play className="h-4 w-4" />
                立即体验
              </button>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

export default LobbyPage;
