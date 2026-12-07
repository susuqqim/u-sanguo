import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';

import type {
  ClientToServerMessage,
  PlayerId,
  ServerToClientMessage,
} from '@u3k/protocol';

import { MatchController } from './match-controller.js';
import { RoomManager, type ManagedRoom } from './room-manager.js';

export const SERVER_VERSION = '0.1.0';

/** Zero-copy mount of the finished card-pipeline assets (see card-pipeline/output/dist). */
export const CARD_ASSETS_ROOT = fileURLToPath(
  new URL('../../../../card-pipeline/output/dist/', import.meta.url),
);
export const CARD_ASSETS_PREFIX = '/assets/cards/';
export const WS_PATH = '/ws';

export interface CreateServerOptions {
  port?: number;
  host?: string;
  /** Delay before every automated bot action (tests use 0–10ms). */
  botDelayMs?: number;
}

export interface ServerHandle {
  app: FastifyInstance;
  /** Base HTTP origin, e.g. `http://127.0.0.1:3001`. */
  address: string;
  close: () => Promise<void>;
}

interface ClientSession {
  roomId?: string;
  playerId?: PlayerId;
  /** True when the socket was superseded by a reconnect or server shutdown. */
  detached?: boolean;
}

type RoomMembership = { room: ManagedRoom; playerId: PlayerId };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isClientMessage(value: unknown): value is ClientToServerMessage {
  return isRecord(value) && typeof value.type === 'string';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Build the Fastify app, the room registry and the `/ws` gateway.
 *
 * Note: this function never calls `listen()`. Only the main-module bootstrap below
 * does, so importing this module from tests never grabs the default port.
 */
export async function createServer(options: CreateServerOptions = {}): Promise<ServerHandle> {
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const port = options.port ?? Number(process.env.PORT ?? 3001);

  const app = Fastify({ logger: false, forceCloseConnections: 'idle' });
  const roomManager = new RoomManager();
  const controllers = new Map<string, MatchController>();
  const sessions = new Map<WebSocket, ClientSession>();
  const roomSockets = new Map<string, Map<PlayerId, WebSocket>>();

  // -------------------------------------------------------------------------
  // Plugins & HTTP
  // -------------------------------------------------------------------------

  await app.register(cors, { origin: true });

  if (existsSync(CARD_ASSETS_ROOT)) {
    await app.register(fastifyStatic, {
      root: CARD_ASSETS_ROOT,
      prefix: CARD_ASSETS_PREFIX,
      index: false,
    });
  }

  app.get('/api/health', async () => ({
    status: 'ok',
    ok: true,
    version: SERVER_VERSION,
    uptimeSec: Math.round(process.uptime()),
    rooms: roomManager.listPublicRooms().length,
    connections: sessions.size,
  }));

  app.get('/api/rooms', async () => {
    const rooms = roomManager.listPublicRooms();
    return { rooms, count: rooms.length };
  });

  // -------------------------------------------------------------------------
  // Socket plumbing
  // -------------------------------------------------------------------------

  function send(socket: WebSocket, message: ServerToClientMessage): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // Broken pipe: the authoritative match state is unaffected.
    }
  }

  function sendError(socket: WebSocket, code: string, message: string): void {
    send(socket, { type: 'room:error', code, message });
  }

  function socketMapFor(roomId: string): Map<PlayerId, WebSocket> {
    let map = roomSockets.get(roomId);
    if (!map) {
      map = new Map<PlayerId, WebSocket>();
      roomSockets.set(roomId, map);
    }
    return map;
  }

  function broadcastRoomUpdated(room: ManagedRoom): void {
    const map = roomSockets.get(room.id);
    if (!map) return;
    for (const [playerId, socket] of map) {
      send(socket, { type: 'room:updated', room: roomManager.toSnapshot(room, playerId) });
    }
  }

  function teardownRoom(roomId: string): void {
    const controller = controllers.get(roomId);
    if (controller) {
      controller.stop();
      controllers.delete(roomId);
    }
    roomSockets.delete(roomId);
  }

  /**
   * Remove a socket's seat binding. During a live/finished match the seat is kept so
   * the player can reconnect (and the bot heuristic takes over while disconnected).
   */
  function detachPlayer(socket: WebSocket, session: ClientSession): void {
    const roomId = session.roomId;
    const playerId = session.playerId;
    session.roomId = undefined;
    session.playerId = undefined;
    if (roomId === undefined || playerId === undefined) return;

    const map = roomSockets.get(roomId);
    if (map?.get(playerId) === socket) map.delete(playerId);
    if (map && map.size === 0) roomSockets.delete(roomId);

    const room = roomManager.getRoomById(roomId);
    if (!room) {
      teardownRoom(roomId);
      return;
    }

    const controller = controllers.get(roomId);
    if (controller && (room.status === 'playing' || room.status === 'finished')) {
      const seat = room.seats.find((entry) => entry.playerId === playerId);
      if (seat) seat.connected = false;
      controller.setPlayerConnected(playerId, false);
      broadcastRoomUpdated(room);
      return;
    }

    const result = roomManager.leaveRoom(roomId, playerId);
    if (!result.room) {
      teardownRoom(roomId);
      return;
    }
    broadcastRoomUpdated(result.room);
  }

  /** Bind a socket to a room seat, replacing any previous socket for that seat. */
  function bindPlayer(socket: WebSocket, session: ClientSession, room: ManagedRoom, playerId: PlayerId): void {
    if (session.roomId !== undefined || session.playerId !== undefined) {
      detachPlayer(socket, session);
    }

    const map = socketMapFor(room.id);
    const previous = map.get(playerId);
    if (previous && previous !== socket) {
      const previousSession = sessions.get(previous);
      if (previousSession) {
        previousSession.detached = true;
        previousSession.roomId = undefined;
        previousSession.playerId = undefined;
      }
      try {
        previous.close(4001, 'replaced_by_reconnect');
      } catch {
        // Already closed.
      }
    }

    map.set(playerId, socket);
    session.roomId = room.id;
    session.playerId = playerId;
    session.detached = false;
  }

  function membershipOf(socket: WebSocket, session: ClientSession): RoomMembership | null {
    if (session.roomId === undefined || session.playerId === undefined) {
      sendError(socket, 'NOT_IN_ROOM', '请先加入房间');
      return null;
    }
    const room = roomManager.getRoomById(session.roomId);
    if (!room) {
      session.roomId = undefined;
      session.playerId = undefined;
      sendError(socket, 'ROOM_NOT_FOUND', '房间不存在或已解散');
      return null;
    }
    return { room, playerId: session.playerId };
  }

  function startMatch(room: ManagedRoom): void {
    if (controllers.has(room.id)) return;

    const players = [...room.seats]
      .sort((a, b) => a.seatIndex - b.seatIndex)
      .map((seat) => ({
        id: seat.playerId,
        name: seat.name,
        isBot: seat.isBot,
        connected: seat.connected,
        ...(seat.selectedGeneral === undefined ? {} : { generalSlug: seat.selectedGeneral }),
      }));

    try {
      const controller = new MatchController({
        roomId: room.id,
        config: room.config,
        players,
        ...(options.botDelayMs === undefined ? {} : { botDelayMs: options.botDelayMs }),
        send: (playerId, message) => {
          const socket = roomSockets.get(room.id)?.get(playerId);
          if (socket) send(socket, message);
        },
        onFinished: () => {
          if (room.status !== 'finished') {
            room.status = 'finished';
            broadcastRoomUpdated(room);
          }
        },
      });
      controllers.set(room.id, controller);
      controller.start();
    } catch (error) {
      // Roll the room back to the lobby so the host can fix the config and retry.
      room.status = 'lobby';
      for (const seat of room.seats) {
        delete seat.selectedGeneral;
      }
      const message = `无法开始对局：${errorMessage(error)}`;
      for (const socket of roomSockets.get(room.id)?.values() ?? []) {
        sendError(socket, 'MATCH_START_FAILED', message);
      }
      broadcastRoomUpdated(room);
    }
  }

  // -------------------------------------------------------------------------
  // Message handling
  // -------------------------------------------------------------------------

  function handleMessage(socket: WebSocket, session: ClientSession, raw: unknown): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof raw === 'string' ? raw : String(raw));
    } catch {
      sendError(socket, 'BAD_MESSAGE', '消息不是合法的 JSON');
      return;
    }
    if (!isClientMessage(parsed)) {
      sendError(socket, 'BAD_MESSAGE', '缺少消息类型');
      return;
    }
    const message: ClientToServerMessage = parsed;

    switch (message.type) {
      case 'room:create': {
        const { room, hostPlayerId, reconnectToken } = roomManager.createRoom(
          message.playerName,
          message.config,
        );
        bindPlayer(socket, session, room, hostPlayerId);
        send(socket, {
          type: 'room:joined',
          room: roomManager.toSnapshot(room, hostPlayerId),
          selfPlayerId: hostPlayerId,
          reconnectToken,
        });
        return;
      }

      case 'room:join': {
        const result = roomManager.joinRoom(
          message.code,
          message.playerName,
          message.reconnectToken,
        );
        if (!result.ok) {
          sendError(socket, result.code, result.message);
          return;
        }
        bindPlayer(socket, session, result.room, result.playerId);
        send(socket, {
          type: 'room:joined',
          room: roomManager.toSnapshot(result.room, result.playerId),
          selfPlayerId: result.playerId,
          reconnectToken: result.reconnectToken,
        });

        const controller = controllers.get(result.room.id);
        if (controller) {
          // Reclaims the seat from the bot takeover and pushes a fresh masked state.
          controller.setPlayerConnected(result.playerId, true);
        }
        broadcastRoomUpdated(result.room);
        return;
      }

      case 'room:leave': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const roomId = membership.room.id;
        detachPlayer(socket, session);
        const remaining = roomManager.getRoomById(roomId);
        if (remaining) {
          send(socket, {
            type: 'room:updated',
            room: roomManager.toSnapshot(remaining, membership.playerId),
          });
        }
        return;
      }

      case 'room:config_update': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const result = roomManager.updateConfig(
          membership.room.id,
          membership.playerId,
          message.config,
        );
        if (!result.ok || !result.room) {
          sendError(socket, 'CONFIG_REJECTED', result.error ?? '无法修改房间设置');
          return;
        }
        broadcastRoomUpdated(result.room);
        return;
      }

      case 'room:add_bot': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const result = roomManager.addBot(
          membership.room.id,
          membership.playerId,
          message.botName,
        );
        if (!result.ok || !result.room) {
          sendError(socket, 'ADD_BOT_REJECTED', result.error ?? '无法添加 AI');
          return;
        }
        broadcastRoomUpdated(result.room);
        return;
      }

      case 'room:remove_bot': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const result = roomManager.removeBot(
          membership.room.id,
          membership.playerId,
          message.playerId,
        );
        if (!result.ok || !result.room) {
          sendError(socket, 'REMOVE_BOT_REJECTED', result.error ?? '无法移除 AI');
          return;
        }
        broadcastRoomUpdated(result.room);
        return;
      }

      case 'room:set_ready': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const result = roomManager.setReady(
          membership.room.id,
          membership.playerId,
          message.ready,
        );
        if (!result.ok || !result.room) {
          sendError(socket, 'READY_REJECTED', result.error ?? '无法修改准备状态');
          return;
        }
        broadcastRoomUpdated(result.room);
        return;
      }

      case 'room:start_select_general': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const result = roomManager.startGeneralSelection(
          membership.room.id,
          membership.playerId,
        );
        if (!result.ok || !result.room) {
          sendError(socket, 'START_SELECTION_REJECTED', result.error ?? '无法开始选将');
          return;
        }
        broadcastRoomUpdated(result.room);
        return;
      }

      case 'room:select_general': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const result = roomManager.selectGeneral(
          membership.room.id,
          membership.playerId,
          message.generalSlug,
        );
        if (!result.ok || !result.room) {
          sendError(socket, 'SELECT_GENERAL_REJECTED', result.error ?? '无法选择武将');
          return;
        }
        broadcastRoomUpdated(result.room);
        if (result.allSelected && result.room.status === 'playing') {
          startMatch(result.room);
        }
        return;
      }

      case 'game:action': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const controller = controllers.get(membership.room.id);
        if (!controller) {
          send(socket, { type: 'game:action_rejected', reason: '对局尚未开始' });
          return;
        }
        const outcome = controller.dispatchHumanAction(membership.playerId, message.action);
        if (!outcome.ok) {
          send(socket, { type: 'game:action_rejected', reason: outcome.error ?? '操作被拒绝' });
        }
        return;
      }

      case 'game:request_sync': {
        const membership = membershipOf(socket, session);
        if (!membership) return;
        const controller = controllers.get(membership.room.id);
        if (controller) {
          controller.syncPlayer(membership.playerId);
          return;
        }
        send(socket, {
          type: 'room:updated',
          room: roomManager.toSnapshot(membership.room, membership.playerId),
        });
        return;
      }

      case 'ping': {
        send(socket, { type: 'pong', ts: message.ts });
        return;
      }

      default: {
        sendError(socket, 'UNSUPPORTED_MESSAGE', `不支持的消息类型：${(message as { type: string }).type}`);
        return;
      }
    }
  }

  // -------------------------------------------------------------------------
  // WebSocket gateway
  // -------------------------------------------------------------------------

  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (socket) => {
    const session: ClientSession = {};
    sessions.set(socket, session);

    socket.on('message', (data) => {
      handleMessage(socket, session, data.toString());
    });

    socket.on('close', () => {
      sessions.delete(socket);
      if (session.detached) return;
      detachPlayer(socket, session);
    });

    socket.on('error', () => {
      // 'close' follows; nothing to do here.
    });
  });

  app.server.on('upgrade', (request, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    } catch {
      pathname = '';
    }
    if (pathname !== WS_PATH) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (websocket) => {
      wss.emit('connection', websocket, request);
    });
  });

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  await app.listen({ port, host });

  const bound = app.server.address();
  const actualPort = typeof bound === 'object' && bound !== null ? bound.port : port;
  const displayHost = host === '0.0.0.0' || host === '::' || host === '0:0:0:0:0:0:0:0'
    ? '127.0.0.1'
    : host;

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      for (const controller of controllers.values()) controller.stop();
      controllers.clear();

      for (const socket of sessions.keys()) {
        const session = sessions.get(socket);
        if (session) session.detached = true;
        try {
          socket.terminate();
        } catch {
          // Already gone.
        }
      }
      sessions.clear();
      roomSockets.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      // Node 18+ undici keeps HTTP keep-alive sockets alive; explicitly drop idle
      // ones so app.close() does not wait for the 10s keep-alive timeout.
      await app.server.closeIdleConnections?.();
      await app.close();
    })();
    return closing;
  };

  return {
    app,
    address: `http://${displayHost}:${actualPort}`,
    close,
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  const resolvedEntry = path.resolve(entry);
  return process.platform === 'win32'
    ? resolvedEntry.toLowerCase() === self.toLowerCase()
    : resolvedEntry === self;
}

if (isMainModule()) {
  createServer()
    .then(({ address }) => {
      console.log(`[u3k-server] listening on ${address}`);
    })
    .catch((error: unknown) => {
      console.error('[u3k-server] failed to start:', errorMessage(error));
      process.exitCode = 1;
    });
}
