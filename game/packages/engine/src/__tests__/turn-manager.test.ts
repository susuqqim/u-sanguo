import { describe, expect, it } from 'vitest';

import type { PlayerId, RulePolicy } from '@u3k/protocol';

import type { EngineState, PlayerState } from '../types.js';
import {
  computeNextTurnPlayerId,
  createFreshTurnState,
  getActivePlayers,
  getNextPlayerId,
  prepareTurnStart,
  resetTurnTransientState,
} from '../turn-manager.js';

function makePolicy(overrides: Partial<RulePolicy> = {}): RulePolicy {
  return {
    presetName: 'official_balanced',
    initialBaseCardPolicy: 'redraw_until_normal_mono',
    nonColorWildBasePolicy: 'keep_previous_base',
    wuxieCanCounterWuxie: true,
    wuxieScope: 'trick_affecting_self',
    duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
    xueyiOverflowPolicy: 'discard_to_cap_immediately',
    jijiuTiming: 'own_turn_action',
    yijiOddSplitPolicy: 'balanced_diff_at_most_1',
    jinjiuAppliesInDuel: false,
    unoPreventWinWindow: 'reactive_chain_only',
    wuxieBouncesLastTrick: false,
    weimuMatchMode: 'effective',
    ...overrides,
  };
}

function makePlayer(
  id: PlayerId,
  seatIndex: number,
  overrides: Partial<PlayerState> = {},
): PlayerState {
  return {
    id,
    name: id,
    seatIndex,
    isBot: false,
    connected: true,
    general: null,
    hand: [],
    isChained: false,
    isFlipped: false,
    hasLightning: false,
    hasLeftGame: false,
    wushuangDeclared: false,
    wushuangVulnerable: false,
    wushuangMissedLastCycle: false,
    markers: {},
    usedLimitedSkills: [],
    lostSkills: [],
    identityRevealed: false,
    turnFlags: {},
    matchFlags: {},
    ...overrides,
  };
}

function makeState(overrides: Partial<EngineState> = {}): EngineState {
  return {
    matchId: 'm1',
    seed: 1,
    rngState: 1,
    mode: 'uno',
    policy: makePolicy(),
    phase: 'playing',
    turnNumber: 1,
    direction: 'ccw',
    currentPlayerId: 'p1',
    turnPhase: 'TURN_START',
    deck: [],
    discardPile: [],
    baseCard: { card: null, effectiveColor: null, matchContent: false },
    challenge: null,
    players: [
      makePlayer('p1', 0),
      makePlayer('p2', 1),
      makePlayer('p3', 2),
      makePlayer('p4', 3),
    ],
    turnState: createFreshTurnState(),
    stack: [],
    pendingPrompt: null,
    pendingContinuation: null,
    logs: [],
    winner: null,
    nextEventSeq: 0,
    nextPromptSeq: 0,
    nextLogSeq: 0,
    ...overrides,
  };
}

describe('getActivePlayers', () => {
  it('returns players still in the match in seat order', () => {
    const state = makeState({
      players: [
        makePlayer('p3', 2),
        makePlayer('p1', 0),
        makePlayer('p4', 3, { hasLeftGame: true }),
        makePlayer('p2', 1),
      ],
    });

    expect(getActivePlayers(state).map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('getNextPlayerId', () => {
  it('advances counter-clockwise (higher seat index) with wrapping', () => {
    const state = makeState({ direction: 'ccw' });

    expect(getNextPlayerId(state, 'p1')).toBe('p2');
    expect(getNextPlayerId(state, 'p2')).toBe('p3');
    expect(getNextPlayerId(state, 'p4')).toBe('p1');
    expect(getNextPlayerId(state, 'p1', 2)).toBe('p3');
    expect(getNextPlayerId(state, 'p1', 4)).toBe('p1');
  });

  it('advances clockwise (lower seat index) with wrapping', () => {
    const state = makeState({ direction: 'cw' });

    expect(getNextPlayerId(state, 'p1')).toBe('p4');
    expect(getNextPlayerId(state, 'p3')).toBe('p2');
    expect(getNextPlayerId(state, 'p1', 3)).toBe('p2');
  });

  it('skips departed players', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0),
        makePlayer('p2', 1, { hasLeftGame: true }),
        makePlayer('p3', 2),
        makePlayer('p4', 3),
      ],
    });

    expect(getNextPlayerId(state, 'p1')).toBe('p3');
    expect(getNextPlayerId(state, 'p3')).toBe('p4');
  });

  it('resolves the nearest player in the direction of travel when the source has left', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0),
        makePlayer('p2', 1, { hasLeftGame: true }),
        makePlayer('p3', 2),
        makePlayer('p4', 3),
      ],
      direction: 'ccw',
    });

    expect(getNextPlayerId(state, 'p2')).toBe('p3');
    expect(getNextPlayerId(state, 'p2', 2)).toBe('p4');

    const clockwise = { ...state, direction: 'cw' as const };
    expect(getNextPlayerId(clockwise, 'p2')).toBe('p1');
  });

  it('returns the sole remaining player', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hasLeftGame: true }),
        makePlayer('p2', 1),
        makePlayer('p3', 2, { hasLeftGame: true }),
      ],
    });

    expect(getNextPlayerId(state, 'p1')).toBe('p2');
    expect(getNextPlayerId(state, 'p2', 5)).toBe('p2');
  });
});

