import { describe, expect, it } from 'vitest';

import type { ChooseCardsPrompt, ChooseTargetPrompt } from '@u3k/protocol';
import type { RulePack } from '@u3k/engine';

import { composeRulePacks, createMatchState, dispatchAction, validateRegistry } from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { XUCHU_GENERAL, XUCHU_SKILL_LUOYI } from '../xuchu.js';

const XUCHU_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [XUCHU_GENERAL],
};

function createRegistry() {
  const registry = composeRulePacks([XUCHU_PACK]);
  expect(validateRegistry(registry)).toEqual([]);
  return registry;
}

/**
 * Deterministic match with no initial deal: the deck holds
 * [`wind_sha_red` (opening base card), ...deckTopIds], and Xu Chu's hand is
 * replaced after setup so the scenario is exact.
 */
function setupLuoyiMatch(handDefIds: string[], deckTopIds: string[] = ['tao_red']) {
  const registry = createRegistry();
  const deck = [
    createCardInstance('wind_sha_red', 'base_card'),
    ...deckTopIds.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`)),
  ];

  const state = createMatchState(registry, {
    matchId: 'xuchu-luoyi',
    seed: 31,
    mode: 'uno',
    players: [
      { id: 'p1', name: '许褚', generalSlug: 'xuchu' },
      { id: 'p2', name: '玩家2' },
      { id: 'p3', name: '玩家3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  state.players[0]!.hand = handDefIds.map((defId, index) =>
    createCardInstance(defId, `hand_${index}_${defId}`),
  );

  return { registry, state };
}

function activateLuoyi(
  registry: ReturnType<typeof createRegistry>,
  state: ReturnType<typeof setupLuoyiMatch>['state'],
) {
  return dispatchAction(state, registry, {
    type: 'ACTIVATE_SKILL',
    playerId: 'p1',
    skillId: XUCHU_SKILL_LUOYI,
    promptId: state.pendingPrompt!.id,
  });
}

/** Runs 裸衣 through draw → pick jiu → yes/no and returns every step. */
function playLuoyi(
  registry: ReturnType<typeof createRegistry>,
  state: ReturnType<typeof setupLuoyiMatch>['state'],
  choice: boolean,
) {
  const activated = activateLuoyi(registry, state);
  expect(activated.ok).toBe(true);
  expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');

  const pickPrompt = activated.state.pendingPrompt as ChooseCardsPrompt;
  const picked = dispatchAction(activated.state, registry, {
    type: 'RESPOND_CARDS',
    playerId: 'p1',
    promptId: activated.state.pendingPrompt!.id,
    cardUids: [pickPrompt.eligibleCardUids[0]!],
  });
  expect(picked.ok).toBe(true);
  expect(picked.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');

  const used = dispatchAction(picked.state, registry, {
    type: 'RESPOND_YES_NO',
    playerId: 'p1',
    promptId: picked.state.pendingPrompt!.id,
    choice,
  });
  return { activated, picked, used, jiuUid: pickPrompt.eligibleCardUids[0]! };
}

describe('许褚【裸衣】', () => {
  it('draws 1, then turns a 【酒】 into 【酒杀】 and enters 决战 +2', () => {
    const { registry, state } = setupLuoyiMatch(['jiu_red', 'wind_sha_blue']);

    const activated = activateLuoyi(registry, state);
    expect(activated.ok).toBe(true);

    // 摸牌后手牌 +1（酒 / 杀 / 牌堆顶）
    expect(activated.state.players[0]!.hand).toHaveLength(3);
    expect(activated.state.players[0]!.hand.map((card) => card.uid)).toContain('deck_0_tao_red');

    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    const pickPrompt = activated.state.pendingPrompt as ChooseCardsPrompt;
    expect(pickPrompt.playerId).toBe('p1');
    expect(pickPrompt.eligibleCardUids).toEqual(['hand_0_jiu_red']);
    expect(pickPrompt.minCount).toBe(1);
    expect(pickPrompt.maxCount).toBe(1);

    const picked = dispatchAction(activated.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      cardUids: ['hand_0_jiu_red'],
    });
    expect(picked.ok).toBe(true);
    expect(picked.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');

    const used = dispatchAction(picked.state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: picked.state.pendingPrompt!.id,
      choice: true,
    });

    expect(used.ok).toBe(true);
    expect(used.state.challenge).toMatchObject({
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'p1',
      lastCardSlug: 'jiu_sha',
    });
    expect(used.state.baseCard.card?.uid).toBe('hand_0_jiu_red');
    expect(used.state.baseCard.effectiveColor).toBe('red');
    // 酒已打出：3 张手牌 - 1
    expect(used.state.players[0]!.hand).toHaveLength(2);
    expect(used.state.discardPile.map((card) => card.uid)).toContain('hand_0_jiu_red');
  });

  it('can turn the 【酒】 into 【决斗】 and pick a target to enter a duel', () => {
    const { registry, state } = setupLuoyiMatch(['jiu_blue', 'wind_sha_red']);

    const { used, jiuUid } = playLuoyi(registry, state, false);

    expect(used.ok).toBe(true);
    expect(used.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    expect(used.state.pendingPrompt?.playerId).toBe('p1');

    const targetPrompt = used.state.pendingPrompt as ChooseTargetPrompt;
    expect(targetPrompt.eligiblePlayerIds).toEqual(['p2', 'p3']);

    const fought = dispatchAction(used.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: used.state.pendingPrompt!.id,
      targetIds: ['p2'],
    });

    expect(fought.ok).toBe(true);
    expect(fought.state.challenge).toMatchObject({
      active: true,
      kind: 'duel',
      penalty: 2,
      sourcePlayerId: 'p1',
      duelParticipants: ['p1', 'p2'],
      duelResponderId: 'p2',
    });
    expect(fought.state.baseCard.card?.uid).toBe(jiuUid);
    expect(fought.state.baseCard.effectiveColor).toBe('blue');
    expect(fought.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(fought.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('cannot be activated while a 决战 is active', () => {
    const { registry, state } = setupLuoyiMatch(['jiu_red', 'wind_sha_blue']);
    state.challenge = {
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'p2',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    };

    const activated = activateLuoyi(registry, state);

    expect(activated.ok).toBe(false);
    expect(activated.error).toContain(XUCHU_SKILL_LUOYI);
    expect(activated.state.players[0]!.turnFlags.luoyiUsed).toBeUndefined();
    expect(activated.state.players[0]!.hand).toHaveLength(2);
  });

  it('can be activated without a 【酒】 in hand (draws 1 first)', () => {
    const { registry, state } = setupLuoyiMatch(['wind_sha_blue', 'tao_red']);

    const activated = activateLuoyi(registry, state);

    // 【裸衣】先摸 1 张再判断：摸到【酒】则立即转化，摸不到也照常结算。
    expect(activated.ok).toBe(true);
    expect(activated.state.players[0]!.turnFlags.luoyiUsed).toBe(true);
    expect(activated.state.players[0]!.hand.length).toBeGreaterThanOrEqual(2);
  });
});
