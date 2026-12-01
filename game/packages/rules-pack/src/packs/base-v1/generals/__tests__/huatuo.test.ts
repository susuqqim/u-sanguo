import { describe, expect, it } from 'vitest';

import type { ChooseCardsPrompt, ChooseTargetPrompt, RespondYesNoPrompt } from '@u3k/protocol';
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
  it('triggers before another player plays, acting as a virtual same-color 【桃】 for them, once per match', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['wind_sha_red', 'jiu_blue'],
      p2Hand: ['wind_sha_red', 'tao_red', 'wind_sha_blue'],
      p3Hand: ['earth_sha_yellow', 'water_sha_green'],
    });

    // 华佗（p1）先正常打出一张红杀结束回合 -> 轮到 p2 出牌前触发【青囊】询问。
    const p1Play = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: 'p1_0_wind_sha_red',
      promptId: state.pendingPrompt!.id,
    });
    expect(p1Play.ok).toBe(true);
    expect(p1Play.state.currentPlayerId).toBe('p2');
    expect(p1Play.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    expect(p1Play.state.pendingPrompt?.playerId).toBe('p1');

    const confirmPrompt = p1Play.state.pendingPrompt as RespondYesNoPrompt;
    expect(confirmPrompt.sourceEffectId).toBe(HUATUO_SKILL_QINGNANG);
    expect(confirmPrompt.contextData).toMatchObject({ targetId: 'p2', baseColor: 'red' });

    // 华佗选择发动【青囊】：视同为 p2 打出一张红色【桃】，基准牌变为红【桃】且 p2 可弃同色牌。
    const confirmed = dispatchAction(p1Play.state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: confirmPrompt.id,
      choice: true,
    });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.state.players[0]!.usedLimitedSkills).toContain(HUATUO_SKILL_QINGNANG);
    expect(confirmed.state.baseCard.card?.slug).toBe('tao');
    expect(confirmed.state.baseCard.effectiveColor).toBe('red');
    expect(confirmed.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    expect(confirmed.state.pendingPrompt?.playerId).toBe('p2');

    const discardPrompt = confirmed.state.pendingPrompt as ChooseCardsPrompt;
    expect(discardPrompt.purpose).toBe('tao_discard');
    expect(discardPrompt.minCount).toBe(0);
    expect(discardPrompt.maxCount).toBe(2);
    expect(discardPrompt.canPass).toBe(true);
    expect(discardPrompt.eligibleCardUids).toEqual(['p2_0_wind_sha_red', 'p2_1_tao_red']);

    const discarded = dispatchAction(confirmed.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p2',
      promptId: discardPrompt.id,
      cardUids: ['p2_0_wind_sha_red', 'p2_1_tao_red'],
    });
    expect(discarded.ok).toBe(true);
    expect(discarded.state.players[1]!.hand.map((card) => card.uid)).toEqual(['p2_2_wind_sha_blue']);
    expect(discarded.state.discardPile.map((card) => card.uid)).toEqual(
      expect.arrayContaining(['p2_0_wind_sha_red', 'p2_1_tao_red']),
    );
    // 视同已为 p2 打出【桃】，p2 不再摸牌也不再重复出牌，回合直接进入 p3，且限定技已用不再询问华佗。
    expect(discarded.state.currentPlayerId).toBe('p3');
    expect(discarded.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(discarded.state.pendingPrompt?.playerId).toBe('p3');
  });

  it('can also be activated before Huatuo plays on his own turn, and skips discard prompt when target has no matching color', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['wind_sha_blue', 'jiu_yellow'],
      p2Hand: ['earth_sha_yellow', 'water_sha_green'],
      p3Hand: ['ice_sha_blue'],
    });

    // 华佗自己出牌前发动【青囊】，手牌无红色牌 -> 视同打出红【桃】，免摸牌且直接传给 p2。
    const activated = activateSkill(registry, state, HUATUO_SKILL_QINGNANG);
    expect(activated.ok).toBe(true);
    expect(activated.state.players[0]!.usedLimitedSkills).toContain(HUATUO_SKILL_QINGNANG);
    expect(activated.state.players[0]!.hand).toHaveLength(2);
    expect(activated.state.baseCard.card?.slug).toBe('tao');
    expect(activated.state.baseCard.effectiveColor).toBe('red');
    expect(activated.state.currentPlayerId).toBe('p2');
    expect(activated.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(activated.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('lets Huatuo decline before target plays without consuming the limited skill', () => {
    const { registry, state } = setupHuatuoMatch({
      p1Hand: ['wind_sha_red', 'jiu_blue'],
      p2Hand: ['tao_red', 'wind_sha_blue'],
    });

    const p1Play = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: 'p1_0_wind_sha_red',
      promptId: state.pendingPrompt!.id,
    });
    expect(p1Play.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');

    const declined = dispatchAction(p1Play.state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: p1Play.state.pendingPrompt!.id,
      choice: false,
    });
    expect(declined.ok).toBe(true);
    expect(declined.state.players[0]!.usedLimitedSkills).not.toContain(HUATUO_SKILL_QINGNANG);
    expect(declined.state.currentPlayerId).toBe('p2');
    expect(declined.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(declined.state.pendingPrompt?.playerId).toBe('p2');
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
