import { describe, expect, it } from 'vitest';

import { DEFAULT_RULE_POLICY, GENERAL_CATALOG } from '@u3k/rules-pack';

import { RoomManager } from '../room-manager.js';

const GENERAL_SLUGS = new Set(GENERAL_CATALOG.map((general) => general.slug));

describe('RoomManager.createRoom', () => {
  it('creates a lobby with default config and a host seat', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId, reconnectToken } = manager.createRoom('刘备');

    expect(room.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(room.status).toBe('lobby');
    expect(room.config.mode).toBe('uno');
    expect(room.config.maxPlayers).toBe(4);
    expect(room.config.turnTimeoutSec).toBe(30);
    expect(room.config.policy).toEqual(DEFAULT_RULE_POLICY);
    expect(room.id.startsWith('room_')).toBe(true);
    expect(reconnectToken.length).toBeGreaterThan(0);
    expect(room.reconnectTokens.get(hostPlayerId)).toBe(reconnectToken);

    expect(room.seats).toHaveLength(1);
    expect(room.seats[0]).toMatchObject({
      seatIndex: 0,
      playerId: hostPlayerId,
      name: '刘备',
      isBot: false,
      isHost: true,
      connected: true,
      ready: true,
    });
  });

  it('merges partial config overrides', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('曹操', {
      mode: 'identity_team',
      maxPlayers: 8,
      turnTimeoutSec: 60,
    });

    expect(room.config.mode).toBe('identity_team');
    expect(room.config.maxPlayers).toBe(8);
    expect(room.config.turnTimeoutSec).toBe(60);
    expect(room.config.policy).toEqual(DEFAULT_RULE_POLICY);
  });

  it('falls back to defaults for invalid maxPlayers / timeout', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('孙权', { maxPlayers: 99, turnTimeoutSec: -1 });

    expect(room.config.maxPlayers).toBe(4);
    expect(room.config.turnTimeoutSec).toBe(30);
  });

  it('generates distinct codes even when the rng repeats', () => {
    const values = [...Array<number>(6).fill(0), ...Array<number>(6).fill(0.5)];
    let cursor = 0;
    const manager = new RoomManager(() => values[cursor++] ?? 0.25);

    const first = manager.createRoom('甲').room;
    const second = manager.createRoom('乙').room;

    expect(first.code).toBe('AAAAAA');
    expect(second.code).not.toBe(first.code);
  });
});

describe('RoomManager join / reconnect', () => {
  it('joins a lobby and appends a seat', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('刘备');

    const result = manager.joinRoom(room.code.toLowerCase(), '关羽');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reconnected).toBe(false);
    expect(result.playerId).not.toBe('');
    expect(result.room.seats).toHaveLength(2);
    expect(result.room.seats[1]).toMatchObject({
      seatIndex: 1,
      name: '关羽',
      isBot: false,
      isHost: false,
      connected: true,
      ready: false,
    });
    expect(result.room.reconnectTokens.get(result.playerId)).toBe(result.reconnectToken);
  });

  it('rejects unknown room codes', () => {
    const manager = new RoomManager();
    const result = manager.joinRoom('NOPE00', '张飞');

    expect(result).toEqual({
      ok: false,
      code: 'ROOM_NOT_FOUND',
      message: expect.any(String),
    });
  });

  it('rejects joins once the room is full', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('刘备', { maxPlayers: 2 });
    manager.joinRoom(room.code, '关羽');

    const result = manager.joinRoom(room.code, '张飞');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('ROOM_FULL');
  });

  it('rejects joins outside the lobby', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    manager.setReady(room.id, second.playerId, true);
    manager.startGeneralSelection(room.id, hostPlayerId);

    const result = manager.joinRoom(room.code, '张飞');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('ROOM_NOT_JOINABLE');
  });

  it('rejects an invalid reconnect token', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('刘备');

    const result = manager.joinRoom(room.code, '刘备', 'bogus-token');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('INVALID_RECONNECT_TOKEN');
  });

  it('reconnects a dropped player into the same seat with the same token', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    manager.addBot(room.id, hostPlayerId);
    manager.setReady(room.id, second.playerId, true);
    expect(manager.startGeneralSelection(room.id, hostPlayerId).ok).toBe(true);

    manager.selectGeneral(room.id, hostPlayerId, room.seats[0]!.offeredGenerals![0]!);
    manager.selectGeneral(room.id, second.playerId, second.room.seats[1]!.offeredGenerals![0]!);
    expect(room.status).toBe('playing');

    const left = manager.leaveRoom(room.id, second.playerId);
    expect(left.room).not.toBeNull();
    expect(room.seats.find((seat) => seat.playerId === second.playerId)?.connected).toBe(false);

    const reconnected = manager.joinRoom(room.code, '关羽', second.reconnectToken);
    expect(reconnected.ok).toBe(true);
    if (!reconnected.ok) return;
    expect(reconnected.reconnected).toBe(true);
    expect(reconnected.playerId).toBe(second.playerId);
    expect(reconnected.reconnectToken).toBe(second.reconnectToken);
    expect(room.seats.find((seat) => seat.playerId === second.playerId)?.connected).toBe(true);
  });
});

