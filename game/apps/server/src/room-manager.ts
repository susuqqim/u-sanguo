import { randomUUID } from 'node:crypto';

import type {
  GeneralSlug,
  PlayerId,
  RoomConfig,
  RoomSeat,
  RoomSnapshot,
} from '@u3k/protocol';
import { DEFAULT_RULE_POLICY, GENERAL_CATALOG } from '@u3k/rules-pack';

const ROOM_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ROOM_CODE_LENGTH = 6;
const DEFAULT_MAX_PLAYERS = 4;
const MIN_MAX_PLAYERS = 2;
const MAX_MAX_PLAYERS = 8;
const DEFAULT_TURN_TIMEOUT_SEC = 30;
const GENERAL_OFFER_COUNT = 3;
const MIN_PLAYERS_TO_START = 2;
const MAX_CODE_GENERATION_ATTEMPTS = 1000;

/** In-memory representation of a room. Never serialized directly to clients. */
export interface ManagedRoom {
  id: string;
  code: string;
  status: RoomSnapshot['status'];
  config: RoomConfig;
  seats: RoomSeat[];
  reconnectTokens: Map<PlayerId, string>;
  createdAt: number;
}

export interface CreateRoomResult {
  room: ManagedRoom;
  hostPlayerId: PlayerId;
  reconnectToken: string;
}

export interface JoinRoomSuccess {
  ok: true;
  room: ManagedRoom;
  playerId: PlayerId;
  reconnectToken: string;
  reconnected: boolean;
}

export interface JoinRoomFailure {
  ok: false;
  code: string;
  message: string;
}

export type JoinRoomResult = JoinRoomSuccess | JoinRoomFailure;

export interface LeaveRoomResult {
  /** The room after the operation, or null when it no longer exists. */
  room: ManagedRoom | null;
  /** Set when the host left and a new human host was promoted. */
  hostChangedTo?: PlayerId;
}

export interface RoomMutationResult {
  ok: boolean;
  error?: string;
  room?: ManagedRoom;
}

export interface AddBotResult extends RoomMutationResult {
  playerId?: PlayerId;
}

export interface SelectGeneralResult {
  ok: boolean;
  allSelected: boolean;
  error?: string;
  room?: ManagedRoom;
}

function fail(code: string, message: string): JoinRoomFailure {
  return { ok: false, code, message };
}

function mutationError(error: string): RoomMutationResult {
  return { ok: false, error };
}

function normalizeMaxPlayers(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < MIN_MAX_PLAYERS || value > MAX_MAX_PLAYERS) return null;
  return value;
}

