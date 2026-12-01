import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  type DispatchResult,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { LVMENG_GENERAL } from '../lvmeng.js';

const DECK_FACES = [
  'fire_sha_red',
  'earth_sha_yellow',
  'ice_sha_blue',
  'wind_sha_green',
  'water_sha_red',
  'thunder_sha_blue',
];

/** 红火杀 / 蓝冰杀 / 绿风杀：颜色与属性各不相同的合法 博图 手牌。 */
const BOTU_HAND = ['fire_sha_red', 'ice_sha_blue', 'wind_sha_green'];

function hand(owner: string, defIds: string[]) {
  return defIds.map((defId, index) => createCardInstance(defId, `${owner}_${index}_${defId}`));
}

function createLvmengMatch(p1Hand: string[], baseDefId: string) {
  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [LVMENG_GENERAL],
  };
  const registry = composeRulePacks([pack]);

  const deck = [baseDefId, ...DECK_FACES.filter((defId) => defId !== baseDefId)].map(
    (defId, index) => createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'lvmeng_botu',
    seed: 20261201,
    mode: 'uno',
    players: [
      { id: 'p1', name: '吕蒙', generalSlug: 'lvmeng' },
      { id: 'p2', name: 'p2' },
      { id: 'p3', name: 'p3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  state.players[0]!.hand = hand('p1', p1Hand);
  state.players[1]!.hand = hand('p2', ['water_sha_red']);
  state.players[2]!.hand = hand('p3', ['thunder_sha_blue']);

  return { registry, state };
}

function declare(registry: EngineRegistry, state: EngineState): DispatchResult {
  return dispatchAction(state, registry, { type: 'DECLARE_WUSHUANG', playerId: 'p1' });
}

/** PASS for whoever the engine is currently prompting. */
function passPrompt(registry: EngineRegistry, state: EngineState): DispatchResult {
  return dispatchAction(state, registry, {
    type: 'PASS',
    playerId: state.pendingPrompt!.playerId,
    promptId: state.pendingPrompt!.id,
  });
}

describe('LVMENG_GENERAL', () => {
  it('exposes 吕蒙 with the 博图 skill and its two timing hooks', () => {
    expect(LVMENG_GENERAL.info).toBe(GENERAL_MAP['lvmeng']);
    expect(LVMENG_GENERAL.skills.map((skill) => skill.id)).toEqual(['lvmeng.botu']);

    const skill = LVMENG_GENERAL.skills[0]!;
    expect(skill.generalSlug).toBe('lvmeng');
    expect(skill.hooks?.[0]).toMatchObject({
      phase: 'AFTER',
      priority: 20,
      eventTypes: ['PLAYER_WUSHUANG'],
    });
    expect(skill.hooks?.[1]).toMatchObject({
      phase: 'AFTER',
      priority: 25,
      eventTypes: ['TURN_START'],
    });
  });
});

describe('吕蒙【博图】宣告无双', () => {
  it('allows declaring 无双 with 3 sha of distinct colours and distinct elements', () => {
    const { registry, state } = createLvmengMatch(BOTU_HAND, 'fire_sha_red');

    const declared = declare(registry, state);
    expect(declared.ok).toBe(true);
    expect(declared.state.players[0]!.wushuangDeclared).toBe(true);

    // Already declared: a second declaration is refused.
    expect(declare(registry, declared.state).ok).toBe(false);
  });

  it.each([
    ['same colour', ['fire_sha_red', 'ice_sha_red']],
    ['same element', ['fire_sha_red', 'fire_sha_blue']],
    ['mixed with a 桃', ['fire_sha_red', 'ice_sha_blue', 'tao_red']],
    ['mixed with a 酒杀', ['fire_sha_red', 'jiu_sha_blue']],
  ])('refuses to declare 无双 with %s', (_label, handIds) => {
    const { registry, state } = createLvmengMatch(handIds, 'earth_sha_yellow');

    const declared = declare(registry, state);
    expect(declared.ok).toBe(false);
    expect(state.players[0]!.wushuangDeclared).toBe(false);
  });

  it('arms 博图 on a PLAYER_WUSHUANG event for the declaring 吕蒙', () => {
    const { registry, state } = createLvmengMatch(BOTU_HAND, 'fire_sha_red');
    state.stack = [];
    state.pendingPrompt = null;
    state.pendingContinuation = null;

    const helpers = createEngineHelpers(state, registry);
    const turnBefore = state.turnNumber;
    helpers.pushEvent({ type: 'PLAYER_WUSHUANG', playerId: 'p1', reason: 'botu' });
    drainStack(state, registry);

    const lvmeng = state.players[0]!;
    expect(lvmeng.matchFlags.botuArmed).toBe(true);
    expect(lvmeng.matchFlags.botuArmedTurn).toBe(turnBefore);
  });
});

describe('吕蒙【博图】下回合判定', () => {
  it('wins on the following turn when 吕蒙 can still play', () => {
    // 吕蒙先打出 1 张红火杀，手牌恰好剩下 3 张不同色不同属性的杀，随后宣告【博图】无双。
    const { registry, state: s0 } = createLvmengMatch([...BOTU_HAND, 'fire_sha_red'], 'fire_sha_red');
    const played = dispatchAction(s0, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: s0.players[0]!.hand[3]!.uid,
      promptId: s0.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.playerId).toBe('p2');

    const declared = declare(registry, played.state);
    expect(declared.ok).toBe(true);

    // p2 -> p3 -> 吕蒙 again.
    let state = passPrompt(registry, declared.state).state;
    expect(state.pendingPrompt?.playerId).toBe('p3');
    state = passPrompt(registry, state).state;
    expect(state.pendingPrompt?.playerId).toBe('p1');

    // Arming happened on the declaration turn; the win is not cashed until the
    // action prompt of the following turn is cleared.
    expect(state.winner).toBeNull();
    expect(state.players[0]!.matchFlags.botuArmed).toBe(true);

    const won = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: state.players[0]!.hand[0]!.uid,
      promptId: state.pendingPrompt!.id,
    });
    expect(won.ok).toBe(true);
    expect(won.state.phase).toBe('finished');
    expect(won.state.winner?.winnerIds).toEqual(['p1']);
    expect(won.state.winner?.reason).toContain('博图');
    expect(won.state.players[0]!.matchFlags.botuArmed).toBe(false);
    expect(won.state.players[0]!.matchFlags.botuResolved).toBe(true);
  });

  it('does not win when the base card makes every 杀 unplayable', () => {
    const { registry, state: s0 } = createLvmengMatch(
      [...BOTU_HAND, 'earth_sha_yellow'],
      'earth_sha_yellow',
    );
    const played = dispatchAction(s0, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: s0.players[0]!.hand[3]!.uid,
      promptId: s0.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);

    const declared = declare(registry, played.state);
    expect(declared.ok).toBe(true);
    expect(declared.state.players[0]!.wushuangDeclared).toBe(true);

    let state = passPrompt(registry, declared.state).state;
    state = passPrompt(registry, state).state;
    expect(state.pendingPrompt?.playerId).toBe('p1');

    // 下回合无法出牌：摸 1 张结束回合，不触发博图获胜
    const ongoing = passPrompt(registry, state);
    expect(ongoing.ok).toBe(true);
    expect(ongoing.state.winner).toBeNull();
    expect(ongoing.state.phase).toBe('playing');
    // 博图 check consumed without a win: 吕蒙's turn ended normally.
    expect(ongoing.state.players[0]!.matchFlags.botuArmed).toBe(false);
    expect(ongoing.state.players[0]!.matchFlags.botuResolved).toBe(true);
    expect(ongoing.state.currentPlayerId).toBe('p2');
    expect(ongoing.state.pendingPrompt?.playerId).toBe('p2');
  });
});
