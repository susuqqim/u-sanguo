import type { PlayerId } from '@u3k/protocol';

import type { EngineState, PlayerState, TurnTransientState } from './types.js';

/** Player id of a seat, used for ordering while resolving a departed player. */
interface ActiveSeat {
  player: PlayerState;
  seatIndex: number;
}

function activeSeats(state: EngineState): ActiveSeat[] {
  return state.players
    .filter((p) => !p.hasLeftGame)
    .map((p) => ({ player: p, seatIndex: p.seatIndex }))
    .sort((a, b) => a.seatIndex - b.seatIndex);
}

/** All players still in the match, ordered by seat index. */
export function getActivePlayers(state: EngineState): PlayerState[] {
  return activeSeats(state).map((seat) => seat.player);
}

/**
 * Advance `steps` seats from `fromPlayerId` among players still in the match.
 * `ccw` moves to the next higher seat index, `cw` to the next lower seat index.
 * When the starting player has already left, movement starts from their former
 * seat position so the nearest player in the current direction is chosen.
 */
export function getNextPlayerId(
  state: EngineState,
  fromPlayerId: PlayerId,
  steps = 1,
): PlayerId {
  const seats = activeSeats(state);
  if (seats.length === 0) return fromPlayerId;
  if (seats.length === 1) return seats[0]!.player.id;

  const delta = state.direction === 'ccw' ? 1 : -1;

  const activeIndex = seats.findIndex((seat) => seat.player.id === fromPlayerId);
  let pos: number;

  if (activeIndex >= 0) {
    pos = activeIndex;
  } else {
    const departing = state.players.find((p) => p.id === fromPlayerId);
    const departingSeat = departing ? departing.seatIndex : seats[0]!.seatIndex;
    // Number of active players seated before the departing player.
    const insertionIndex = seats.filter((seat) => seat.seatIndex < departingSeat).length;
    // Position just *behind* the direction of travel, so the first step lands on
    // the nearest player in that direction.
    pos = insertionIndex - (delta > 0 ? 1 : 0);
  }

  const count = seats.length;
  for (let i = 0; i < steps; i += 1) {
    pos = ((pos + delta) % count + count) % count;
  }

  return seats[pos]!.player.id;
}

/** Clean per-turn transient state (contains no functions, fully JSON serializable). */
export function createFreshTurnState(): TurnTransientState {
  return {
    playedCardCount: 0,
    drewCardCount: 0,
    extraPlaysAllowed: 0,
    skipNextPlayerCount: 0,
    revealedHandsTo: {},
    custom: {},
  };
}

/**
 * Reset all per-turn state: the turn transient record and every player's turn
 * flags (e.g. Zhangliao [Tuxi] hand reveals only last for the current turn).
 */
export function resetTurnTransientState(state: EngineState): void {
  state.turnState = createFreshTurnState();
  for (const player of state.players) {
    player.turnFlags = {};
  }
}

/**
 * Resolve who takes the next turn.
 * 1. `forcedNextPlayerId` wins when that player is still in the match.
 * 2. Otherwise advance 1 + `skipNextPlayerCount` seats in the current direction.
 *    `getNextPlayerId` already skips departed players.
 */
export function computeNextTurnPlayerId(state: EngineState): PlayerId {
  const forced = state.turnState.forcedNextPlayerId;
  if (forced) {
    const target = state.players.find((p) => p.id === forced);
    if (target && !target.hasLeftGame) return forced;
  }

  const steps = 1 + Math.max(0, state.turnState.skipNextPlayerCount);
  return getNextPlayerId(state, state.currentPlayerId, steps);
}

export interface TurnStartPreparation {
  skippedByFlip: boolean;
  needsLightningJudge: boolean;
  doubleResponseActivated: boolean;
}

/**
 * Prepare the start of the current player's turn:
 * - A flipped player loses the turn (flip is cleared) unless they have a
 *   pending Caoren [Jushou] double-response marker, in which case the marker is
 *   consumed and `doubleResponseStage` is armed instead.
 * - A surviving tempo check reports whether the lightning judge must run.
 */
export function prepareTurnStart(state: EngineState): TurnStartPreparation {
  const current = state.players.find((p) => p.id === state.currentPlayerId);
  if (!current) {
    return { skippedByFlip: false, needsLightningJudge: false, doubleResponseActivated: false };
  }

  if (current.isFlipped) {
    current.isFlipped = false;

    if (current.matchFlags['jushouPendingDouble'] === true) {
      delete current.matchFlags['jushouPendingDouble'];
      state.turnState.doubleResponseStage = 1;
      return {
        skippedByFlip: false,
        needsLightningJudge: current.hasLightning,
        doubleResponseActivated: true,
      };
    }

    return { skippedByFlip: true, needsLightningJudge: false, doubleResponseActivated: false };
  }

  return {
    skippedByFlip: false,
    needsLightningJudge: current.hasLightning,
    doubleResponseActivated: false,
  };
}
