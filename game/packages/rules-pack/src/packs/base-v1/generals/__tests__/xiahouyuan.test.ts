import { describe, expect, it } from 'vitest';

import {
  canDeclareWushuang,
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

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance } from '../../../../assets/asset-loader.js';
import { XIAHOUYUAN_GENERAL } from '../xiahouyuan.js';

const SHENSU_FLAG = 'shensuExtraPlayNextTurn';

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

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(handDefIds: string[]): Harness {
  const pack: RulePack = { ...BASE_U3K_RULE_PACK, generals: [XIAHOUYUAN_GENERAL] };
  const registry = composeRulePacks([pack]);

  expect(registry.generals.has('xiahouyuan')).toBe(true);
  expect(registry.skills.has('xiahouyuan.shensu')).toBe(true);
  expect(
    registry.ruleModifiers.some((modifier) => modifier.id === 'xiahouyuan.shensu:wushuang_threshold'),
  ).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'xiahouyuan_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'xy', name: '夏侯渊', generalSlug: 'xiahouyuan' },
      { id: 'p2', name: 'P2' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'xy',
  });

  const xy = state.players.find((player) => player.id === 'xy')!;
  xy.hand = handDefIds.map((defId, index) => createCardInstance(defId, `xy_${index}_${defId}`));

  return { registry, state };
}

function playerOf(state: EngineState, playerId: string) {
  return state.players.find((player) => player.id === playerId)!;
}

function expectOk(result: DispatchResult): EngineState {
  if (!result.ok) throw new Error(result.error ?? 'dispatch failed');
  return result.state;
}

function passTurn(registry: EngineRegistry, state: EngineState): EngineState {
  const prompt = state.pendingPrompt;
  if (!prompt) throw new Error('no prompt to pass');
  return expectOk(
    dispatchAction(state, registry, { type: 'PASS', playerId: prompt.playerId, promptId: prompt.id }),
  );
}

function declareWushuang(registry: EngineRegistry, state: EngineState) {
  return dispatchAction(state, registry, { type: 'DECLARE_WUSHUANG', playerId: 'xy' });
}

