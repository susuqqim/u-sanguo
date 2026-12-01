import { describe, expect, it } from 'vitest';

import type { ChooseCardsPrompt, ChooseTargetPrompt } from '@u3k/protocol';
import type { RulePack } from '@u3k/engine';

import { composeRulePacks, createMatchState, dispatchAction, validateRegistry } from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { HUATUO_GENERAL, HUATUO_SKILL_JIJIU, HUATUO_SKILL_QINGNANG } from '../huatuo.js';

const HUATUO_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [HUATUO_GENERAL],
};

function createRegistry() {
  const registry = composeRulePacks([HUATUO_PACK]);
  expect(validateRegistry(registry)).toEqual([]);
  return registry;
}

interface SetupOptions {
  p1Hand?: string[];
  p2Hand?: string[];
  p3Hand?: string[];
  baseDefId?: string;
}

/**
 * Deterministic match with no initial deal. The first deck card becomes the
 * opening base card (a normal mono card by default), the second stays on top of
 * the deck, and every hand is replaced after setup.
 */
function setupHuatuoMatch(options: SetupOptions = {}) {
  const registry = createRegistry();
  const deck = [
    createCardInstance(options.baseDefId ?? 'wind_sha_red', 'base_card'),
    createCardInstance('tao_red', 'deck_0_tao_red'),
  ];

  const state = createMatchState(registry, {
    matchId: 'huatuo-test',
    seed: 47,
    mode: 'uno',
    players: [
      { id: 'p1', name: '华佗', generalSlug: 'huatuo' },
      { id: 'p2', name: '玩家2' },
      { id: 'p3', name: '玩家3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  const hands: Array<[string, string[] | undefined]> = [
    ['p1', options.p1Hand],
    ['p2', options.p2Hand],
    ['p3', options.p3Hand],
  ];
  for (const [playerId, defIds] of hands) {
    if (!defIds) continue;
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  }

  return { registry, state };
}

function activateSkill(
  registry: ReturnType<typeof createRegistry>,
  state: ReturnType<typeof setupHuatuoMatch>['state'],
  skillId: string,
) {
  return dispatchAction(state, registry, {
    type: 'ACTIVATE_SKILL',
    playerId: 'p1',
    skillId,
    promptId: state.pendingPrompt!.id,
  });
}

describe('华佗【青囊】', () => {
  it('lets the target discard any number of cards sharing the base colour, once per match', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['jiu_red'],
      p2Hand: ['wind_sha_red', 'tao_red', 'wind_sha_blue'],
    });

    const activated = activateSkill(registry, state, HUATUO_SKILL_QINGNANG);
    expect(activated.ok).toBe(true);
    expect(activated.state.players[0]!.usedLimitedSkills).toContain(HUATUO_SKILL_QINGNANG);
    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const targetPrompt = activated.state.pendingPrompt as ChooseTargetPrompt;
    expect(targetPrompt.playerId).toBe('p1');
    expect(targetPrompt.eligiblePlayerIds).toEqual(['p1', 'p2', 'p3']);

    const targeted = dispatchAction(activated.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      targetIds: ['p2'],
    });

    expect(targeted.ok).toBe(true);
    expect(targeted.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    expect(targeted.state.pendingPrompt?.playerId).toBe('p2');

    const discardPrompt = targeted.state.pendingPrompt as ChooseCardsPrompt;
    expect(discardPrompt.purpose).toBe('qingnang_tao_discard');
    expect(discardPrompt.minCount).toBe(0);
    expect(discardPrompt.maxCount).toBe(2);
    expect(discardPrompt.canPass).toBe(true);
    expect(discardPrompt.eligibleCardUids).toEqual([
      'p2_0_wind_sha_red',
      'p2_1_tao_red',
    ]);

    const discarded = dispatchAction(targeted.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p2',
      promptId: targeted.state.pendingPrompt!.id,
      cardUids: ['p2_0_wind_sha_red', 'p2_1_tao_red'],
    });

    expect(discarded.ok).toBe(true);
    expect(discarded.state.players[1]!.hand.map((card) => card.uid)).toEqual(['p2_2_wind_sha_blue']);
    expect(discarded.state.discardPile.map((card) => card.uid)).toEqual(
      expect.arrayContaining(['p2_0_wind_sha_red', 'p2_1_tao_red']),
    );

    // 行动窗口回到华佗，但限定技已消耗。
    expect(discarded.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(discarded.state.pendingPrompt?.playerId).toBe('p1');

    const again = activateSkill(registry, discarded.state, HUATUO_SKILL_QINGNANG);
    expect(again.ok).toBe(false);
    expect(again.error).toContain(HUATUO_SKILL_QINGNANG);
  });

  it('offers nothing when the target has no card matching the base colour', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['jiu_red'],
      p2Hand: ['wind_sha_blue'],
    });

    const activated = activateSkill(registry, state, HUATUO_SKILL_QINGNANG);
    expect(activated.ok).toBe(true);

    const targeted = dispatchAction(activated.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      targetIds: ['p2'],
    });

    expect(targeted.ok).toBe(true);
    // 目标没有同色牌：不弹弃牌提示，行动窗口回到华佗。
    expect(targeted.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(targeted.state.pendingPrompt?.playerId).toBe('p1');
    expect(targeted.state.players[1]!.hand).toHaveLength(1);
  });
});

