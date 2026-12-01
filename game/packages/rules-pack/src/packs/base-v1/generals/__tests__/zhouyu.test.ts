import { describe, expect, it } from 'vitest';

import type { ChooseTargetPrompt, ClientAction } from '@u3k/protocol';
import type { RulePack } from '@u3k/engine';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  queryStartingHandSize,
  validateRegistry,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { ZHOUYU_GENERAL, ZHOUYU_SKILL_FANJIAN } from '../zhouyu.js';

const ZHOUYU_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [ZHOUYU_GENERAL],
};

function createRegistry() {
  const registry = composeRulePacks([ZHOUYU_PACK]);
  expect(validateRegistry(registry)).toEqual([]);
  return registry;
}

/**
 * Deterministic match: no initial deal, deck is
 * [`wind_sha_red` (opening base card), ...topCards]. So after setup the top of
 * the deck is `topCards[0]` with uid `top_0_<id>`.
 */
function setupFanjianMatch(topCardIds: string[]) {
  const registry = createRegistry();
  const deck = [
    createCardInstance('wind_sha_red', 'base_card'),
    ...topCardIds.map((defId, index) => createCardInstance(defId, `top_${index}_${defId}`)),
  ];

  const state = createMatchState(registry, {
    matchId: 'zhouyu-fanjian',
    seed: 23,
    mode: 'uno',
    players: [
      { id: 'p1', name: '周瑜', generalSlug: 'zhouyu' },
      { id: 'p2', name: '玩家2' },
      { id: 'p3', name: '玩家3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  return { registry, state };
}

function activateFanjian(
  registry: ReturnType<typeof createRegistry>,
  state: ReturnType<typeof setupFanjianMatch>['state'],
  targetIds?: string[],
) {
  const action: ClientAction = {
    type: 'ACTIVATE_SKILL',
    playerId: 'p1',
    skillId: ZHOUYU_SKILL_FANJIAN,
    promptId: state.pendingPrompt!.id,
  };
  if (targetIds) action.targetIds = targetIds;
  return dispatchAction(state, registry, action);
}

describe('周瑜【英姿】', () => {
  it('deals 6 starting cards to Zhou Yu and 7 to everyone else', () => {
    const registry = createRegistry();
    const state = createMatchState(registry, {
      matchId: 'zhouyu-yingzi',
      seed: 11,
      mode: 'uno',
      players: [
        { id: 'p1', name: '周瑜', generalSlug: 'zhouyu' },
        { id: 'p2', name: '玩家2' },
        { id: 'p3', name: '玩家3' },
      ],
      startingPlayerId: 'p1',
    });

    expect(state.players[0]!.hand).toHaveLength(6);
    expect(state.players[1]!.hand).toHaveLength(7);
    expect(state.players[2]!.hand).toHaveLength(7);

    expect(queryStartingHandSize(state, registry, 'p1')).toBe(6);
    expect(queryStartingHandSize(state, registry, 'p2')).toBe(7);
  });
});

describe('周瑜【反间】', () => {
  it('asks the caster for a target when none is supplied', () => {
    const { registry, state } = setupFanjianMatch(['wind_sha_blue']);

    const activated = activateFanjian(registry, state);
    expect(activated.ok).toBe(true);
    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const prompt = activated.state.pendingPrompt as ChooseTargetPrompt;
    expect(prompt.playerId).toBe('p1');
    expect(prompt.eligiblePlayerIds).toEqual(['p2', 'p3']);
    expect(prompt.minCount).toBe(1);
    expect(prompt.maxCount).toBe(1);

    const picked = dispatchAction(activated.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      targetIds: ['p2'],
    });
    expect(picked.ok).toBe(true);
    expect(picked.state.pendingPrompt?.kind).toBe('CHOOSE_COLOR');
    expect(picked.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('reveals the top card without drawing when it matches the chosen colour', () => {
    const { registry, state } = setupFanjianMatch([
      'wind_sha_blue',
      'wind_sha_red',
      'wind_sha_green',
      'wind_sha_yellow',
    ]);

    const activated = activateFanjian(registry, state, ['p2']);
    expect(activated.ok).toBe(true);
    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_COLOR');
    expect(activated.state.pendingPrompt?.playerId).toBe('p2');
    expect(activated.state.players[0]!.usedLimitedSkills).toContain(ZHOUYU_SKILL_FANJIAN);

    const resolved = dispatchAction(activated.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p2',
      promptId: activated.state.pendingPrompt!.id,
      color: 'blue',
    });

    expect(resolved.ok).toBe(true);
    expect(resolved.state.baseCard.effectiveColor).toBe('blue');
    expect(resolved.state.discardPile.map((card) => card.uid)).toContain('top_0_wind_sha_blue');
    expect(resolved.state.players[1]!.hand).toHaveLength(0);
  });

  it('draws 3 when the revealed card colour differs from the chosen colour', () => {
    const { registry, state } = setupFanjianMatch([
      'wind_sha_yellow',
      'wind_sha_red',
      'wind_sha_blue',
      'wind_sha_green',
    ]);

    const activated = activateFanjian(registry, state, ['p2']);
    expect(activated.ok).toBe(true);

    const resolved = dispatchAction(activated.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p2',
      promptId: activated.state.pendingPrompt!.id,
      color: 'blue',
    });

    expect(resolved.ok).toBe(true);
    expect(resolved.state.baseCard.effectiveColor).toBe('blue');
    expect(resolved.state.players[1]!.hand.map((card) => card.uid)).toEqual([
      'top_1_wind_sha_red',
      'top_2_wind_sha_blue',
      'top_3_wind_sha_green',
    ]);
  });

  it('treats a wild top card as different from any chosen colour and draws 3', () => {
    const { registry, state } = setupFanjianMatch([
      'shan_wild',
      'wind_sha_red',
      'wind_sha_blue',
      'wind_sha_green',
    ]);

    const activated = activateFanjian(registry, state, ['p2']);
    expect(activated.ok).toBe(true);

    const resolved = dispatchAction(activated.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p2',
      promptId: activated.state.pendingPrompt!.id,
      color: 'red',
    });

    expect(resolved.ok).toBe(true);
    expect(resolved.state.players[1]!.hand).toHaveLength(3);
  });

  it('cannot be activated a second time in the same match', () => {
    const { registry, state } = setupFanjianMatch([
      'wind_sha_blue',
      'wind_sha_red',
      'wind_sha_blue',
      'wind_sha_green',
    ]);

    const activated = activateFanjian(registry, state, ['p2']);
    expect(activated.ok).toBe(true);

    const resolved = dispatchAction(activated.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p2',
      promptId: activated.state.pendingPrompt!.id,
      color: 'blue',
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.state.players[0]!.usedLimitedSkills).toContain(ZHOUYU_SKILL_FANJIAN);

    // 回合回到周瑜的行动窗口，但限定技已消耗。
    expect(resolved.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(resolved.state.pendingPrompt?.playerId).toBe('p1');

    const again = activateFanjian(registry, resolved.state, ['p2']);
    expect(again.ok).toBe(false);
    expect(again.error).toContain('zhouyu.fanjian');
  });
});