describe('RoomManager.leaveRoom', () => {
  it('removes a lobby seat and promotes the next human when the host leaves', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    const third = manager.joinRoom(room.code, '张飞');
    expect(second.ok && third.ok).toBe(true);
    if (!second.ok || !third.ok) return;

    const result = manager.leaveRoom(room.id, hostPlayerId);

    expect(result.room).toBe(room);
    expect(result.hostChangedTo).toBe(second.playerId);
    expect(room.seats.map((seat) => seat.playerId)).toEqual([
      second.playerId,
      third.playerId,
    ]);
    expect(room.seats.find((seat) => seat.playerId === second.playerId)?.isHost).toBe(true);
    expect(room.reconnectTokens.has(hostPlayerId)).toBe(false);
  });

  it('promotes the next human after the host by seat order, wrapping to the first', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;
    const third = manager.joinRoom(room.code, '张飞');
    if (!third.ok) return;

    // Host is seat 0; seat 1 then seat 2 should succeed in order.
    expect(manager.leaveRoom(room.id, hostPlayerId).hostChangedTo).toBe(second.playerId);
    expect(manager.leaveRoom(room.id, second.playerId).hostChangedTo).toBe(third.playerId);
  });

  it('destroys the room when the last human leaves the lobby', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const { id, code } = room;
    manager.addBot(id, hostPlayerId);

    const result = manager.leaveRoom(id, hostPlayerId);

    expect(result.room).toBeNull();
    expect(manager.getRoomById(id)).toBeUndefined();
    expect(manager.getRoomByCode(code)).toBeUndefined();
    expect(manager.listPublicRooms()).toHaveLength(0);
  });

  it('keeps the seat but marks the player disconnected during a match', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;

    manager.setReady(room.id, second.playerId, true);
    manager.startGeneralSelection(room.id, hostPlayerId);
    manager.selectGeneral(room.id, hostPlayerId, room.seats[0]!.offeredGenerals![0]!);
    manager.selectGeneral(room.id, second.playerId, second.room.seats[1]!.offeredGenerals![0]!);

    const result = manager.leaveRoom(room.id, second.playerId);

    expect(result.room).toBe(room);
    expect(result.hostChangedTo).toBeUndefined();
    expect(room.seats).toHaveLength(2);
    expect(room.status).toBe('playing');
    expect(room.seats.find((seat) => seat.playerId === second.playerId)?.connected).toBe(false);
    expect(room.reconnectTokens.has(second.playerId)).toBe(true);
  });

  it('returns null for unknown rooms or players', () => {
    const manager = new RoomManager();
    expect(manager.leaveRoom('missing', 'p1')).toEqual({ room: null });

    const { room, hostPlayerId } = manager.createRoom('刘备');
    expect(manager.leaveRoom(room.id, 'not-a-member')).toEqual({ room: null });
    expect(room.seats[0]!.playerId).toBe(hostPlayerId);
  });

  it('cancels general selection when a seat leaves during selection', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;

    manager.setReady(room.id, second.playerId, true);
    manager.startGeneralSelection(room.id, hostPlayerId);
    expect(room.status).toBe('selecting_general');

    manager.leaveRoom(room.id, second.playerId);

    expect(room.status).toBe('lobby');
    expect(room.seats[0]!.offeredGenerals).toBeUndefined();
    expect(room.seats[0]!.selectedGeneral).toBeUndefined();
    expect(room.seats[0]!.ready).toBe(true); // host stays ready
  });
});