describe('华佗【急救】', () => {
  function makeOverflowHand(): string[] {
    return Array.from({ length: 10 }, () => 'wind_sha_red');
  }

  it('discards one wild card and randomly discards the target down to 7 cards', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['shan_wild', 'jiu_red'],
      p2Hand: makeOverflowHand(),
    });

    const activated = activateSkill(registry, state, HUATUO_SKILL_JIJIU);
    expect(activated.ok).toBe(true);
    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    expect(activated.state.players[0]!.turnFlags.jijiuUsed).toBe(true);

    const costPrompt = activated.state.pendingPrompt as ChooseCardsPrompt;
    expect(costPrompt.purpose).toBe('jijiu_wild_cost');
    expect(costPrompt.playerId).toBe('p1');
    expect(costPrompt.eligibleCardUids).toEqual(['p1_0_shan_wild']);

    const paid = dispatchAction(activated.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      cardUids: ['p1_0_shan_wild'],
    });

    expect(paid.ok).toBe(true);
    expect(paid.state.players[0]!.hand.map((card) => card.uid)).toEqual(['p1_1_jiu_red']);
    expect(paid.state.discardPile.map((card) => card.uid)).toContain('p1_0_shan_wild');
    expect(paid.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const targetPrompt = paid.state.pendingPrompt as ChooseTargetPrompt;
    expect(targetPrompt.playerId).toBe('p1');
    expect(targetPrompt.eligiblePlayerIds).toEqual(['p2']);

    const resolved = dispatchAction(paid.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: paid.state.pendingPrompt!.id,
      targetIds: ['p2'],
    });

    expect(resolved.ok).toBe(true);
    expect(resolved.state.players[1]!.hand).toHaveLength(7);

    const remainingUids = resolved.state.players[1]!.hand.map((card) => card.uid);
    expect(new Set(remainingUids).size).toBe(7);
    for (const uid of remainingUids) {
      expect(uid.startsWith('p2_')).toBe(true);
    }

    const discardedToTarget = resolved.state.discardPile.filter((card) =>
      card.uid.startsWith('p2_'),
    );
    expect(discardedToTarget).toHaveLength(3);
    expect(new Set(discardedToTarget.map((card) => card.uid)).size).toBe(3);
    expect(resolved.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(resolved.state.pendingPrompt?.playerId).toBe('p1');
  });

  it('cannot be activated when nobody has more than 7 cards', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['shan_wild'],
      p2Hand: ['wind_sha_red', 'wind_sha_blue', 'tao_red'],
    });

    const activated = activateSkill(registry, state, HUATUO_SKILL_JIJIU);

    expect(activated.ok).toBe(false);
    expect(activated.error).toContain(HUATUO_SKILL_JIJIU);
    expect(activated.state.players[0]!.turnFlags.jijiuUsed).toBeUndefined();
  });

  it('cannot be activated without a multi-colour card in hand', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['jiu_red', 'tao_red'],
      p2Hand: makeOverflowHand(),
    });

    const activated = activateSkill(registry, state, HUATUO_SKILL_JIJIU);

    expect(activated.ok).toBe(false);
    expect(activated.error).toContain(HUATUO_SKILL_JIJIU);
    expect(activated.state.players[0]!.turnFlags.jijiuUsed).toBeUndefined();
  });
});
