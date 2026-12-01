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
import { BASE_GENERALS, BASE_U3K_RULE_PACK } from '@u3k/rules-pack';

import { chooseBotAction } from '../bot-agent.js';

const GAMES = 64;
const MAX_STEPS = 700;
const PLAYER_IDS = ['p1', 'p2', 'p3', 'p4'] as const;

interface IllegalActionRecord {
  seed: number;
  generals: string[];
  step: number;
  promptKind: string | null;
  action: ClientAction | null;
  error: string;
}

interface GameRecord {
  seed: number;
  generals: string[];
  steps: number;
  finished: boolean;
  winnerIds: string[];
  stalledAt: string | null;
}

function createRegistry(): EngineRegistry {
  return composeRulePacks([BASE_U3K_RULE_PACK]);
}

function pickFourGenerals(gameIndex: number, allSlugs: string[]): string[] {
  // Rotate cleanly so every one of the 32 generals appears across 64 matches (8 times each).
  const start = (gameIndex * 4) % allSlugs.length;
  const stride = 1 + Math.floor(gameIndex / 8);
  const picked: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    let idx = (start + i * stride) % allSlugs.length;
    while (picked.includes(allSlugs[idx]!)) {
      idx = (idx + 1) % allSlugs.length;
    }
    picked.push(allSlugs[idx]!);
  }
  return picked;
}

function createGeneralGame(
  registry: EngineRegistry,
  seed: number,
  generals: string[],
): EngineState {
  return createMatchState(registry, {
    matchId: `ai-gen-fuzz-${seed}`,
    seed,
    mode: 'uno',
    players: PLAYER_IDS.map((id, index) => ({
      id,
      name: `Bot ${index + 1}`,
      isBot: true,
      generalSlug: generals[index],
    })),
  });
}

function playOneGame(
  registry: EngineRegistry,
  seed: number,
  generals: string[],
  illegalActions: IllegalActionRecord[],
): GameRecord {
  let state = createGeneralGame(registry, seed, generals);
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
        generals,
        step: steps,
        promptKind: view.pendingPrompt?.kind ?? null,
        action: null,
        error: 'chooseBotAction returned null',
      });
      stalledAt = 'bot-returned-null';
      break;
    }

    const result = dispatchAction(state, registry, action);
    steps += 1;

    if (!result.ok) {
      illegalActions.push({
        seed,
        generals,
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
    generals,
    steps,
    finished: state.phase === 'finished' && state.winner !== null,
    winnerIds: state.winner?.winnerIds ?? [],
    stalledAt,
  };
}

describe('AI self-play fuzz: 64 full 4-bot matches across all 32 generals', () => {
  it(
    'runs 64 seeded matches covering all 32 generals with zero crashes and zero illegal actions',
    () => {
      const registry = createRegistry();
      const allSlugs = BASE_GENERALS.map((g) => g.info.slug);
      expect(allSlugs).toHaveLength(32);

      const illegalActions: IllegalActionRecord[] = [];
      const games: GameRecord[] = [];
      const seenGenerals = new Set<string>();

      for (let i = 0; i < GAMES; i += 1) {
        const generals = pickFourGenerals(i, allSlugs);
        for (const slug of generals) seenGenerals.add(slug);
        const seed = 3000 + i * 31;
        games.push(playOneGame(registry, seed, generals, illegalActions));
      }

      const finished = games.filter((g) => g.finished);
      const unfinished = games.filter((g) => !g.finished);
      const avgSteps = Math.round(games.reduce((s, g) => s + g.steps, 0) / games.length);

      const summary = {
        games: games.length,
        generalsCovered: seenGenerals.size,
        finished: finished.length,
        unfinished: unfinished.length,
        completionRate: Number((finished.length / games.length).toFixed(3)),
        avgSteps,
        illegalActions: illegalActions.length,
      };
      console.log('[ai 32-general fuzz] summary:', JSON.stringify(summary));

      if (illegalActions.length > 0) {
        console.log('[ai 32-general fuzz] first 5 illegal actions:', JSON.stringify(illegalActions.slice(0, 5), null, 2));
      }

      expect(seenGenerals.size).toBe(32);
      expect(illegalActions).toEqual([]);
      expect(summary.completionRate).toBeGreaterThanOrEqual(0.8);
    },
    180_000,
  );

  it(
    'runs 16 seeded 4-bot identity_team matches across generals with zero crashes and zero illegal actions',
    () => {
      const registry = createRegistry();
      const allSlugs = BASE_GENERALS.map((g) => g.info.slug);
      const illegalActions: IllegalActionRecord[] = [];
      let finishedCount = 0;
      let stalledNoPrompt = 0;

      for (let i = 0; i < 16; i += 1) {
        const generals = pickFourGenerals(i, allSlugs);
        const seed = 7000 + i * 29;
        let state = createMatchState(registry, {
          matchId: `ai-identity-fuzz-${seed}`,
          seed,
          mode: 'identity_team',
          players: PLAYER_IDS.map((id, idx) => ({
            id,
            name: `Bot ${idx + 1}`,
            isBot: true,
            generalSlug: generals[idx],
          })),
        });

        let steps = 0;
        while (state.phase === 'playing' && state.winner === null && steps < 1800) {
          const waitingPlayerId = state.pendingPrompt?.playerId ?? null;
          if (!waitingPlayerId) {
            stalledNoPrompt += 1;
            break;
          }
          const view = projectStateForPlayer(state, waitingPlayerId);
          const action = chooseBotAction(view, waitingPlayerId, 'hard');
          if (!action) {
            illegalActions.push({
              seed,
              generals,
              step: steps,
              promptKind: view.pendingPrompt?.kind ?? null,
              action: null,
              error: 'chooseBotAction returned null in identity_team mode',
            });
            break;
          }
          const result = dispatchAction(state, registry, action);
          steps += 1;
          if (!result.ok) {
            illegalActions.push({
              seed,
              generals,
              step: steps,
              promptKind: view.pendingPrompt?.kind ?? null,
              action,
              error: result.error ?? 'unknown dispatch error',
            });
            break;
          }
          state = result.state;
        }
        if (state.phase === 'finished' && state.winner !== null) {
          finishedCount += 1;
        }
      }

      console.log(
        '[ai identity_team fuzz] summary:',
        JSON.stringify({
          games: 16,
          finished: finishedCount,
          stalledNoPrompt,
          illegalActions: illegalActions.length,
        }),
      );
      expect(stalledNoPrompt).toBe(0);
      expect(illegalActions).toEqual([]);
      expect(finishedCount).toBeGreaterThanOrEqual(13);
    },
    180_000,
  );
});
