import { describe, expect, it } from 'vitest';

import type { ReorderCardsPrompt, RespondYesNoPrompt } from '@u3k/protocol';
import type { EngineHelpers, EngineRegistry, EngineState, EventHook, RulePack } from '@u3k/engine';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  validateRegistry,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import {
  ZHUGELIANG_GENERAL,
  ZHUGELIANG_SKILL_GUANXING,
  ZHUGELIANG_SKILL_KONGCHENG,
} from '../zhugeliang.js';

const KONGCHENG_RULE_ID = 'interact:zhugeliang.kongcheng:immune_hand_interference';

/** A stand-in for the real SHUFFLE_HANDS implementation: only runs when the frame is not canceled. */
const shuffleHandsApplyHook: EventHook = {
  id: 'test:shuffle_hands:apply',
  sourceId: 'test:shuffle_hands',
  phase: 'APPLY',
  eventTypes: ['CUSTOM'],
  priority: 100,
  when(_state, frame) {
    if (frame.event.type !== 'CUSTOM') return false;
    if (frame.event.customType !== 'SHUFFLE_HANDS') return false;
    return frame.canceled !== true;
  },
  run(state, frame) {
    state.turnState.custom['shuffleImmunePlayerIds'] = frame.locals.immunePlayerIds;
    state.players[0]!.matchFlags.shuffleHandsApplied = true;
  },
};

function createRegistry(options: { disableKongchengRule?: boolean } = {}) {
  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [ZHUGELIANG_GENERAL],
    globalHooks: [...(BASE_U3K_RULE_PACK.globalHooks ?? []), shuffleHandsApplyHook],
  };
  const registry = composeRulePacks(
    [pack],
    options.disableKongchengRule
      ? {
          overlay: {
            overlayId: 'test-disable-kongcheng',
            nameCn: '测试：关闭空城关联',
            interactionOverrides: [{ id: KONGCHENG_RULE_ID, enabled: false }],
          },
        }
      : {},
  );
  expect(validateRegistry(registry)).toEqual([]);
  return registry;
}

interface SetupOptions {
  deckTopDefIds?: string[];
  p1Hand?: string[];
  p2Hand?: string[];
  p3Hand?: string[];
  startingPlayerId?: string;
  registry?: EngineRegistry;
}

const DEFAULT_DECK = [
  'wind_sha_blue',
  'wind_sha_red',
  'tao_blue',
  'ice_sha_green',
  'earth_sha_yellow',
  'jiu_green',
];

/**
 * Deterministic match: deck is [`wind_sha_red` (opening base card, uid
 * `base_card`), ...deckTopDefIds with uid `d<index>`], hands are replaced after
 * setup, no initial deal.
 */