describe('RoomManager.updateConfig', () => {
  it('lets the host update the config in the lobby', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');

    const result = manager.updateConfig(room.id, hostPlayerId, {
      mode: 'identity_team',
      maxPlayers: 6,
      turnTimeoutSec: 45,
    });

    expect(result.ok).toBe(true);
    expect(room.config.mode).toBe('identity_team');
    expect(room.config.maxPlayers).toBe(6);
    expect(room.config.turnTimeoutSec).toBe(45);
  });

  it('rejects non-host actors and non-lobby rooms', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;

    const denied = manager.updateConfig(room.id, second.playerId, { mode: 'identity_team' });
    expect(denied.ok).toBe(false);
    expect(denied.error).toBeTruthy();

    manager.setReady(room.id, second.playerId, true);
    manager.startGeneralSelection(room.id, hostPlayerId);

    const tooLate = manager.updateConfig(room.id, hostPlayerId, { maxPlayers: 2 });
    expect(tooLate.ok).toBe(false);
    expect(room.config.maxPlayers).toBe(4);
  });

  it('validates maxPlayers range and current occupancy', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    manager.joinRoom(room.code, '关羽');
    manager.joinRoom(room.code, '张飞');

    expect(manager.updateConfig(room.id, hostPlayerId, { maxPlayers: 1 }).ok).toBe(false);
    expect(manager.updateConfig(room.id, hostPlayerId, { maxPlayers: 9 }).ok).toBe(false);
    expect(manager.updateConfig(room.id, hostPlayerId, { maxPlayers: 2.5 }).ok).toBe(false);
    // 3 seats, so 2 is too small.
    expect(manager.updateConfig(room.id, hostPlayerId, { maxPlayers: 2 }).ok).toBe(false);

    expect(manager.updateConfig(room.id, hostPlayerId, { maxPlayers: 3 }).ok).toBe(true);
    expect(room.config.maxPlayers).toBe(3);
  });

  it('rejects invalid timeouts and empty modes', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');

    expect(manager.updateConfig(room.id, hostPlayerId, { turnTimeoutSec: 0 }).ok).toBe(false);
    expect(manager.updateConfig(room.id, hostPlayerId, { mode: '' }).ok).toBe(false);
    expect(room.config.turnTimeoutSec).toBe(30);
    expect(room.config.mode).toBe('uno');
  });
});

describe('RoomManager bots and readiness', () => {
  it('adds and removes bots as host', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');

    const added = manager.addBot(room.id, hostPlayerId, '诸葛亮');
    expect(added.ok).toBe(true);
    expect(added.playerId).toBeDefined();
    if (!added.playerId) return;
    expect(room.seats).toHaveLength(2);
    expect(room.seats[1]).toMatchObject({
      name: '诸葛亮',
      isBot: true,
      isHost: false,
      connected: true,
      ready: true,
    });

    const removed = manager.removeBot(room.id, hostPlayerId, added.playerId);
    expect(removed.ok).toBe(true);
    expect(room.seats).toHaveLength(1);
  });

  it('uses a generated bot name and enforces bot-only removal', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;

    const added = manager.addBot(room.id, hostPlayerId);
    if (!added.playerId) return;
    expect(added.room?.seats.find((seat) => seat.playerId === added.playerId)?.name).toBe('AI 1');

    const removedHuman = manager.removeBot(room.id, hostPlayerId, second.playerId);
    expect(removedHuman.ok).toBe(false);
    expect(removedHuman.error).toBeTruthy();
  });

  it('restricts bot management to the host and the lobby', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;

    expect(manager.addBot(room.id, second.playerId).ok).toBe(false);

    manager.setReady(room.id, second.playerId, true);
    manager.startGeneralSelection(room.id, hostPlayerId);
    expect(manager.addBot(room.id, hostPlayerId).ok).toBe(false);
  });

  it('rejects a bot when the room is full', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备', { maxPlayers: 2 });
    manager.addBot(room.id, hostPlayerId);

    const result = manager.addBot(room.id, hostPlayerId);
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('sets readiness for a human player', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;

    expect(second.room.seats[1]!.ready).toBe(false);
    const result = manager.setReady(room.id, second.playerId, true);
    expect(result.ok).toBe(true);
    expect(room.seats[1]!.ready).toBe(true);

    expect(manager.setReady(room.id, 'not-a-member', true).ok).toBe(false);
  });
});