function normalizeTurnTimeout(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function resolveConfig(partial?: Partial<RoomConfig>): RoomConfig {
  const config: RoomConfig = {
    mode: typeof partial?.mode === 'string' && partial.mode.length > 0 ? partial.mode : 'uno',
    maxPlayers: normalizeMaxPlayers(partial?.maxPlayers) ?? DEFAULT_MAX_PLAYERS,
    policy: partial?.policy ?? DEFAULT_RULE_POLICY,
    turnTimeoutSec: normalizeTurnTimeout(partial?.turnTimeoutSec) ?? DEFAULT_TURN_TIMEOUT_SEC,
  };
  if (partial?.customOverlayJson !== undefined) {
    config.customOverlayJson = partial.customOverlayJson;
  }
  return config;
}

function cloneSeat(seat: RoomSeat, includeGeneralInfo: boolean): RoomSeat {
  const clone: RoomSeat = {
    seatIndex: seat.seatIndex,
    playerId: seat.playerId,
    name: seat.name,
    isBot: seat.isBot,
    isHost: seat.isHost,
    connected: seat.connected,
    ready: seat.ready,
  };
  if (includeGeneralInfo) {
    if (seat.selectedGeneral !== undefined) clone.selectedGeneral = seat.selectedGeneral;
    if (seat.offeredGenerals !== undefined) clone.offeredGenerals = [...seat.offeredGenerals];
  }
  return clone;
}

function sortedSeats(room: ManagedRoom): RoomSeat[] {
  return [...room.seats].sort((a, b) => a.seatIndex - b.seatIndex);
}

/**
 * Pure in-memory room manager. All operations are synchronous and require no I/O,
 * which keeps the room lifecycle easy to test and lets the websocket layer stay thin.
 */
export class RoomManager {
  private readonly roomsById = new Map<string, ManagedRoom>();
  private readonly roomIdByCode = new Map<string, string>();

  constructor(private readonly random: () => number = Math.random) {}

  createRoom(hostName: string, config?: Partial<RoomConfig>): CreateRoomResult {
    const id = `room_${randomUUID()}`;
    const code = this.generateRoomCode();
    const hostPlayerId = `p_${randomUUID()}`;
    const reconnectToken = randomUUID();
    const now = Date.now();

    const room: ManagedRoom = {
      id,
      code,
      status: 'lobby',
      config: resolveConfig(config),
      seats: [
        {
          seatIndex: 0,
          playerId: hostPlayerId,
          name: hostName.trim() || '房主',
          isBot: false,
          isHost: true,
          connected: true,
          ready: true,
        },
      ],
      reconnectTokens: new Map([[hostPlayerId, reconnectToken]]),
      createdAt: now,
    };

    this.roomsById.set(id, room);
    this.roomIdByCode.set(code, id);

    return { room, hostPlayerId, reconnectToken };
  }

  joinRoom(
    code: string,
    playerName: string,
    reconnectToken?: string,
  ): JoinRoomResult {
    const room = this.getRoomByCode(code);
    if (!room) {
      return fail('ROOM_NOT_FOUND', '房间不存在或已解散');
    }

    if (reconnectToken !== undefined && reconnectToken.length > 0) {
      const playerId = this.findPlayerIdByToken(room, reconnectToken);
      if (!playerId) {
        return fail('INVALID_RECONNECT_TOKEN', '重连凭证无效');
      }
      const seat = room.seats.find((entry) => entry.playerId === playerId);
      if (!seat) {
        return fail('INVALID_RECONNECT_TOKEN', '重连凭证对应的席位已不存在');
      }
      seat.connected = true;
      return {
        ok: true,
        room,
        playerId,
        reconnectToken,
        reconnected: true,
      };
    }

    if (room.status !== 'lobby') {
      return fail('ROOM_NOT_JOINABLE', '房间已开始游戏，无法加入');
    }
    if (room.seats.length >= room.config.maxPlayers) {
      return fail('ROOM_FULL', '房间人数已满');
    }

    const playerId = `p_${randomUUID()}`;
    const token = randomUUID();
    const seatIndex = this.findFirstFreeSeatIndex(room);

    room.seats.push({
      seatIndex,
      playerId,
      name: playerName.trim() || '玩家',
      isBot: false,
      isHost: false,
      connected: true,
      ready: false,
    });
    room.reconnectTokens.set(playerId, token);

    return {
      ok: true,
      room,
      playerId,
      reconnectToken: token,
      reconnected: false,
    };
  }

  leaveRoom(roomId: string, playerId: PlayerId): LeaveRoomResult {
    const room = this.roomsById.get(roomId);
    if (!room) return { room: null };

    const seatIndex = room.seats.findIndex((seat) => seat.playerId === playerId);
    if (seatIndex < 0) return { room: null };

    const seat = room.seats[seatIndex]!;

    // During a match a seat is kept so the player can reconnect (or be taken over by AI).
    if (room.status === 'playing') {
      seat.connected = false;
      return { room };
    }

    const wasHost = seat.isHost;
    room.seats.splice(seatIndex, 1);
    room.reconnectTokens.delete(playerId);

    if (room.status === 'selecting_general') {
      this.resetToLobby(room);
    }

    const humans = room.seats.filter((entry) => !entry.isBot);
    if (humans.length === 0) {
      this.destroyRoom(room);
      return { room: null };
    }

    if (!wasHost) {
      return { room };
    }

    const ordered = [...humans].sort((a, b) => a.seatIndex - b.seatIndex);
    const successor =
      ordered.find((entry) => entry.seatIndex > seat.seatIndex) ?? ordered[0]!;
    successor.isHost = true;
    return { room, hostChangedTo: successor.playerId };
  }

  updateConfig(
    roomId: string,
    actorId: PlayerId,
    patch: Partial<RoomConfig>,
  ): RoomMutationResult {
    const room = this.roomsById.get(roomId);
    if (!room) return mutationError('房间不存在');
    const actor = this.findSeat(room, actorId);
    if (!actor) return mutationError('你不在该房间中');
    if (!actor.isHost) return mutationError('只有房主可以修改房间设置');
    if (room.status !== 'lobby') return mutationError('只能在等待大厅修改房间设置');

    if (patch.maxPlayers !== undefined) {
      if (normalizeMaxPlayers(patch.maxPlayers) === null) {
        return mutationError(`最大玩家数必须为 ${MIN_MAX_PLAYERS}..${MAX_MAX_PLAYERS} 的整数`);
      }
      if (patch.maxPlayers < room.seats.length) {
        return mutationError('最大玩家数不能少于当前房间人数');
      }
    }
    if (patch.turnTimeoutSec !== undefined && normalizeTurnTimeout(patch.turnTimeoutSec) === null) {
      return mutationError('回合超时时间必须为正数');
    }
    if (patch.mode !== undefined && (typeof patch.mode !== 'string' || patch.mode.length === 0)) {
      return mutationError('游戏模式不能为空');
    }

    const next: RoomConfig = {
      ...room.config,
      ...patch,
      // Guard against `undefined` sneaking in through an untyped payload.
      mode: patch.mode ?? room.config.mode,
      maxPlayers: patch.maxPlayers ?? room.config.maxPlayers,
      policy: patch.policy ?? room.config.policy,
      turnTimeoutSec: patch.turnTimeoutSec ?? room.config.turnTimeoutSec,
    };
    if (patch.customOverlayJson === undefined) {
      if (room.config.customOverlayJson !== undefined) {
        next.customOverlayJson = room.config.customOverlayJson;
      }
    } else {
      next.customOverlayJson = patch.customOverlayJson;
    }

    room.config = next;
    return { ok: true, room };
  }

  addBot(roomId: string, actorId: PlayerId, botName?: string): AddBotResult {
    const room = this.roomsById.get(roomId);
    if (!room) return mutationError('房间不存在');
    const actor = this.findSeat(room, actorId);
    if (!actor) return mutationError('你不在该房间中');
    if (!actor.isHost) return mutationError('只有房主可以添加 AI');
    if (room.status !== 'lobby') return mutationError('只能在大厅添加 AI');
    if (room.seats.length >= room.config.maxPlayers) {
      return mutationError('房间人数已满');
    }

    const botCount = room.seats.filter((seat) => seat.isBot).length;
    const playerId = `bot_${randomUUID()}`;
    const trimmedName = botName?.trim();

    room.seats.push({
      seatIndex: this.findFirstFreeSeatIndex(room),
      playerId,
      name: trimmedName && trimmedName.length > 0 ? trimmedName : `AI ${botCount + 1}`,
      isBot: true,
      isHost: false,
      connected: true,
      ready: true,
    });

    return { ok: true, room, playerId };
  }

  removeBot(
    roomId: string,
    actorId: PlayerId,
    botPlayerId: PlayerId,
  ): RoomMutationResult {
    const room = this.roomsById.get(roomId);
    if (!room) return mutationError('房间不存在');
    const actor = this.findSeat(room, actorId);
    if (!actor) return mutationError('你不在该房间中');
    if (!actor.isHost) return mutationError('只有房主可以移除 AI');
    if (room.status !== 'lobby') return mutationError('只能在大厅移除 AI');

    const index = room.seats.findIndex((seat) => seat.playerId === botPlayerId);
    if (index < 0) return mutationError('该 AI 不在房间中');
    if (!room.seats[index]!.isBot) return mutationError('该席位不是 AI');

    room.seats.splice(index, 1);
    room.reconnectTokens.delete(botPlayerId);
    return { ok: true, room };
  }

  setReady(roomId: string, playerId: PlayerId, ready: boolean): RoomMutationResult {
    const room = this.roomsById.get(roomId);
    if (!room) return mutationError('房间不存在');
    if (room.status !== 'lobby') return mutationError('当前阶段不能修改准备状态');

    const seat = this.findSeat(room, playerId);
    if (!seat) return mutationError('你不在该房间中');

    seat.ready = ready;
    return { ok: true, room };
  }

  startGeneralSelection(roomId: string, actorId: PlayerId): RoomMutationResult {
    const room = this.roomsById.get(roomId);
    if (!room) return mutationError('房间不存在');
    const actor = this.findSeat(room, actorId);
    if (!actor) return mutationError('你不在该房间中');
    if (!actor.isHost) return mutationError('只有房主可以开始选将');
    if (room.status !== 'lobby') return mutationError('当前阶段不能开始选将');
    if (room.seats.length < MIN_PLAYERS_TO_START) {
      return mutationError(`至少需要 ${MIN_PLAYERS_TO_START} 名玩家才能开始`);
    }
    if (!room.seats.every((seat) => seat.ready)) {
      return mutationError('还有玩家未准备');
    }

    for (const seat of room.seats) {
      const offered = this.pickOfferedGenerals(GENERAL_OFFER_COUNT);
      seat.offeredGenerals = offered;
      if (seat.isBot) {
        // AI immediately accepts its first candidate; only humans wait for input.
        seat.selectedGeneral = offered[0];
      } else {
        delete seat.selectedGeneral;
      }
    }

    room.status = 'selecting_general';
    return { ok: true, room };
  }

  selectGeneral(
    roomId: string,
    playerId: PlayerId,
    generalSlug: string,
  ): SelectGeneralResult {
    const room = this.roomsById.get(roomId);
    if (!room) {
      return { ok: false, allSelected: false, error: '房间不存在' };
    }
    if (room.status !== 'selecting_general') {
      return { ok: false, allSelected: false, error: '当前不在选将阶段' };
    }
    const seat = this.findSeat(room, playerId);
    if (!seat) {
      return { ok: false, allSelected: false, error: '你不在该房间中' };
    }
    if (seat.isBot) {
      return { ok: false, allSelected: false, error: 'AI 会自动选择武将' };
    }
    if (seat.selectedGeneral !== undefined) {
      return { ok: false, allSelected: false, error: '已经选定武将，不能重复选择' };
    }
    if (!seat.offeredGenerals?.includes(generalSlug)) {
      return { ok: false, allSelected: false, error: '该武将不在你的候选列表中' };
    }

    seat.selectedGeneral = generalSlug;
    const allSelected = room.seats.every((entry) => entry.selectedGeneral !== undefined);
    if (allSelected) {
      room.status = 'playing';
    }
    return { ok: true, allSelected, room };
  }

  toSnapshot(room: ManagedRoom, viewerId?: PlayerId): RoomSnapshot {
    return {
      roomId: room.id,
      code: room.code,
      status: room.status,
      config: { ...room.config, policy: { ...room.config.policy } },
      seats: sortedSeats(room).map((seat) => {
        // Candidate lists are private until the player makes a choice.
        const canSeeOffers =
          seat.playerId === viewerId || seat.offeredGenerals === undefined;
        return cloneSeat(seat, canSeeOffers);
      }),
      createdAt: room.createdAt,
    };
  }

  listPublicRooms(): RoomSnapshot[] {
    return [...this.roomsById.values()]
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((room) => this.toSnapshot(room));
  }

  getRoomById(roomId: string): ManagedRoom | undefined {
    return this.roomsById.get(roomId);
  }

  getRoomByCode(code: string): ManagedRoom | undefined {
    const normalized = code.trim().toUpperCase();
    if (normalized.length === 0) return undefined;
    const roomId = this.roomIdByCode.get(normalized);
    return roomId === undefined ? undefined : this.roomsById.get(roomId);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private findSeat(room: ManagedRoom, playerId: PlayerId): RoomSeat | undefined {
    return room.seats.find((seat) => seat.playerId === playerId);
  }

  private findPlayerIdByToken(room: ManagedRoom, token: string): PlayerId | undefined {
    for (const [playerId, stored] of room.reconnectTokens) {
      if (stored === token) return playerId;
    }
    return undefined;
  }

  private findFirstFreeSeatIndex(room: ManagedRoom): number {
    const used = new Set(room.seats.map((seat) => seat.seatIndex));
    for (let index = 0; index < room.config.maxPlayers; index += 1) {
      if (!used.has(index)) return index;
    }
    return room.seats.length;
  }

  private resetToLobby(room: ManagedRoom): void {
    room.status = 'lobby';
    for (const seat of room.seats) {
      delete seat.selectedGeneral;
      delete seat.offeredGenerals;
    }
  }

  private destroyRoom(room: ManagedRoom): void {
    this.roomsById.delete(room.id);
    if (this.roomIdByCode.get(room.code) === room.id) {
      this.roomIdByCode.delete(room.code);
    }
  }

  private pickOfferedGenerals(count: number): GeneralSlug[] {
    const available = GENERAL_CATALOG.map((general) => general.slug);
    const picked: GeneralSlug[] = [];
    const take = Math.min(count, available.length);
    for (let index = 0; index < take; index += 1) {
      const pick = Math.floor(this.random() * available.length);
      picked.push(available.splice(pick, 1)[0]!);
    }
    return picked;
  }

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < MAX_CODE_GENERATION_ATTEMPTS; attempt += 1) {
      let code = '';
      for (let char = 0; char < ROOM_CODE_LENGTH; char += 1) {
        const index = Math.floor(this.random() * ROOM_CODE_ALPHABET.length);
        code += ROOM_CODE_ALPHABET[index]!;
      }
      if (!this.roomIdByCode.has(code)) return code;
    }
    throw new Error('无法生成唯一的房间码，请重试');
  }
}
