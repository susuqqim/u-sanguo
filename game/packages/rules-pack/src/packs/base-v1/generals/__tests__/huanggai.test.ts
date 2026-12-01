import { describe, expect, it } from 'vitest';

import type { ChooseCardsPrompt, ClientAction } from '@u3k/protocol';
import type { RulePack } from '@u3k/engine';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  validateRegistry,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { HUANGGAI_GENERAL, HUANGGAI_SKILL_KUROU } from '../huanggai.js';

const HUANGGAI_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [HUANGGAI_GENERAL],
};

const DECK_FACES = [
  'wind_sha_blue',
  'wind_sha_green',
  'wind_sha_yellow',
  'earth_sha_red',
  'earth_sha_blue',
  'earth_sha_green',
  'ice_sha_red',
  'ice_sha_blue',
  'fire_sha_red',
  'fire_sha_yellow',
];

/**
 * Deterministic match: `wind_sha_red` becomes the opening base card, then
 * `top_0..top_N` are the deck order Huang Gai draws from.
 */
function setupKurouMatch() {
  const registry = composeRulePacks([HUANGGAI_PACK]);
  expect(validateRegistry(registry)).toEqual([]);

  const deck = [
    createCardInstance('wind_sha_red', 'base_card'),
    ...DECK_FACES.map((defId, index) => createCardInstance(defId, `top_${index}_${defId}`)),
  ];

  const state = createMatchState(registry, {
    matchId: 'huanggai-kurou',
    seed: 17,
    mode: 'uno',
    players: [
      { id: 'p1', name: '黄盖', generalSlug: 'huanggai' },
      { id: 'p2', name: '玩家2' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  return { registry, state };
}

function activateKurou(
  registry: ReturnType<typeof setupKurouMatch>['registry'],
  state: ReturnType<typeof setupKurouMatch>['state'],
) {
  const action: ClientAction = {
    type: 'ACTIVATE_SKILL',
    playerId: 'p1',
    skillId: HUANGGAI_SKILL_KUROU,
    promptId: state.pendingPrompt!.id,
  };
  return dispatchAction(state, registry, action);
}

describe('黄盖【苦肉】', () => {
  it('摸 5 张后强制弃 3 张，限定技不可再次发动，且结算后仍可继续行动', () => {
    const { registry, state: s0 } = setupKurouMatch();
    expect(s0.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(s0.pendingPrompt?.playerId).toBe('p1');
    expect(s0.players[0]!.hand).toHaveLength(0);

    // 发动苦肉：先摸 5 张，随后挂起强制弃牌提示。
    const activated = activateKurou(registry, s0);
    expect(activated.ok).toBe(true);

    const afterDraw = activated.state;
    const huanggai = afterDraw.players.find((p) => p.id === 'p1')!;
    expect(huanggai.hand).toHaveLength(5);
    expect(huanggai.hand.map((card) => card.uid)).toEqual([
      'top_0_wind_sha_blue',
      'top_1_wind_sha_green',
      'top_2_wind_sha_yellow',
      'top_3_earth_sha_red',
      'top_4_earth_sha_blue',
    ]);
    expect(huanggai.usedLimitedSkills).toContain(HUANGGAI_SKILL_KUROU);

    expect(afterDraw.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    expect(afterDraw.pendingPrompt?.playerId).toBe('p1');
    const prompt = afterDraw.pendingPrompt as ChooseCardsPrompt;
    expect(prompt.purpose).toBe('kurou_discard');
    expect(prompt.canPass).toBe(false);
    expect(prompt.minCount).toBe(3);
    expect(prompt.maxCount).toBe(3);
    expect(prompt.eligibleCardUids).toEqual(huanggai.hand.map((card) => card.uid));

    // 不足 3 张时重新挂起同一强制提示，不能跳过弃牌。
    const underSelected = dispatchAction(afterDraw, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: afterDraw.pendingPrompt!.id,
      cardUids: huanggai.hand.slice(0, 2).map((card) => card.uid),
    });
    expect(underSelected.ok).toBe(true);
    expect(underSelected.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    expect(underSelected.state.players[0]!.hand).toHaveLength(5);

    // 交足 3 张：强制弃置并回到黄盖的行动窗口。
    const discardUids = huanggai.hand.slice(0, 3).map((card) => card.uid);
    const discarded = dispatchAction(underSelected.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: underSelected.state.pendingPrompt!.id,
      cardUids: discardUids,
    });
    expect(discarded.ok).toBe(true);

    const afterDiscard = discarded.state;
    const p1 = afterDiscard.players.find((p) => p.id === 'p1')!;
    expect(p1.hand).toHaveLength(2);
    expect(p1.hand.map((card) => card.uid)).toEqual([
      'top_3_earth_sha_red',
      'top_4_earth_sha_blue',
    ]);
    expect(afterDiscard.discardPile.map((card) => card.uid)).toEqual(
      expect.arrayContaining(discardUids),
    );

    // 主动技不结束出牌阶段：行动窗口重新打开。
    expect(afterDiscard.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(afterDiscard.pendingPrompt?.playerId).toBe('p1');

    // 限定技不可二次发动。
    const again = activateKurou(registry, afterDiscard);
    expect(again.ok).toBe(false);
    expect(again.error).toContain(HUANGGAI_SKILL_KUROU);

    // 发动后仍可正常摸牌（随后回合自然结束）。
    const drew = dispatchAction(afterDiscard, registry, {
      type: 'DRAW_CARD',
      playerId: 'p1',
      promptId: afterDiscard.pendingPrompt!.id,
    });
    expect(drew.ok).toBe(true);
    const p1AfterDraw = drew.state.players.find((p) => p.id === 'p1')!;
    expect(p1AfterDraw.hand).toHaveLength(3);
    expect(p1AfterDraw.hand.at(-1)?.uid).toBe('top_5_earth_sha_green');
  });

  it('只有当前回合的黄盖可以发动苦肉', () => {
    const { registry, state: s0 } = setupKurouMatch();

    const forOther = dispatchAction(s0, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p2',
      skillId: HUANGGAI_SKILL_KUROU,
      promptId: s0.pendingPrompt!.id,
    });
    expect(forOther.ok).toBe(false);
  });
});