describe('RoomManager general selection', () => {
  function setupReadyRoom() {
    const manager = new RoomManager(() => 0);
    const created = manager.createRoom('刘备');
    const second = manager.joinRoom(created.room.code, '关羽');
    if (!second.ok) throw new Error('join failed');
    manager.setReady(created.room.id, second.playerId, true);
    return { manager, room: created.room, hostPlayerId: created.hostPlayerId, second };
  }

  it('requires the host, two players and full readiness', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');

    expect(manager.startGeneralSelection(room.id, hostPlayerId).ok).toBe(false); // only one player

    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;

    expect(manager.startGeneralSelection(room.id, second.playerId).ok).toBe(false); // not host
    expect(manager.startGeneralSelection(room.id, hostPlayerId).ok).toBe(false); // not ready

    manager.setReady(room.id, second.playerId, true);
    expect(manager.startGeneralSelection(room.id, hostPlayerId).ok).toBe(true);
    expect(room.status).toBe('selecting_general');
  });

  it('offers three distinct catalog generals per human and auto-picks for bots', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;
    manager.addBot(room.id, hostPlayerId);
    manager.setReady(room.id, second.playerId, true);

    expect(manager.startGeneralSelection(room.id, hostPlayerId).ok).toBe(true);

    const hostSeat = room.seats.find((seat) => seat.playerId === hostPlayerId)!;
    const humanSeat = room.seats.find((seat) => seat.playerId === second.playerId)!;
    const botSeat = room.seats.find((seat) => seat.isBot)!;

    for (const seat of [hostSeat, humanSeat]) {
      expect(seat.offeredGenerals).toHaveLength(3);
      expect(new Set(seat.offeredGenerals!).size).toBe(3);
      for (const slug of seat.offeredGenerals!) {
        expect(GENERAL_SLUGS.has(slug)).toBe(true);
      }
      expect(seat.selectedGeneral).toBeUndefined();
    }

    expect(botSeat.offeredGenerals).toHaveLength(3);
    expect(botSeat.selectedGeneral).toBe(botSeat.offeredGenerals![0]);
    expect(room.status).toBe('selecting_general');
  });

  it('validates general choices and flips to playing when everyone selected', () => {
    const { manager, room, hostPlayerId, second } = setupReadyRoom();

    expect(manager.startGeneralSelection(room.id, hostPlayerId).ok).toBe(true);
    const secondSeat = room.seats.find((seat) => seat.playerId === second.playerId)!;
    const secondOffer = secondSeat.offeredGenerals![0]!;

    const bad = manager.selectGeneral(room.id, second.playerId, 'not-a-general');
    expect(bad.ok).toBe(false);
    expect(bad.allSelected).toBe(false);
    expect(bad.error).toBeTruthy();

    // Can't pick another player's offer.
    const hostSeat = room.seats.find((seat) => seat.playerId === hostPlayerId)!;
    const otherOffer = hostSeat.offeredGenerals!.find(
      (slug) => !secondSeat.offeredGenerals!.includes(slug),
    );
    if (otherOffer) {
      expect(manager.selectGeneral(room.id, second.playerId, otherOffer).ok).toBe(false);
    }

    const picked = manager.selectGeneral(room.id, second.playerId, secondOffer);
    expect(picked.ok).toBe(true);
    expect(picked.allSelected).toBe(false);
    expect(secondSeat.selectedGeneral).toBe(secondOffer);
    expect(room.status).toBe('selecting_general');

    // Duplicate choice is rejected.
    expect(manager.selectGeneral(room.id, second.playerId, secondOffer).ok).toBe(false);

    const hostPicked = manager.selectGeneral(
      room.id,
      hostPlayerId,
      hostSeat.offeredGenerals![0]!,
    );
    expect(hostPicked.ok).toBe(true);
    expect(hostPicked.allSelected).toBe(true);
    expect(room.status).toBe('playing');
  });

  it('rejects selections from bots and outside the selection phase', () => {
    const manager = new RoomManager();
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const added = manager.addBot(room.id, hostPlayerId);
    if (!added.playerId) return;
    manager.setReady(room.id, added.playerId, true);

    expect(manager.selectGeneral(room.id, hostPlayerId, 'caocao').ok).toBe(false); // lobby

    manager.startGeneralSelection(room.id, hostPlayerId);
    expect(manager.selectGeneral(room.id, added.playerId, 'caocao').ok).toBe(false); // bot
  });
});

