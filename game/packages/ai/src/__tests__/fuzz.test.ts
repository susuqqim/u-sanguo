import { describe, expect, it } from 'vitest';

import type { ClientAction } from '@u3k/protocol';
import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  projectStateForPlayer,
  type EngineRegistry,
  type EngineState,
} from '@u3k/engine';
import { BASE_U3K_RULE_PACK } from '@u3k/rules-pack';

import { chooseBotAction } from '../bot-agent.js';

const GAMES = 50;
const MAX_STEPS = 600;
const PLAYER_IDS = ['p1', 'p2', 'p3', 'p4'] as const;

interface IllegalActionRecord {
  seed: number;
  step: number;
  promptKind: string | null;
  action: ClientAction | null;
  error: string;
}

interface GameRecord {
  seed: number;
  steps: number;
  finished: boolean;
  winnerIds: string[];
  /** Set when the harness could not make progress. */
  stalledAt: string | null;
}

function createRegistry(): EngineRegistry {
  return composeRulePacks([BASE_U3K_RULE_PACK]);
}

function createGame(registry: EngineRegistry, seed: number): EngineState {
  return createMatchState(registry, {
    matchId: `ai-fuzz-${seed}`,
    seed,
    mode: 'uno',
    players: PLAYER_IDS.map((id, index) => ({
      id,
      name: `Bot ${index + 1}`,
      isBot: true,
      generalSlug: undefined,
    })),
  });
}

/**
 * Drives one full 4-bot UNO match. Only masked per-player views are handed to
 * `chooseBotAction`, so the bots cannot peek at opponent hands.
 */
function playOneGame(
  registry: EngineRegistry,
  seed: number,
  illegalActions: IllegalActionRecord[],
): GameRecord {
  let state = createGame(registry, seed);
  let steps = 0;
  let stalledAt: string | null = null;

  while (state.phase === 'playing' && state.winner === null && steps < MAX_STEPS) {
    const waitingPlayerId = state.pendingPrompt?.playerId ?? null;
    if (!waitingPlayerId) {
      stalledAt = 'no-pending-prompt';
      break;
    }

    const view = projectStateForPlayer(state, waitingPlayerId);
    const action = chooseBotAction(view, waitingPlayerId, 'hard');

    if (!action) {
      illegalActions.push({
        seed,
        step: steps,
        promptKind: view.pendingPrompt?.kind ?? null,
        action: null,
        error: 'chooseBotAction returned null for a prompt owned by the bot',
      });
      stalledAt = 'bot-returned-null';
      break;
    }

    const result = dispatchAction(state, registry, action);
    steps += 1;

    if (!result.ok) {
      illegalActions.push({
        seed,
        step: steps,
        promptKind: view.pendingPrompt?.kind ?? null,
        action,
        error: result.error ?? 'unknown dispatch error',
      });
      stalledAt = 'illegal-action';
      break;
    }

    state = result.state;
  }

  return {
    seed,
    steps,
    finished: state.phase === 'finished' && state.winner !== null,
    winnerIds: state.winner?.winnerIds ?? [],
    stalledAt,
  };
}

describe('AI self-play fuzz: 50 full 4-bot UNO matches', () => {
  it(
    'runs 50 seeded matches with zero crashes, zero illegal actions and a high completion rate',
    () => {
      const registry = createRegistry();
      const illegalActions: IllegalActionRecord[] = [];
      const games: GameRecord[] = [];

      for (let index = 0; index < GAMES; index += 1) {
        const seed = 1000 + index * 17;
        // A thrown error would abort the whole test: that is the "crash" signal.
        games.push(playOneGame(registry, seed, illegalActions));
      }

      const finished = games.filter((game) => game.finished);
      const unfinished = games.filter((game) => !game.finished);
      const totalSteps = games.reduce((sum, game) => sum + game.steps, 0);
      const avgSteps = Math.round(totalSteps / games.length);

      const summary = {
        games: games.length,
        finished: finished.length,
        unfinished: unfinished.length,
        completionRate: Number((finished.length / games.length).toFixed(3)),
        avgSteps,
        maxSteps: MAX_STEPS,
        illegalActions: illegalActions.length,
      };
      console.log('[ai fuzz] 50-game self-play summary:', JSON.stringify(summary));

      if (unfinished.length > 0) {
        console.log(
          '[ai fuzz] unfinished details:',
          JSON.stringify(
            unfinished.map((game) => ({
              seed: game.seed,
              steps: game.steps,
              stalledAt: game.stalledAt,
            })),
          ),
        );
      }

      // 1. Zero crashes: reaching this assertion means no match threw.
      expect(games).toHaveLength(GAMES);
      expect(totalSteps).toBeGreaterThan(0);

      // 2. Zero unhandled / illegal actions.
      expect(illegalActions).toEqual([]);

      // 3. High completion rate: at least 90% of matches finish within 600 steps.
      expect(summary.completionRate).toBeGreaterThanOrEqual(0.9);

      // Every finished game must have a declared winner and a bounded step count.
      for (const game of finished) {
        expect(game.winnerIds.length).toBeGreaterThan(0);
        expect(game.steps).toBeLessThanOrEqual(MAX_STEPS);
      }
    },
    120_000,
  );
});
