import { create } from 'zustand';
import type {
  ClientAction,
  ClientToServerMessage,
  GameModeId,
  GeneralSlug,
  MaskedStateView,
  PlayerId,
  RulePolicy,
  RoomConfig,
  RoomSnapshot,
  ServerToClientMessage,
} from '@u3k/protocol';
import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  projectStateForPlayer,
  type DispatchResult,
  type EngineState,
  type InteractionRule,
  type RulePackOverlay,
} from '@u3k/engine';
import { BASE_U3K_RULE_PACK, mergeRulePolicy } from '@u3k/rules-pack';

export type ActivePage = 'lobby' | 'table' | 'sandbox';

/** Connection lifecycle for the online (WebSocket) mode. */
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface SandboxPlayerSpec {
  id: PlayerId;
  name: string;
  isBot?: boolean;
  generalSlug?: GeneralSlug;
}

export interface SandboxInitOptions {
  mode?: GameModeId;
  players?: SandboxPlayerSpec[];
  seed?: number;
  matchId?: string;
  startingPlayerId?: PlayerId;
  skipInitialDeal?: boolean;
  customDeck?: EngineState['deck'];
  policyOverrides?: Partial<RulePolicy>;
  overlay?: RulePackOverlay;
  /** `undefined` = follow the starting player; `null` = spectator view. */
  viewerId?: PlayerId | null;
}

type InteractionOverride = NonNullable<RulePackOverlay['interactionOverrides']>[number];

export interface GameStore {
  // ------------------------------------------------------------------ routing
  activePage: ActivePage;
  setActivePage: (page: ActivePage) => void;

  // ------------------------------------------------------------------- online
  serverUrl: string;
  setServerUrl: (url: string) => void;
  connectionStatus: ConnectionStatus;
  selfPlayerId: PlayerId | null;
  reconnectToken: string | null;
  room: RoomSnapshot | null;
  maskedState: MaskedStateView | null;
  lastError: string | null;
  clearError: () => void;

  connect: (serverUrl?: string) => void;
  disconnect: () => void;
  sendWs: (message: ClientToServerMessage) => boolean;
  createRoom: (playerName: string, config?: Partial<RoomConfig>) => void;
  joinRoom: (code: string, playerName: string, reconnectToken?: string) => void;
  leaveRoom: () => void;
  updateRoomConfig: (config: Partial<RoomConfig>) => void;
  addBot: (botName?: string) => void;
  removeBot: (playerId: PlayerId) => void;
  setReady: (ready: boolean) => void;
  startSelectGeneral: () => void;
  selectGeneral: (generalSlug: GeneralSlug) => void;
  sendAction: (action: ClientAction) => void;

  // ------------------------------------------------------------------ sandbox
  sandboxState: EngineState | null;
  sandboxView: MaskedStateView | null;
  sandboxHistory: EngineState[];
  sandboxViewerId: PlayerId | null;
  sandboxError: string | null;
  policyOverrides: Partial<RulePolicy>;
  overlay: RulePackOverlay;

  initSandboxMatch: (options?: SandboxInitOptions) => void;
  dispatchSandboxAction: (action: ClientAction) => DispatchResult | null;
  setSandboxState: (state: EngineState | null) => void;
  setSandboxViewerId: (playerId: PlayerId | null) => void;
  undoSandboxStep: () => boolean;
  updateSandboxPolicy: (patch: Partial<RulePolicy>) => void;
  resetSandboxPolicy: () => void;
  toggleInteractionRule: (ruleId: string, enabled?: boolean) => void;
  setInteractionPriority: (ruleId: string, priority: number) => void;
  exportOverlayJson: () => string;
  importOverlayJson: (json: string) => boolean;
}

// ---------------------------------------------------------------------------
// Module-scoped connection machinery (one store instance per app)
// ---------------------------------------------------------------------------

const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_RECONNECT_DELAY_MS = 15_000;
const MAX_SANDBOX_HISTORY = 200;
const SANDBOX_LOG_LIMIT = 200;

const DEFAULT_SANDBOX_PLAYERS: SandboxPlayerSpec[] = [
  { id: 'sandbox-p1', name: '沙盒玩家一' },
  { id: 'sandbox-p2', name: '沙盒机器人', isBot: true },
];