describe('RoomManager snapshots and lookup', () => {
  it('hides offered generals from everyone except the owner', () => {
    const manager = new RoomManager(() => 0);
    const { room, hostPlayerId } = manager.createRoom('刘备');
    const second = manager.joinRoom(room.code, '关羽');
    if (!second.ok) return;
    manager.setReady(room.id, second.playerId, true);
    manager.startGeneralSelection(room.id, hostPlayerId);

    const anonymous = manager.toSnapshot(room);
    const hostView = manager.toSnapshot(room, hostPlayerId);
    const otherView = manager.toSnapshot(room, second.playerId);

    expect(anonymous.seats.every((seat) => seat.offeredGenerals === undefined)).toBe(true);
    expect(
      otherView.seats.find((seat) => seat.playerId === hostPlayerId)?.offeredGenerals,
    ).toBeUndefined();
    expect(
      otherView.seats.find((seat) => seat.playerId === second.playerId)?.offeredGenerals,
    ).toHaveLength(3);
    expect(
      hostView.seats.find((seat) => seat.playerId === hostPlayerId)?.offeredGenerals,
    ).toHaveLength(3);
    expect(
      hostView.seats.find((seat) => seat.playerId === second.playerId)?.offeredGenerals,
    ).toBeUndefined();
  });

  it('returns independent copies so snapshots cannot mutate room state', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('刘备');
    const snapshot = manager.toSnapshot(room);

    snapshot.seats[0]!.name = 'HACKED';
    snapshot.config.maxPlayers = 99;

    expect(room.seats[0]!.name).toBe('刘备');
    expect(room.config.maxPlayers).toBe(4);
  });

  it('sorts seats by seat index and lists public rooms', () => {
    const manager = new RoomManager();
    const first = manager.createRoom('刘备');
    const second = manager.createRoom('曹操');
    const joiner = manager.joinRoom(first.room.code, '关羽');
    if (!joiner.ok) return;

    const snapshot = manager.toSnapshot(first.room);
    expect(snapshot.seats.map((seat) => seat.seatIndex)).toEqual([0, 1]);
    expect(snapshot.code).toBe(first.room.code);
    expect(snapshot.roomId).toBe(first.room.id);

    const rooms = manager.listPublicRooms();
    expect(rooms).toHaveLength(2);
    expect(rooms.map((room) => room.roomId)).toEqual(
      expect.arrayContaining([first.room.id, second.room.id]),
    );
  });

  it('finds rooms by id and by case-insensitive code', () => {
    const manager = new RoomManager();
    const { room } = manager.createRoom('刘备');

    expect(manager.getRoomById(room.id)).toBe(room);
    expect(manager.getRoomByCode(room.code.toLowerCase())).toBe(room);
    expect(manager.getRoomByCode(`  ${room.code}  `)).toBe(room);
    expect(manager.getRoomByCode('')).toBeUndefined();
    expect(manager.getRoomByCode('ZZZZZZ')).toBeUndefined();
  });
});
