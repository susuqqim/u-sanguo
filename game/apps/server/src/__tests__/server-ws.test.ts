import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import type {
  ClientToServerMessage,
  MaskedStateView,
  PlayerId,
  ServerToClientMessage,
} from '@u3k/protocol';

import { createServer, type ServerHandle } from '../index.js';

const MESSAGE_TIMEOUT_MS = 8_000;
const DISCONNECT_TIMEOUT_MS = 6_000;

type ServerMessage = ServerToClientMessage;
type MessageOf<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

interface Waiter {
  predicate: (message: ServerMessage) => boolean;
  resolve: (message: ServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Minimal real-socket client with a message backlog so no frame is ever lost. */
class TestClient {
  readonly ws: WebSocket;
  private readonly backlog: ServerMessage[] = [];
  private readonly waiters: Waiter[] = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(data.toString()) as ServerMessage;
      } catch {
        return;
      }
      const index = this.waiters.findIndex((waiter) => waiter.predicate(message));
      if (index >= 0) {
        const [waiter] = this.waiters.splice(index, 1);
        if (!waiter) return;
        clearTimeout(waiter.timer);
        waiter.resolve(message);
        return;
      }
      this.backlog.push(message);
    });
    // A dead peer must never surface as an unhandled error in the test runner.
    this.ws.on('error', () => undefined);
  }

  async ready(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', (error) => reject(error));
    });
  }

  send(message: ClientToServerMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  waitFor(
    predicate: (message: ServerMessage) => boolean,
    timeoutMs = MESSAGE_TIMEOUT_MS,
  ): Promise<ServerMessage> {
    const index = this.backlog.findIndex(predicate);
    if (index >= 0) {
      const [message] = this.backlog.splice(index, 1);
      return Promise.resolve(message!);
    }

    return new Promise<ServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = this.waiters.findIndex((waiter) => waiter.timer === timer);
        if (at >= 0) this.waiters.splice(at, 1);
        const seen = this.backlog.map((message) => message.type).join(', ');
        reject(new Error(`timed out waiting for a matching message (seen: ${seen || 'none'})`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  close(): void {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('client closed'));
    }
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
  }
}

async function nextMessage<T extends ServerMessage['type']>(
  client: TestClient,
  type: T,
  predicate: (message: MessageOf<T>) => boolean = () => true,
  timeoutMs = MESSAGE_TIMEOUT_MS,
): Promise<MessageOf<T>> {
  const message = await client.waitFor(
    (candidate) => candidate.type === type && predicate(candidate as MessageOf<T>),
    timeoutMs,
  );
  return message as MessageOf<T>;
}

/** Hard anti-cheat assertion: only the viewer's own hand may ever be included. */
function expectMaskedOpponents(view: MaskedStateView, selfId: PlayerId): void {
  expect(view.viewerId).toBe(selfId);
  for (const player of view.players) {
    if (player.id === selfId) {
      expect(Array.isArray(player.visibleHand)).toBe(true);
      continue;
    }
    expect(player.visibleHand).toBeUndefined();
    expect(Number.isInteger(player.handCount)).toBe(true);
    expect(player.handCount).toBeGreaterThanOrEqual(0);
  }
}

describe('server websocket integration', () => {
  let handle: ServerHandle;
  let httpBase: string;
  let wsUrl: string;

  beforeAll(async () => {
    handle = await createServer({ port: 0, botDelayMs: 10 });
    httpBase = handle.address;
    wsUrl = `${handle.address.replace(/^http/, 'ws')}/ws`;
  });

  afterAll(async () => {
    await handle.close();
  });

  it(
    'runs create → join → bots → selection → masked play → reconnect end to end',
    async () => {
      // ---- HTTP surface ---------------------------------------------------
      const health = await fetch(`${httpBase}/api/health`);
      expect(health.status).toBe(200);
      const healthBody = (await health.json()) as { status?: string; ok?: boolean };
      expect(healthBody.status).toBe('ok');
      expect(healthBody.ok).toBe(true);

      const roomsBefore = await fetch(`${httpBase}/api/rooms`);
      expect(roomsBefore.status).toBe(200);
      const roomsBeforeBody = (await roomsBefore.json()) as { rooms: unknown[] };
      expect(Array.isArray(roomsBeforeBody.rooms)).toBe(true);

      const host = new TestClient(wsUrl);
      const guest = new TestClient(wsUrl);
      let guestReconnect: TestClient | undefined;

      try {
        await Promise.all([host.ready(), guest.ready()]);

        // ---- create ------------------------------------------------------
        host.send({ type: 'room:create', playerName: '刘备' });
        const hostJoined = await nextMessage(host, 'room:joined');
        const roomCode = hostJoined.room.code;
        const hostId = hostJoined.selfPlayerId;
        expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
        expect(hostJoined.room.status).toBe('lobby');
        expect(hostJoined.reconnectToken.length).toBeGreaterThan(0);

        const roomsAfter = await fetch(`${httpBase}/api/rooms`);
        const roomsAfterBody = (await roomsAfter.json()) as {
          rooms: Array<{ code: string }>;
          count: number;
        };
        expect(roomsAfterBody.rooms.some((room) => room.code === roomCode)).toBe(true);

        // ---- join --------------------------------------------------------
        guest.send({ type: 'room:join', code: roomCode, playerName: '关羽' });
        const guestJoined = await nextMessage(guest, 'room:joined');
        const guestId = guestJoined.selfPlayerId;
        const guestToken = guestJoined.reconnectToken;
        expect(guestId).not.toBe(hostId);
        expect(guestReconnect).toBeUndefined();

        const hostSeesJoin = await nextMessage(
          host,
          'room:updated',
          (message) => message.room.seats.length === 2,
        );
        expect(hostSeesJoin.room.seats.map((seat) => seat.playerId).sort()).toEqual(
          [hostId, guestId].sort(),
        );

        // ---- two AI seats ------------------------------------------------
        host.send({ type: 'room:add_bot', botName: 'AI 甲' });
        const withOneBot = await nextMessage(
          host,
          'room:updated',
          (message) => message.room.seats.length === 3,
        );
        expect(withOneBot.room.seats.filter((seat) => seat.isBot)).toHaveLength(1);
        expect(withOneBot.room.seats.filter((seat) => seat.isBot)[0]?.ready).toBe(true);

        host.send({ type: 'room:add_bot', botName: 'AI 乙' });
        const withTwoBots = await nextMessage(
          host,
          'room:updated',
          (message) => message.room.seats.length === 4,
        );
        expect(withTwoBots.room.seats.filter((seat) => seat.isBot)).toHaveLength(2);

        // ---- ready -------------------------------------------------------
        guest.send({ type: 'room:set_ready', ready: true });
        const guestReady = await nextMessage(
          guest,
          'room:updated',
          (message) =>
            message.room.seats.find((seat) => seat.playerId === guestId)?.ready === true,
        );
        expect(guestReady.room.seats.every((seat) => seat.ready)).toBe(true);

        // ---- general selection ------------------------------------------
        host.send({ type: 'room:start_select_general' });
        const hostSelecting = await nextMessage(
          host,
          'room:updated',
          (message) => message.room.status === 'selecting_general',
        );
        const guestSelecting = await nextMessage(
          guest,
          'room:updated',
          (message) => message.room.status === 'selecting_general',
        );

        const hostOffers = hostSelecting.room.seats.find((seat) => seat.playerId === hostId)
          ?.offeredGenerals;
        const guestOffers = guestSelecting.room.seats.find((seat) => seat.playerId === guestId)
          ?.offeredGenerals;
        expect(hostOffers).toHaveLength(3);
        expect(guestOffers).toHaveLength(3);
        // Offer lists stay private: each player only sees their own.
        expect(
          hostSelecting.room.seats.find((seat) => seat.playerId === guestId)?.offeredGenerals,
        ).toBeUndefined();
        expect(
          guestSelecting.room.seats.find((seat) => seat.playerId === hostId)?.offeredGenerals,
        ).toBeUndefined();

        host.send({
          type: 'room:select_general',
          generalSlug: hostOffers![0]!,
        });
        guest.send({
          type: 'room:select_general',
          generalSlug: guestOffers![0]!,
        });

        // ---- first masked state -----------------------------------------
        const [hostStateMessage, guestStateMessage] = await Promise.all([
          nextMessage(host, 'game:state_sync', (message) => message.state.phase === 'playing'),
          nextMessage(guest, 'game:state_sync', (message) => message.state.phase === 'playing'),
        ]);

        expectMaskedOpponents(hostStateMessage.state, hostId);
        expectMaskedOpponents(guestStateMessage.state, guestId);
        expect(hostStateMessage.state.players).toHaveLength(4);
        expect(guestStateMessage.state.players).toHaveLength(4);

        // Only the acting player's prompt is ever exposed.
        if (guestStateMessage.state.pendingPrompt) {
          expect(guestStateMessage.state.pendingPrompt.playerId).toBe(guestId);
        }

        // ---- human action (play or draw) --------------------------------
        let hostView = hostStateMessage.state;
        if (!hostView.pendingPrompt || hostView.pendingPrompt.playerId !== hostId) {
          const message = await nextMessage(
            host,
            'game:state_sync',
            (candidate) =>
              candidate.state.viewerId === hostId &&
              candidate.state.pendingPrompt?.playerId === hostId,
          );
          hostView = message.state;
        }

        const hostPrompt = hostView.pendingPrompt;
        expect(hostPrompt).not.toBeNull();
        expect(hostPrompt!.kind).toBe('TURN_ACTION');
        const promptId = hostPrompt!.id;
        const selfBefore = hostView.players.find((player) => player.id === hostId)!;
        const playable = hostPrompt!.kind === 'TURN_ACTION' ? hostPrompt!.playableCardUids : [];
        const playedCardUid = playable[0];

        if (playedCardUid !== undefined) {
          host.send({
            type: 'game:action',
            action: {
              type: 'PLAY_CARD',
              playerId: hostId,
              cardUid: playedCardUid,
              promptId,
            },
          });
        } else {
          host.send({
            type: 'game:action',
            action: { type: 'DRAW_CARD', playerId: hostId, promptId },
          });
        }

        const afterAction = await nextMessage(
          host,
          'game:state_sync',
          (candidate) =>
            candidate.state.viewerId === hostId &&
            (candidate.state.pendingPrompt?.id !== promptId ||
              candidate.state.winner !== null),
        );
        expectMaskedOpponents(afterAction.state, hostId);
        const selfAfter = afterAction.state.players.find((player) => player.id === hostId)!;
        if (playedCardUid !== undefined) {
          // The played card left the hand; nothing about it is echoed to opponents.
          expect(
            selfAfter.visibleHand?.some((card) => card.uid === playedCardUid) ?? false,
          ).toBe(false);
        } else {
          expect(selfAfter.handCount).toBe(selfBefore.handCount + 1);
        }

        // ---- disconnect + reconnect -------------------------------------
        guest.close();
        const disconnected = await nextMessage(
          host,
          'game:state_sync',
          (candidate) =>
            candidate.state.players.find((player) => player.id === guestId)?.connected === false,
          DISCONNECT_TIMEOUT_MS,
        );
        expectMaskedOpponents(disconnected.state, hostId);

        const reconnectClient = new TestClient(wsUrl);
        guestReconnect = reconnectClient;
        await reconnectClient.ready();
        reconnectClient.send({
          type: 'room:join',
          code: roomCode,
          playerName: '关羽',
          reconnectToken: guestToken,
        });

        const rejoined = await nextMessage(reconnectClient, 'room:joined');
        expect(rejoined.selfPlayerId).toBe(guestId);
        expect(rejoined.reconnectToken).toBe(guestToken);
        expect(
          rejoined.room.seats.find((seat) => seat.playerId === guestId)?.connected,
        ).toBe(true);

        const resynced = await nextMessage(reconnectClient, 'game:state_sync');
        expectMaskedOpponents(resynced.state, guestId);
        expect(
          resynced.state.players.find((player) => player.id === guestId)?.connected,
        ).toBe(true);
      } finally {
        guestReconnect?.close();
        guest.close();
        host.close();
      }
    },
    20_000,
  );

  it(
    'hands a human prompt over to the bot once turnTimeoutSec expires',
    async () => {
      const host = new TestClient(wsUrl);
      try {
        await host.ready();
        host.send({
          type: 'room:create',
          playerName: '孙尚香',
          config: { turnTimeoutSec: 2 },
        });
        const joined = await nextMessage(host, 'room:joined');
        expect(joined.room.config.turnTimeoutSec).toBe(2);

        host.send({ type: 'room:add_bot', botName: '托管 AI' });
        await nextMessage(
          host,
          'room:updated',
          (message) => message.room.seats.length === 2,
        );

        host.send({ type: 'room:start_select_general' });
        const selecting = await nextMessage(
          host,
          'room:updated',
          (message) => message.room.status === 'selecting_general',
        );
        const offers = selecting.room.seats.find(
          (seat) => seat.playerId === joined.selfPlayerId,
        )?.offeredGenerals;
        expect(offers).toHaveLength(3);
        host.send({ type: 'room:select_general', generalSlug: offers![0]! });

        const first = await nextMessage(
          host,
          'game:state_sync',
          (message) => message.state.phase === 'playing',
        );
        const firstPromptId = first.state.pendingPrompt?.id;
        expect(firstPromptId).toBeDefined();

        // No client action is sent: the controller must take over after the timeout.
        const advanced = await nextMessage(
          host,
          'game:state_sync',
          (message) =>
            message.state.pendingPrompt?.id !== firstPromptId ||
            message.state.winner !== null,
          10_000,
        );
        expect(advanced.state.viewerId).toBe(joined.selfPlayerId);
      } finally {
        host.close();
      }
    },
    15_000,
  );
});