function setupMatch(options: SetupOptions = {}) {
  const registry = options.registry ?? createRegistry();
  const deckDefIds = options.deckTopDefIds ?? DEFAULT_DECK;
  const state = createMatchState(registry, {
    matchId: 'zhugeliang-test',
    seed: 59,
    mode: 'uno',
    players: [
      { id: 'p1', name: '诸葛亮', generalSlug: 'zhugeliang' },
      { id: 'p2', name: '玩家2' },
      { id: 'p3', name: '玩家3' },
    ],
    customDeck: [
      createCardInstance('wind_sha_red', 'base_card'),
      ...deckDefIds.map((defId, index) => createCardInstance(defId, `d${index}`)),
    ],
    skipInitialDeal: true,
    startingPlayerId: options.startingPlayerId ?? 'p1',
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
  registry: EngineRegistry,
  state: EngineState,
  playerId: string,
  skillId: string,
) {
  return dispatchAction(state, registry, {
    type: 'ACTIVATE_SKILL',
    playerId,
    skillId,
    promptId: state.pendingPrompt!.id,
  });
}

/** Push an event straight onto the real stack, then drain it (used for injected effects). */
function pushAndDrain(
  registry: EngineRegistry,
  state: EngineState,
  event: Parameters<EngineHelpers['pushEvent']>[0],
) {
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent(event);
  drainStack(state, registry);
}

describe('诸葛亮【观星】', () => {
  it('reorders the top 5, turns over the new top card and plays it, once per match', () => {
    const { registry, state } = setupMatch({ p1Hand: ['tao_red'] });

    const activated = activateSkill(registry, state, 'p1', ZHUGELIANG_SKILL_GUANXING);
    expect(activated.ok).toBe(true);
    expect(activated.state.players[0]!.usedLimitedSkills).toContain(ZHUGELIANG_SKILL_GUANXING);
    expect(activated.state.pendingPrompt?.kind).toBe('REORDER_CARDS');

    const prompt = activated.state.pendingPrompt as ReorderCardsPrompt;
    expect(prompt.playerId).toBe('p1');
    expect(prompt.canPass).toBe(false);
    expect(prompt.cards.map((card) => card.uid)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4']);

    const reordered = dispatchAction(activated.state, registry, {
      type: 'RESPOND_REORDER',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      orderedCardUids: ['d1', 'd0', 'd2', 'd3', 'd4'],
    });

    expect(reordered.ok).toBe(true);
    // 新的牌堆顶是红色的风杀，与基准色相同，可直接打出。
    expect(reordered.state.baseCard.card?.uid).toBe('d1');
    expect(reordered.state.baseCard.card?.slug).toBe('wind_sha');
    expect(reordered.state.baseCard.effectiveColor).toBe('red');
    expect(reordered.state.discardPile.map((card) => card.uid)).toContain('d1');
    expect(reordered.state.players[0]!.hand).toHaveLength(1);
    expect(reordered.state.deck[0]?.uid).toBe('d0');
    // 打出展示牌会消耗本回合出牌机会：回合干净地交给下家。
    expect(reordered.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(reordered.state.pendingPrompt?.playerId).toBe('p2');
    expect(reordered.state.players[0]!.usedLimitedSkills).toContain(ZHUGELIANG_SKILL_GUANXING);

    const again = activateSkill(
      registry,
      reordered.state,
      'p1',
      ZHUGELIANG_SKILL_GUANXING,
    );
    expect(again.ok).toBe(false);
  });

  it('fills a partial order with the remaining cards in their original order', () => {
    const { registry, state } = setupMatch({ p1Hand: ['tao_red'] });

    const activated = activateSkill(registry, state, 'p1', ZHUGELIANG_SKILL_GUANXING);
    expect(activated.ok).toBe(true);

    const reordered = dispatchAction(activated.state, registry, {
      type: 'RESPOND_REORDER',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      orderedCardUids: ['d1'],
    });

    expect(reordered.ok).toBe(true);
    expect(reordered.state.baseCard.card?.uid).toBe('d1');
    expect(reordered.state.deck[0]?.uid).toBe('d0');
  });

  it('returns the revealed card to the deck top when it cannot be played', () => {
    const { registry, state } = setupMatch({ p1Hand: ['tao_red'] });

    const activated = activateSkill(registry, state, 'p1', ZHUGELIANG_SKILL_GUANXING);
    expect(activated.ok).toBe(true);

    const reordered = dispatchAction(activated.state, registry, {
      type: 'RESPOND_REORDER',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      orderedCardUids: ['d2', 'd3', 'd4', 'd0', 'd1'],
    });

    expect(reordered.ok).toBe(true);
    // 蓝色的桃与红色基准牌不匹配：不打出，原样放回牌堆顶（不弃置）。
    expect(reordered.state.baseCard.card?.uid).toBe('base_card');
    expect(reordered.state.baseCard.effectiveColor).toBe('red');
    expect(reordered.state.players[0]!.hand).toHaveLength(1);
    expect(reordered.state.discardPile.map((card) => card.uid)).not.toContain('d2');
    expect(reordered.state.deck[0]?.uid).toBe('d2');
    // 诸葛亮保留本回合正常行动窗口。
    expect(reordered.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(reordered.state.pendingPrompt?.playerId).toBe('p1');
    expect(reordered.state.logs.some((entry) => entry.text.includes('观星'))).toBe(true);
  });
});

describe('诸葛亮【空城】', () => {
  it('can cancel 偷梁换柱 so no hand is exchanged', () => {
    const { registry, state } = setupMatch({
      p1Hand: ['wind_sha_red', 'tao_red'],
      p2Hand: ['toulianghuanzhu_wild', 'wind_sha_blue'],
      startingPlayerId: 'p2',
    });

    const p2Touliang = state.players[1]!.hand[0]!;
    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: p2Touliang.uid,
      targetIds: ['p1'],
      promptId: state.pendingPrompt!.id,
    });

    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    expect(played.state.pendingPrompt?.playerId).toBe('p1');

    const confirm = played.state.pendingPrompt as RespondYesNoPrompt;
    expect(confirm.title).toBe('空城');

    const cancelled = dispatchAction(played.state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: played.state.pendingPrompt!.id,
      choice: true,
    });

    expect(cancelled.ok).toBe(true);
    expect(cancelled.state.players[0]!.hand.map((card) => card.uid)).toEqual([
      'p1_0_wind_sha_red',
      'p1_1_tao_red',
    ]);
    expect(cancelled.state.players[1]!.hand.map((card) => card.uid)).toEqual([
      'p2_1_wind_sha_blue',
    ]);
    expect(cancelled.state.logs.some((entry) => entry.text.includes('空城'))).toBe(true);
  });

  it('can cancel another player transferring cards out of Zhuge Liang hand', () => {
    const { registry, state } = setupMatch({
      p1Hand: ['wind_sha_red', 'tao_red'],
      p2Hand: ['wind_sha_blue', 'tao_blue'],
    });

    pushAndDrain(registry, state, {
      type: 'TRANSFER_CARDS',
      fromPlayerId: 'p1',
      toPlayerId: 'p2',
      cardUids: ['p1_0_wind_sha_red'],
      cause: 'skill',
      sourcePlayerId: 'p2',
    });

    expect(state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    expect(state.pendingPrompt?.playerId).toBe('p1');

    const refused = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: state.pendingPrompt!.id,
      choice: true,
    });

    expect(refused.ok).toBe(true);
    expect(refused.state.players[0]!.hand).toHaveLength(2);
    expect(refused.state.players[1]!.hand).toHaveLength(2);
  });

  it('lets a transfer resolve normally when the player declines', () => {
    const { registry, state } = setupMatch({
      p1Hand: ['wind_sha_red', 'tao_red'],
      p2Hand: ['wind_sha_blue', 'tao_blue'],
    });

    pushAndDrain(registry, state, {
      type: 'TRANSFER_CARDS',
      fromPlayerId: 'p2',
      toPlayerId: 'p1',
      cardUids: ['p2_0_wind_sha_blue'],
      cause: 'skill',
      sourcePlayerId: 'p2',
    });
    expect(state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');

    const passed = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: state.pendingPrompt!.id,
      choice: false,
    });

    expect(passed.ok).toBe(true);
    expect(passed.state.players[0]!.hand.map((card) => card.uid)).toEqual([
      'p1_0_wind_sha_red',
      'p1_1_tao_red',
      'p2_0_wind_sha_blue',
    ]);
    expect(passed.state.players[1]!.hand.map((card) => card.uid)).toEqual(['p2_1_tao_blue']);
  });

  it('intercepts SHUFFLE_HANDS only when the player activates 空城', () => {
    const first = setupMatch({ p1Hand: ['wind_sha_red'], p2Hand: ['wind_sha_blue'] });
    pushAndDrain(first.registry, first.state, {
      type: 'CUSTOM',
      customType: 'SHUFFLE_HANDS',
      actorId: 'p2',
      payload: { targetIds: ['p1', 'p2'] },
    });

    expect(first.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    expect(first.state.pendingPrompt?.playerId).toBe('p1');

    const cancelled = dispatchAction(first.state, first.registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: first.state.pendingPrompt!.id,
      choice: true,
    });
    expect(cancelled.ok).toBe(true);
    // 空城不再取消整次洗混：frame 不被取消（洗混照常结算），改为把诸葛亮列入免疫名单。
    expect(cancelled.state.players[0]!.matchFlags.shuffleHandsApplied).toBe(true);
    expect(
      cancelled.state.logs.some((entry) => entry.effectSource === ZHUGELIANG_SKILL_KONGCHENG),
    ).toBe(true);
    expect(cancelled.state.players[0]!.hand.map((card) => card.uid)).toEqual(['p1_0_wind_sha_red']);

    const second = setupMatch({ p1Hand: ['wind_sha_red'], p2Hand: ['wind_sha_blue'] });
    pushAndDrain(second.registry, second.state, {
      type: 'CUSTOM',
      customType: 'SHUFFLE_HANDS',
      actorId: 'p2',
      payload: { targetIds: ['p1', 'p2'] },
    });
    expect(second.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');

    const passed = dispatchAction(second.state, second.registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: second.state.pendingPrompt!.id,
      choice: false,
    });
    expect(passed.ok).toBe(true);
    expect(passed.state.players[0]!.matchFlags.shuffleHandsApplied).toBe(true);
  });

  it('stops intercepting once the interaction rule is disabled', () => {
    const disabledRegistry = createRegistry({ disableKongchengRule: true });
    const { state } = setupMatch({
      p1Hand: ['wind_sha_red', 'tao_red'],
      p2Hand: ['wind_sha_blue', 'tao_blue'],
      registry: disabledRegistry,
    });

    pushAndDrain(disabledRegistry, state, {
      type: 'TRANSFER_CARDS',
      fromPlayerId: 'p2',
      toPlayerId: 'p1',
      cardUids: ['p2_0_wind_sha_blue'],
      cause: 'skill',
      sourcePlayerId: 'p2',
    });

    expect(state.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');
    expect(state.players[0]!.hand.map((card) => card.uid)).toContain('p2_0_wind_sha_blue');
    expect(state.players[1]!.hand.map((card) => card.uid)).toEqual(['p2_1_tao_blue']);
  });
});