const DEFAULT_OVERLAY: RulePackOverlay = {
  overlayId: 'sandbox-overlay',
  nameCn: '沙盒规则覆盖层',
};

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectAttempt = 0;
let shouldReconnect = false;
let needsRejoin = false;
let queuedAfterConnect: ClientToServerMessage[] = [];
let lastJoin: { code: string; playerName: string } | null = null;
let lastPlayerName = '玩家';

function normalizeServerUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function resolveDefaultServerUrl(): string {
  if (typeof window !== 'undefined' && window.location.origin) return window.location.origin;
  return 'http://127.0.0.1:3001';
}

function withWsPath(pathname: string): string {
  const path = pathname.replace(/\/+$/, '');
  if (path === '') return '/ws';
  return path.endsWith('/ws') ? path : `${path}/ws`;
}

/**
 * Resolve the room-server URL into a WebSocket endpoint. Accepts `http(s)://`,
 * `ws(s)://`, `//host`, `/relative` and empty (same origin, letting the Vite
 * dev proxy handle `/ws`).
 */
function buildWsUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  const browserWsOrigin =
    typeof window === 'undefined'
      ? 'ws://127.0.0.1:3001'
      : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;

  if (trimmed === '') return `${browserWsOrigin}/ws`;

  if (trimmed.startsWith('//')) {
    const protocol = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return buildWsUrl(`${protocol}${trimmed}`);
  }

  try {
    const parsed = new URL(trimmed);
    if (['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
      const protocol = parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 'wss:' : 'ws:';
      return `${protocol}//${parsed.host}${withWsPath(parsed.pathname)}${parsed.search}`;
    }
    return trimmed;
  } catch {
    // Not absolute — treat it as a path on the current origin.
  }

  const path = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${browserWsOrigin}${withWsPath(path)}`;
}

function projectSandbox(state: EngineState, viewerId: PlayerId | null): MaskedStateView {
  return projectStateForPlayer(state, viewerId, {
    includeDebug: true,
    recentLogLimit: SANDBOX_LOG_LIMIT,
  });
}

function normalizeViewer(state: EngineState, preferred: PlayerId | null): PlayerId | null {
  if (preferred === null) return null;
  if (state.players.some((player) => player.id === preferred)) return preferred;
  return state.players[0]?.id ?? null;
}

function effectivePolicy(overlay: RulePackOverlay, policyOverrides: Partial<RulePolicy>): RulePolicy {
  const withOverlay = mergeRulePolicy(BASE_U3K_RULE_PACK.defaultPolicy, overlay.policyOverrides);
  return mergeRulePolicy(withOverlay, policyOverrides);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseInteractionOverrides(value: unknown): InteractionOverride[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const overrides: InteractionOverride[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    overrides.push(entry as unknown as InteractionOverride);
  }
  return overrides;
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

export const useGameStore = create<GameStore>()((set, get) => {
  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearHeartbeat = (): void => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const sendRaw = (message: ClientToServerMessage): boolean => {
    if (typeof WebSocket === 'undefined') return false;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  };

  const handleServerMessage = (raw: string): void => {
    let message: ServerToClientMessage;
    try {
      message = JSON.parse(raw) as ServerToClientMessage;
    } catch {
      set({ lastError: '收到无法解析的服务器消息' });
      return;
    }

    switch (message.type) {
      case 'room:joined': {
        lastJoin = { code: message.room.code, playerName: lastPlayerName };
        needsRejoin = false;
        set({
          room: message.room,
          selfPlayerId: message.selfPlayerId,
          reconnectToken: message.reconnectToken,
          connectionStatus: 'connected',
          lastError: null,
          activePage: message.room.status === 'playing' ? 'table' : 'lobby',
        });
        break;
      }
      case 'room:updated': {
        set((state) => ({
          ...state,
          room: message.room,
          ...(message.room.status === 'playing' ? { activePage: 'table' as const } : {}),
        }));
        break;
      }
      case 'room:error': {
        set({ lastError: `${message.code}: ${message.message}` });
        break;
      }
      case 'game:state_sync': {
        set((state) => ({
          ...state,
          maskedState: message.state,
          selfPlayerId: state.selfPlayerId ?? message.state.viewerId,
          ...(message.state.phase === 'playing' ? { activePage: 'table' as const } : {}),
        }));
        break;
      }
      case 'game:event_delta': {
        const current = get().maskedState;
        if (current) {
          set({
            maskedState: {
              ...current,
              recentLogs: [...current.recentLogs, ...message.logs].slice(-SANDBOX_LOG_LIMIT),
            },
          });
        }
        break;
      }
      case 'game:action_rejected': {
        set({ lastError: message.reason });
        break;
      }
      case 'pong': {
        break;
      }
      default: {
        break;
      }
    }
  };

  const scheduleReconnect = (): void => {
    if (!shouldReconnect || reconnectTimer !== null) return;
    reconnectAttempt += 1;
    const delay = Math.min(1000 * 2 ** Math.min(reconnectAttempt - 1, 4), MAX_RECONNECT_DELAY_MS);
    set({
      connectionStatus: 'reconnecting',
      lastError: `与房间服务器的连接已断开，${Math.round(delay / 1000)} 秒后自动重连…`,
    });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (shouldReconnect) openSocket(get().serverUrl);
    }, delay);
  };

  const openSocket = (serverUrl: string): void => {
    if (typeof WebSocket === 'undefined') {
      shouldReconnect = false;
      set({ connectionStatus: 'disconnected', lastError: '当前环境不支持 WebSocket' });
      return;
    }
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearReconnectTimer();

    let ws: WebSocket;
    try {
      ws = new WebSocket(buildWsUrl(serverUrl));
    } catch (error) {
      set({
        connectionStatus: 'disconnected',
        lastError: `无法连接房间服务器：${error instanceof Error ? error.message : String(error)}`,
      });
      scheduleReconnect();
      return;
    }

    socket = ws;
    set({ connectionStatus: reconnectAttempt > 0 ? 'reconnecting' : 'connecting' });

    ws.onopen = () => {
      reconnectAttempt = 0;
      clearHeartbeat();
      heartbeatTimer = setInterval(() => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, HEARTBEAT_INTERVAL_MS);
      set({ connectionStatus: 'connected', lastError: null });

      if (needsRejoin && lastJoin) {
        const token = get().reconnectToken;
        sendRaw({
          type: 'room:join',
          code: lastJoin.code,
          playerName: lastJoin.playerName,
          ...(token ? { reconnectToken: token } : {}),
        });
        needsRejoin = false;
      }

      const queued = queuedAfterConnect;
      queuedAfterConnect = [];
      for (const message of queued) sendRaw(message);
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      handleServerMessage(event.data);
    };

    ws.onerror = () => {
      if (socket === ws) set({ lastError: '房间服务器连接异常' });
    };

    ws.onclose = () => {
      if (socket === ws) socket = null;
      clearHeartbeat();
      if (!shouldReconnect) {
        set({ connectionStatus: 'idle' });
        return;
      }
      needsRejoin = get().room !== null && lastJoin !== null;
      scheduleReconnect();
    };
  };

  /** Send now, or hold the lobby command until the socket opens. */
  const queueOrSend = (message: ClientToServerMessage): void => {
    if (sendRaw(message)) return;
    queuedAfterConnect.push(message);
    if (!socket) {
      shouldReconnect = true;
      openSocket(get().serverUrl);
    }
  };

  return {
    // ---------------------------------------------------------------- routing
    activePage: 'lobby',
    setActivePage: (page) => set({ activePage: page }),

    // ----------------------------------------------------------------- online
    serverUrl: resolveDefaultServerUrl(),
    setServerUrl: (url) => set({ serverUrl: normalizeServerUrl(url) }),
    connectionStatus: 'idle',
    selfPlayerId: null,
    reconnectToken: null,
    room: null,
    maskedState: null,
    lastError: null,
    clearError: () => set({ lastError: null }),

    connect: (serverUrl) => {
      if (serverUrl !== undefined) set({ serverUrl: normalizeServerUrl(serverUrl) });
      shouldReconnect = true;
      needsRejoin = get().room !== null && lastJoin !== null;
      if (
        typeof WebSocket !== 'undefined' &&
        socket &&
        (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      reconnectAttempt = 0;
      openSocket(get().serverUrl);
    },

    disconnect: () => {
      shouldReconnect = false;
      needsRejoin = false;
      queuedAfterConnect = [];
      clearReconnectTimer();
      clearHeartbeat();
      const ws = socket;
      socket = null;
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore close failures
        }
      }
      set({ connectionStatus: 'idle' });
    },

    sendWs: (message) => {
      if (sendRaw(message)) return true;
      set({ lastError: '尚未连接到房间服务器' });
      return false;
    },

    createRoom: (playerName, config) => {
      lastPlayerName = playerName.trim() || '玩家';
      set({ activePage: 'lobby', lastError: null });
      queueOrSend({
        type: 'room:create',
        playerName: lastPlayerName,
        ...(config ? { config } : {}),
      });
    },

    joinRoom: (code, playerName, reconnectToken) => {
      const roomCode = code.trim();
      if (roomCode === '') {
        set({ lastError: '请输入房间号' });
        return;
      }
      lastPlayerName = playerName.trim() || '玩家';
      lastJoin = { code: roomCode, playerName: lastPlayerName };
      needsRejoin = false;
      set({
        room: null,
        maskedState: null,
        selfPlayerId: null,
        reconnectToken: reconnectToken ?? null,
        activePage: 'lobby',
        lastError: null,
      });
      queueOrSend({
        type: 'room:join',
        code: roomCode,
        playerName: lastPlayerName,
        ...(reconnectToken ? { reconnectToken } : {}),
      });
    },

    leaveRoom: () => {
      sendRaw({ type: 'room:leave' });
      lastJoin = null;
      needsRejoin = false;
      get().disconnect();
      set({
        room: null,
        maskedState: null,
        selfPlayerId: null,
        reconnectToken: null,
        lastError: null,
        activePage: 'lobby',
      });
    },

    updateRoomConfig: (config) => {
      get().sendWs({ type: 'room:config_update', config });
    },

    addBot: (botName) => {
      get().sendWs({ type: 'room:add_bot', ...(botName ? { botName } : {}) });
    },

    removeBot: (playerId) => {
      get().sendWs({ type: 'room:remove_bot', playerId });
    },

    setReady: (ready) => {
      get().sendWs({ type: 'room:set_ready', ready });
    },

    startSelectGeneral: () => {
      get().sendWs({ type: 'room:start_select_general' });
    },

    selectGeneral: (generalSlug) => {
      get().sendWs({ type: 'room:select_general', generalSlug });
    },

    sendAction: (action) => {
      get().sendWs({ type: 'game:action', action });
    },

    // ---------------------------------------------------------------- sandbox
    sandboxState: null,
    sandboxView: null,
    sandboxHistory: [],
    sandboxViewerId: null,
    sandboxError: null,
    policyOverrides: {},
    overlay: { ...DEFAULT_OVERLAY },

    initSandboxMatch: (options = {}) => {
      const seed = options.seed ?? Math.floor(Math.random() * 0x7fffffff);
      const mode = options.mode ?? 'uno';
      const players =
        options.players && options.players.length > 0 ? options.players : DEFAULT_SANDBOX_PLAYERS;
      const policyOverrides = options.policyOverrides ?? get().policyOverrides;
      const overlay = options.overlay ?? get().overlay;

      try {
        const registry = composeRulePacks([BASE_U3K_RULE_PACK], { policyOverrides, overlay });
        const state = createMatchState(registry, {
          matchId: options.matchId ?? `sandbox_${seed}`,
          seed,
          mode,
          players: players.map((player) => ({
            id: player.id,
            name: player.name,
            isBot: player.isBot === true,
            ...(player.generalSlug ? { generalSlug: player.generalSlug } : {}),
          })),
          ...(options.startingPlayerId ? { startingPlayerId: options.startingPlayerId } : {}),
          ...(options.skipInitialDeal !== undefined ? { skipInitialDeal: options.skipInitialDeal } : {}),
          ...(options.customDeck ? { customDeck: options.customDeck } : {}),
        });

        const viewerId = normalizeViewer(
          state,
          options.viewerId === undefined ? state.currentPlayerId : options.viewerId,
        );

        set({
          sandboxState: state,
          sandboxView: projectSandbox(state, viewerId),
          sandboxHistory: [],
          sandboxViewerId: viewerId,
          policyOverrides,
          overlay,
          sandboxError: null,
          activePage: 'sandbox',
        });
      } catch (error) {
        set({ sandboxError: error instanceof Error ? error.message : String(error) });
      }
    },

    dispatchSandboxAction: (action) => {
      const state = get().sandboxState;
      if (!state) {
        set({ sandboxError: '沙盒尚未初始化' });
        return null;
      }

      const registry = composeRulePacks([BASE_U3K_RULE_PACK], {
        policyOverrides: get().policyOverrides,
        overlay: get().overlay,
      });
      const result = dispatchAction(state, registry, action);

      if (!result.ok) {
        set({ sandboxError: result.error ?? '沙盒操作被拒绝' });
        return result;
      }

      const history = [...get().sandboxHistory, state].slice(-MAX_SANDBOX_HISTORY);
      set({
        sandboxState: result.state,
        sandboxHistory: history,
        sandboxView: projectSandbox(result.state, get().sandboxViewerId),
        sandboxError: null,
      });
      return result;
    },

    setSandboxState: (state) => {
      if (state === null) {
        set({
          sandboxState: null,
          sandboxView: null,
          sandboxHistory: [],
          sandboxViewerId: null,
          sandboxError: null,
        });
        return;
      }

      const previous = get().sandboxState;
      const viewerId = normalizeViewer(state, get().sandboxViewerId);
      const history =
        previous && previous.matchId === state.matchId
          ? [...get().sandboxHistory, previous].slice(-MAX_SANDBOX_HISTORY)
          : [];

      set({
        sandboxState: state,
        sandboxHistory: history,
        sandboxView: projectSandbox(state, viewerId),
        sandboxViewerId: viewerId,
        sandboxError: null,
      });
    },

    setSandboxViewerId: (playerId) => {
      const state = get().sandboxState;
      const viewerId = state ? normalizeViewer(state, playerId) : playerId;
      set({
        sandboxViewerId: viewerId,
        ...(state ? { sandboxView: projectSandbox(state, viewerId) } : {}),
      });
    },

    undoSandboxStep: () => {
      const history = get().sandboxHistory;
      const previous = history[history.length - 1];
      if (!previous) return false;

      const viewerId = normalizeViewer(previous, get().sandboxViewerId);
      set({
        sandboxState: previous,
        sandboxHistory: history.slice(0, -1),
        sandboxView: projectSandbox(previous, viewerId),
        sandboxViewerId: viewerId,
        sandboxError: null,
      });
      return true;
    },

    updateSandboxPolicy: (patch) => {
      const previous = get().policyOverrides;
      const next: Partial<RulePolicy> = { ...previous, ...patch };
      if (previous.customFlags !== undefined || patch.customFlags !== undefined) {
        next.customFlags = { ...(previous.customFlags ?? {}), ...(patch.customFlags ?? {}) };
      }

      const state = get().sandboxState;
      if (state) {
        const nextState: EngineState = {
          ...state,
          policy: effectivePolicy(get().overlay, next),
        };
        set({
          policyOverrides: next,
          sandboxState: nextState,
          sandboxView: projectSandbox(nextState, get().sandboxViewerId),
        });
        return;
      }
      set({ policyOverrides: next });
    },

    resetSandboxPolicy: () => {
      const state = get().sandboxState;
      if (state) {
        const nextState: EngineState = {
          ...state,
          policy: effectivePolicy(get().overlay, {}),
        };
        set({
          policyOverrides: {},
          sandboxState: nextState,
          sandboxView: projectSandbox(nextState, get().sandboxViewerId),
        });
        return;
      }
      set({ policyOverrides: {} });
    },

    toggleInteractionRule: (ruleId, enabled) => {
      const overlay = get().overlay;
      const registry = composeRulePacks([BASE_U3K_RULE_PACK], {
        policyOverrides: get().policyOverrides,
        overlay,
      });
      const rule = registry.interactions.get(ruleId);
      if (!rule) {
        set({ sandboxError: `未找到交互规则：${ruleId}` });
        return;
      }

      const nextEnabled = enabled ?? !rule.enabled;
      const overrides = overlay.interactionOverrides ?? [];
      const interactionOverrides = overrides.some((entry) => entry.id === ruleId)
        ? overrides.map((entry) =>
            entry.id === ruleId ? { ...entry, enabled: nextEnabled } : entry,
          )
        : [...overrides, { id: ruleId, enabled: nextEnabled }];

      set({ overlay: { ...overlay, interactionOverrides }, sandboxError: null });
    },

    setInteractionPriority: (ruleId, priority) => {
      if (!Number.isFinite(priority)) {
        set({ sandboxError: '交互优先级必须是有限数值' });
        return;
      }

      const overlay = get().overlay;
      const registry = composeRulePacks([BASE_U3K_RULE_PACK], {
        policyOverrides: get().policyOverrides,
        overlay,
      });
      if (!registry.interactions.has(ruleId)) {
        set({ sandboxError: `未找到交互规则：${ruleId}` });
        return;
      }

      const overrides = overlay.interactionOverrides ?? [];
      const interactionOverrides = overrides.some((entry) => entry.id === ruleId)
        ? overrides.map((entry) => (entry.id === ruleId ? { ...entry, priority } : entry))
        : [...overrides, { id: ruleId, priority }];

      set({ overlay: { ...overlay, interactionOverrides }, sandboxError: null });
    },

    exportOverlayJson: () => {
      const { overlay, policyOverrides } = get();
      const mergedPolicy: Partial<RulePolicy> = {
        ...(overlay.policyOverrides ?? {}),
        ...policyOverrides,
      };
      const customFlags = {
        ...(overlay.policyOverrides?.customFlags ?? {}),
        ...(policyOverrides.customFlags ?? {}),
      };
      if (Object.keys(customFlags).length > 0) mergedPolicy.customFlags = customFlags;

      const payload: RulePackOverlay = {
        overlayId: overlay.overlayId,
        nameCn: overlay.nameCn,
        policyOverrides: mergedPolicy,
        ...(overlay.interactionOverrides
          ? { interactionOverrides: overlay.interactionOverrides }
          : {}),
        ...(overlay.extraInteractions ? { extraInteractions: overlay.extraInteractions } : {}),
        ...(overlay.disabledSkillIds ? { disabledSkillIds: overlay.disabledSkillIds } : {}),
        ...(overlay.disabledCardSlugs ? { disabledCardSlugs: overlay.disabledCardSlugs } : {}),
      };
      return JSON.stringify(payload, null, 2);
    },

    importOverlayJson: (json) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(json);
      } catch {
        set({ sandboxError: '规则覆盖层 JSON 解析失败' });
        return false;
      }

      if (!isRecord(parsed)) {
        set({ sandboxError: '规则覆盖层必须是 JSON 对象' });
        return false;
      }

      const overlay: RulePackOverlay = {
        overlayId: typeof parsed.overlayId === 'string' && parsed.overlayId ? parsed.overlayId : 'imported-overlay',
        nameCn: typeof parsed.nameCn === 'string' && parsed.nameCn ? parsed.nameCn : '导入的沙盒覆盖层',
        ...(isRecord(parsed.policyOverrides)
          ? { policyOverrides: parsed.policyOverrides as Partial<RulePolicy> }
          : {}),
        ...(parseInteractionOverrides(parsed.interactionOverrides)
          ? { interactionOverrides: parseInteractionOverrides(parsed.interactionOverrides) }
          : {}),
        ...(Array.isArray(parsed.extraInteractions)
          ? { extraInteractions: parsed.extraInteractions as InteractionRule[] }
          : {}),
        ...(parseStringArray(parsed.disabledSkillIds)
          ? { disabledSkillIds: parseStringArray(parsed.disabledSkillIds) }
          : {}),
        ...(parseStringArray(parsed.disabledCardSlugs)
          ? { disabledCardSlugs: parseStringArray(parsed.disabledCardSlugs) }
          : {}),
      };

      const policyOverrides: Partial<RulePolicy> = { ...(overlay.policyOverrides ?? {}) };
      const state = get().sandboxState;

      if (state) {
        const nextState: EngineState = {
          ...state,
          policy: effectivePolicy(overlay, policyOverrides),
        };
        set({
          overlay,
          policyOverrides,
          sandboxState: nextState,
          sandboxView: projectSandbox(nextState, get().sandboxViewerId),
          sandboxError: null,
        });
      } else {
        set({ overlay, policyOverrides, sandboxError: null });
      }
      return true;
    },
  };
});