describe('createFreshTurnState / resetTurnTransientState', () => {
  it('creates a clean per-turn record', () => {
    expect(createFreshTurnState()).toEqual({
      playedCardCount: 0,
      drewCardCount: 0,
      extraPlaysAllowed: 0,
      skipNextPlayerCount: 0,
      revealedHandsTo: {},
      custom: {},
    });
    expect(Object.keys(createFreshTurnState())).not.toContain('doubleResponseStage');
  });

  it('clears the turn transient state and every player turn flag', () => {
    const state = makeState({
      turnState: {
        playedCardCount: 3,
        drewCardCount: 2,
        extraPlaysAllowed: 1,
        skipNextPlayerCount: 2,
        doubleResponseStage: 1,
        forcedNextPlayerId: 'p3',
        lastPlayedCardSlug: 'sha',
        revealedHandsTo: { p1: ['p2'] },
        custom: { foo: 'bar' },
      },
      players: [
        makePlayer('p1', 0, { turnFlags: { tuxiRevealed: true } }),
        makePlayer('p2', 1, { turnFlags: { something: 1 } }),
      ],
    });

    resetTurnTransientState(state);

    expect(state.turnState).toEqual(createFreshTurnState());
    expect(state.players[0]!.turnFlags).toEqual({});
    expect(state.players[1]!.turnFlags).toEqual({});
    // match-long flags are untouched
    expect(() => JSON.stringify(state)).not.toThrow();
  });
});

describe('computeNextTurnPlayerId', () => {
  it('advances one seat by default', () => {
    const state = makeState({ direction: 'ccw', currentPlayerId: 'p1' });
    expect(computeNextTurnPlayerId(state)).toBe('p2');
  });

  it('honors skipNextPlayerCount (Le Bu Si Shu)', () => {
    const state = makeState({ direction: 'ccw', currentPlayerId: 'p1' });
    state.turnState.skipNextPlayerCount = 1;
    expect(computeNextTurnPlayerId(state)).toBe('p3');

    state.turnState.skipNextPlayerCount = 2;
    expect(computeNextTurnPlayerId(state)).toBe('p4');
  });

  it('adds skip counts from multiple stacked effects', () => {
    const state = makeState({ direction: 'ccw', currentPlayerId: 'p2' });
    state.turnState.skipNextPlayerCount = 3;
    expect(computeNextTurnPlayerId(state)).toBe('p2');
  });

  it('prefers forcedNextPlayerId while that player is active', () => {
    const state = makeState({ direction: 'ccw', currentPlayerId: 'p1' });
    state.turnState.forcedNextPlayerId = 'p4';
    expect(computeNextTurnPlayerId(state)).toBe('p4');
  });

  it('ignores forcedNextPlayerId when that player has left', () => {
    const state = makeState({
      direction: 'ccw',
      currentPlayerId: 'p1',
      players: [
        makePlayer('p1', 0),
        makePlayer('p2', 1),
        makePlayer('p3', 2),
        makePlayer('p4', 3, { hasLeftGame: true }),
      ],
    });
    state.turnState.forcedNextPlayerId = 'p4';
    expect(computeNextTurnPlayerId(state)).toBe('p2');
  });
});

describe('prepareTurnStart', () => {
  it('reports lightning for a normal player and does not skip', () => {
    const state = makeState({
      currentPlayerId: 'p1',
      players: [makePlayer('p1', 0, { hasLightning: true }), makePlayer('p2', 1)],
    });

    expect(prepareTurnStart(state)).toEqual({
      skippedByFlip: false,
      needsLightningJudge: true,
      doubleResponseActivated: false,
    });
    expect(state.players[0]!.isFlipped).toBe(false);
  });

  it('skips an ordinarily flipped player and clears the flip', () => {
    const state = makeState({
      currentPlayerId: 'p1',
      players: [
        makePlayer('p1', 0, { isFlipped: true, hasLightning: true }),
        makePlayer('p2', 1),
      ],
    });

    expect(prepareTurnStart(state)).toEqual({
      skippedByFlip: true,
      needsLightningJudge: false,
      doubleResponseActivated: false,
    });
    expect(state.players[0]!.isFlipped).toBe(false);
    expect(state.turnState.doubleResponseStage).toBeUndefined();
  });

  it('arms Caoren Jushou double response after its flip recovery', () => {
    const state = makeState({
      currentPlayerId: 'p1',
      players: [
        makePlayer('p1', 0, {
          isFlipped: true,
          hasLightning: true,
          matchFlags: { jushouPendingDouble: true, otherFlag: 'keep' },
        }),
        makePlayer('p2', 1),
      ],
    });

    expect(prepareTurnStart(state)).toEqual({
      skippedByFlip: false,
      needsLightningJudge: true,
      doubleResponseActivated: true,
    });
    expect(state.players[0]!.isFlipped).toBe(false);
    expect(state.turnState.doubleResponseStage).toBe(1);
    expect(state.players[0]!.matchFlags).toEqual({ otherFlag: 'keep' });
  });

  it('does not arm double response when the marker is false', () => {
    const state = makeState({
      currentPlayerId: 'p1',
      players: [
        makePlayer('p1', 0, { isFlipped: true, matchFlags: { jushouPendingDouble: false } }),
        makePlayer('p2', 1),
      ],
    });

    expect(prepareTurnStart(state).doubleResponseActivated).toBe(false);
    expect(state.players[0]!.matchFlags['jushouPendingDouble']).toBe(false);
  });

  it('is tolerant of a missing current player and keeps state serializable', () => {
    const state = makeState({ currentPlayerId: 'ghost' });

    expect(prepareTurnStart(state)).toEqual({
      skippedByFlip: false,
      needsLightningJudge: false,
      doubleResponseActivated: false,
    });
    expect(() => JSON.stringify(state)).not.toThrow();
  });
});