describe('夏侯渊【神速】', () => {
  it('3 张手牌不可宣告无双；2 张时可以宣告成功', () => {
    const { registry, state } = setupMatch(['tao_red', 'wind_sha_blue', 'fire_sha_green']);
    expect(canDeclareWushuang(state, registry, 'xy')).toBe(false);

    const rejected = declareWushuang(registry, state);
    expect(rejected.ok).toBe(false);

    // Drop to two cards: 神速's threshold of 2 now allows the declaration.
    playerOf(state, 'xy').hand = playerOf(state, 'xy').hand.slice(0, 2);
    expect(canDeclareWushuang(state, registry, 'xy')).toBe(true);

    const declared = declareWushuang(registry, state);
    expect(declared.ok).toBe(true);
    if (!declared.ok) throw new Error(declared.error);
    expect(playerOf(declared.state, 'xy').wushuangDeclared).toBe(true);
  });

  it('2 张牌宣告无双后，下个自己的回合可以连续打出两张牌', () => {
    // 起手 3 张，先打出第 1 张降至 2 张，再宣告无双
    const { registry, state } = setupMatch(['fire_sha_red', 'le_bu_si_shu_red', 'le_bu_si_shu_red']);
    const afterOpeningPlay = expectOk(
      dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'xy',
        cardUid: playerOf(state, 'xy').hand[0]!.uid,
      }),
    );
    expect(afterOpeningPlay.pendingPrompt?.playerId).toBe('p2');

    expect(canDeclareWushuang(afterOpeningPlay, registry, 'xy')).toBe(true);
    const declared = expectOk(declareWushuang(registry, afterOpeningPlay));
    expect(playerOf(declared, 'xy').wushuangDeclared).toBe(true);

    // p2 draws & ends turn -> back to xy.
    const xyTurn = passTurn(registry, declared);
    expect(xyTurn.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(xyTurn.pendingPrompt?.playerId).toBe('xy');

    // 神速 armed for this turn; the extra window materialises once the first card resolves.
    expect(playerOf(xyTurn, 'xy').matchFlags[SHENSU_FLAG]).toBe(true);
    expect(xyTurn.turnState.extraPlaysAllowed).toBe(0);

    const card1 = playerOf(xyTurn, 'xy').hand[0]!.uid;
    const afterFirst = expectOk(
      dispatchAction(xyTurn, registry, { type: 'PLAY_CARD', playerId: 'xy', cardUid: card1 }),
    );

    // The first play resolved and the turn action window re-opened for 夏侯渊.
    expect(afterFirst.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(afterFirst.pendingPrompt?.playerId).toBe('xy');
    expect(playerOf(afterFirst, 'xy').hand).toHaveLength(1);
    expect(playerOf(afterFirst, 'xy').matchFlags[SHENSU_FLAG]).toBeUndefined();
    expect(afterFirst.turnState.extraPlaysAllowed).toBe(0);

    const card2 = playerOf(afterFirst, 'xy').hand[0]!.uid;
    const afterSecond = expectOk(
      dispatchAction(afterFirst, registry, { type: 'PLAY_CARD', playerId: 'xy', cardUid: card2 }),
    );

    expect(playerOf(afterSecond, 'xy').hand).toHaveLength(0);
    expect(afterSecond.winner?.winnerIds).toEqual(['xy']);
  });

  it('1 张牌时宣告无双不会触发神速双出', () => {
    // 起手 2 张，先打出第 1 张降至 1 张，再宣告无双
    const { registry, state } = setupMatch(['fire_sha_red', 'le_bu_si_shu_red']);
    const afterOpeningPlay = expectOk(
      dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'xy',
        cardUid: playerOf(state, 'xy').hand[0]!.uid,
      }),
    );

    expect(canDeclareWushuang(afterOpeningPlay, registry, 'xy')).toBe(true);
    const declared = expectOk(declareWushuang(registry, afterOpeningPlay));

    const xyTurn = passTurn(registry, declared);
    expect(xyTurn.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(xyTurn.pendingPrompt?.playerId).toBe('xy');

    // Hand size 1 at turn start never arms 神速.
    expect(playerOf(xyTurn, 'xy').matchFlags[SHENSU_FLAG]).toBeUndefined();

    const onlyCard = playerOf(xyTurn, 'xy').hand[0]!.uid;
    const after = expectOk(
      dispatchAction(xyTurn, registry, { type: 'PLAY_CARD', playerId: 'xy', cardUid: onlyCard }),
    );

    expect(after.phase).toBe('finished');
    expect(after.pendingPrompt).toBeNull();
    expect(after.turnState.extraPlaysAllowed).toBe(0);
    expect(after.winner?.winnerIds).toEqual(['xy']);
  });

  it('PLAYER_WUSHUANG 事件在 2 张手牌时直接置位神速标记', () => {
    const { registry, state } = setupMatch(['tao_red', 'wind_sha_blue']);
    state.pendingPrompt = null;
    state.pendingContinuation = null;
    state.stack = [];

    const helpers = createEngineHelpers(state, registry);
    helpers.pushEvent({ type: 'PLAYER_WUSHUANG', playerId: 'xy', reason: 'normal' });
    drainStack(state, registry);

    expect(playerOf(state, 'xy').matchFlags[SHENSU_FLAG]).toBe(true);
  });

  it('导出插件携带 xiahouyuan 武将信息与 xiahouyuan.shensu 技能', () => {
    expect(XIAHOUYUAN_GENERAL.info.slug).toBe('xiahouyuan');
    expect(XIAHOUYUAN_GENERAL.skills.map((skill) => skill.id)).toEqual(['xiahouyuan.shensu']);
  });
});
