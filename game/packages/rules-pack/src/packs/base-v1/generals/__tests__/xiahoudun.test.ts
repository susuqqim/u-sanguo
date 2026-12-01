import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  drainStack,
  type EngineRegistry,
  type EngineState,
  type GameEvent,
  type RulePack,
  type RulePackOverlay,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance } from '../../../../assets/asset-loader.js';
import { XIAHOUDUN_GENERAL } from '../xiahoudun.js';

type DrawCardsEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;
type DrawCardsPayload = Omit<DrawCardsEvent, 'id'>;

const GANGLIE_SKILL_ID = 'xiahoudun.ganglie';
const GANGLIE_RULE_ID = 'interact:xiahoudun.ganglie:retaliate_draw_ge_2';

const DECK_DEF_IDS = [
  'wind_sha_red',
  'earth_sha_yellow',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
  'wind_sha_blue',
  'earth_sha_green',
  'fire_sha_red',
  'water_sha_yellow',
  'ice_sha_blue',
  'thunder_sha_green',
];

interface SetupOptions {
  hand?: string[];
  sourceHand?: string[];
  overlay?: RulePackOverlay;
}

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(options: SetupOptions = {}): Harness {
  const pack: RulePack = { ...BASE_U3K_RULE_PACK, generals: [XIAHOUDUN_GENERAL] };
  const registry = options.overlay
    ? composeRulePacks([pack], { overlay: options.overlay })
    : composeRulePacks([pack]);

  expect(registry.generals.has('xiahoudun')).toBe(true);
  expect(registry.skills.has(GANGLIE_SKILL_ID)).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'xiahoudun_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'xiahoudun', name: '夏侯惇', generalSlug: 'xiahoudun' },
      { id: 'p2', name: 'P2' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'xiahoudun',
  });

  const giveHand = (playerId: string, defIds: string[]): void => {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  };
  giveHand('xiahoudun', options.hand ?? ['wind_sha_red']);
  giveHand('p2', options.sourceHand ?? ['earth_sha_yellow']);

  // Drop the opening TURN_ACTION prompt so hand-made events drive the stack.
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];

  return { registry, state };
}

function pushEvent(state: EngineState, registry: EngineRegistry, payload: DrawCardsPayload): void {
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent(payload);
  drainStack(state, registry);
}

function playerOf(state: EngineState, playerId: string) {
  return state.players.find((player) => player.id === playerId)!;
}

function handSize(state: EngineState, playerId: string): number {
  return playerOf(state, playerId).hand.length;
}

function ganglieLogs(state: EngineState) {
  return state.logs.filter((entry) => entry.effectSource === GANGLIE_SKILL_ID);
}

describe('夏侯惇【刚烈】', () => {
  it('摸牌数 ≥ 2 时，令导致其摸牌的角色摸 1 张牌', () => {
    const { registry, state } = setupMatch();
    const xiahoudunBefore = handSize(state, 'xiahoudun');
    const sourceBefore = handSize(state, 'p2');

    pushEvent(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'xiahoudun',
      count: 2,
      cause: 'challenge_penalty',
      sourcePlayerId: 'p2',
      sourceCardSlug: 'jiu_sha',
    });

    expect(handSize(state, 'xiahoudun')).toBe(xiahoudunBefore + 2);
    expect(handSize(state, 'p2')).toBe(sourceBefore + 1);
    expect(ganglieLogs(state)).toHaveLength(1);
    expect(ganglieLogs(state)[0]!.actorId).toBe('xiahoudun');
    expect(ganglieLogs(state)[0]!.targetIds).toEqual(['p2']);
  });

  it('摸 1 张牌时不触发', () => {
    const { registry, state } = setupMatch();
    const sourceBefore = handSize(state, 'p2');

    pushEvent(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'xiahoudun',
      count: 1,
      cause: 'nanman',
      sourcePlayerId: 'p2',
      sourceCardSlug: 'nanmanruqin',
    });

    expect(handSize(state, 'p2')).toBe(sourceBefore);
    expect(ganglieLogs(state)).toHaveLength(0);
  });

  it('自己摸牌不反制自己', () => {
    const { registry, state } = setupMatch();
    const sourceBefore = handSize(state, 'p2');

    pushEvent(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'xiahoudun',
      count: 2,
      cause: 'turn_draw',
      sourcePlayerId: 'xiahoudun',
    });

    expect(handSize(state, 'p2')).toBe(sourceBefore);
    expect(ganglieLogs(state)).toHaveLength(0);
  });

  it('来源为其他势力/已离场角色或缺少来源时不触发', () => {
    const { registry, state } = setupMatch();
    const sourceBefore = handSize(state, 'p2');

    pushEvent(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'xiahoudun',
      count: 2,
      cause: 'chain_conduct',
    });

    expect(handSize(state, 'p2')).toBe(sourceBefore);
    expect(ganglieLogs(state)).toHaveLength(0);
  });

  it('禁用 InteractionRule 后不再触发', () => {
    const { registry, state } = setupMatch({
      overlay: {
        overlayId: 'disable_ganglie',
        nameCn: '关闭刚烈',
        interactionOverrides: [{ id: GANGLIE_RULE_ID, enabled: false }],
      },
    });
    const sourceBefore = handSize(state, 'p2');

    pushEvent(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'xiahoudun',
      count: 2,
      cause: 'challenge_penalty',
      sourcePlayerId: 'p2',
      sourceCardSlug: 'jiu_sha',
    });

    expect(handSize(state, 'p2')).toBe(sourceBefore);
    expect(ganglieLogs(state)).toHaveLength(0);
  });

  it('来源打出最后一张【酒杀】令夏侯惇摸 2，刚烈反摸使其无法空手获胜', () => {
    // P2 has played their last 酒杀: an empty hand, one step away from UNO victory.
    const { registry, state } = setupMatch({ sourceHand: [] });
    expect(handSize(state, 'p2')).toBe(0);

    pushEvent(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'xiahoudun',
      count: 2,
      cause: 'challenge_penalty',
      sourcePlayerId: 'p2',
      sourceCardSlug: 'jiu_sha',
    });

    // 刚烈 made the 酒杀 source draw 1: no longer an empty-hand winner.
    expect(handSize(state, 'p2')).toBe(1);
    expect(ganglieLogs(state)).toHaveLength(1);

    // Now the engine evaluates the UNO empty-hand win for P2.
    state.pendingPrompt = null;
    state.pendingContinuation = null;
    const helpers = createEngineHelpers(state, registry);
    helpers.pushEvent({
      type: 'CHECK_WIN',
      candidatePlayerId: 'p2',
      reason: 'empty_hand',
    });
    drainStack(state, registry);

    expect(state.winner).toBeNull();
    expect(state.phase).toBe('playing');
    expect(handSize(state, 'p2')).toBe(1);
  });

  it('导出插件携带 xiahoudun 武将信息与 xiahoudun.ganglie 技能', () => {
    expect(XIAHOUDUN_GENERAL.info.slug).toBe('xiahoudun');
    expect(XIAHOUDUN_GENERAL.skills.map((skill) => skill.id)).toEqual([GANGLIE_SKILL_ID]);
    expect(XIAHOUDUN_GENERAL.skills[0]!.name).toBe('刚烈');
  });
});
