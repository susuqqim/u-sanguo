import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  queryCanPlayCard,
  queryPlayableCombos,
  type EngineRegistry,
  type EngineState,
  type ResolutionFrame,
  type RulePack,
} from '@u3k/engine';
import type { CardInstance } from '@u3k/protocol';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance } from '../../../../assets/asset-loader.js';
import { GUANYU_GENERAL } from '../guanyu.js';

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
  p2Hand?: string[];
}

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(options: SetupOptions = {}): Harness {
  const pack: RulePack = { ...BASE_U3K_RULE_PACK, generals: [GUANYU_GENERAL] };
  const registry = composeRulePacks([pack]);

  expect(registry.generals.has('guanyu')).toBe(true);
  expect(registry.skills.has('guanyu.wusheng')).toBe(true);
  expect(registry.ruleModifiers.some((modifier) => modifier.id === 'guanyu.wusheng:any_color_sha_after_jiu')).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'guanyu_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'guanyu', name: '关羽', generalSlug: 'guanyu' },
      { id: 'p2', name: 'P2' },
      { id: 'p3', name: 'P3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'guanyu',
  });

  const giveHand = (playerId: string, defIds: string[]): void => {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  };
  giveHand('guanyu', options.hand ?? []);
  giveHand('p2', options.p2Hand ?? []);

  return { registry, state };
}

function playerOf(state: EngineState, playerId: string) {
  return state.players.find((player) => player.id === playerId)!;
}

function cardInHand(state: EngineState, playerId: string, slug: string): CardInstance {
  const card = playerOf(state, playerId).hand.find((entry) => entry.slug === slug);
  if (!card) throw new Error(`card ${slug} not in ${playerId}'s hand`);
  return card;
}

function expectOk(result: ReturnType<typeof dispatchAction>): EngineState {
  if (!result.ok) throw new Error(result.error ?? 'dispatch failed');
  return result.state;
}

describe('关羽【武圣】', () => {
  it('单打出红【酒】后，可以追打蓝色【风杀】并作为【酒杀】进入决战（惩罚 +2）', () => {
    const { registry, state } = setupMatch({ hand: ['jiu_red', 'wind_sha_blue'] });
    const jiu = cardInHand(state, 'guanyu', 'jiu');
    const blueSha = cardInHand(state, 'guanyu', 'wind_sha');

    const afterJiu = expectOk(
      dispatchAction(state, registry, { type: 'PLAY_CARD', playerId: 'guanyu', cardUid: jiu.uid }),
    );

    // 【武圣】sets the any-colour latch as soon as 酒 is played.
    expect(playerOf(afterJiu, 'guanyu').turnFlags.wushengAnyColor).toBe(true);
    expect(afterJiu.baseCard.card?.slug).toBe('jiu');

    const prompt = afterJiu.pendingPrompt;
    expect(prompt?.kind).toBe('CHOOSE_CARDS');
    if (prompt?.kind !== 'CHOOSE_CARDS') throw new Error('expected CHOOSE_CARDS follow-up');
    expect(prompt.playerId).toBe('guanyu');
    expect(prompt.purpose).toBe('jiu_followup_sha');
    expect(prompt.eligibleCardUids).toContain(blueSha.uid);

    const resolved = expectOk(
      dispatchAction(afterJiu, registry, {
        type: 'RESPOND_CARDS',
        playerId: 'guanyu',
        promptId: prompt.id,
        cardUids: [blueSha.uid],
      }),
    );

    expect(resolved.challenge?.active).toBe(true);
    expect(resolved.challenge?.kind).toBe('jiusha_chain');
    expect(resolved.challenge?.penalty).toBe(2);
    expect(resolved.challenge?.sourcePlayerId).toBe('guanyu');
    expect(resolved.challenge?.lastCardSlug).toBe('jiu_sha');
    // 基准牌物料化为【酒杀】牌面，uid 仍是那张蓝色【风杀】。
    expect(resolved.baseCard.card?.slug).toBe('jiu_sha');
    expect(resolved.baseCard.card?.uid).toBe(blueSha.uid);

    const challengePrompt = resolved.pendingPrompt;
    expect(challengePrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (challengePrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
    expect(challengePrompt.playerId).toBe('p2');
    expect(challengePrompt.penalty).toBe(2);
  });

  it('queryPlayableCombos 产出红【酒】+绿【火杀】组合，并可一键 PLAY_COMBO', () => {
    const { registry, state } = setupMatch({ hand: ['jiu_red', 'fire_sha_green', 'water_sha_yellow'] });
    const jiu = cardInHand(state, 'guanyu', 'jiu');
    const greenSha = cardInHand(state, 'guanyu', 'fire_sha');

    const combos = queryPlayableCombos(state, registry, 'guanyu');
    const combo = combos.find(
      (entry) => entry.asSlug === 'jiu_sha' && entry.cardUids.includes(greenSha.uid),
    );
    expect(combo).toBeDefined();
    expect(combo!.cardUids).toEqual([jiu.uid, greenSha.uid]);

    const resolved = expectOk(
      dispatchAction(state, registry, {
        type: 'PLAY_COMBO',
        playerId: 'guanyu',
        cardUids: combo!.cardUids,
        asSlug: 'jiu_sha',
      }),
    );

    expect(resolved.challenge?.active).toBe(true);
    expect(resolved.challenge?.kind).toBe('jiusha_chain');
    expect(resolved.challenge?.penalty).toBe(2);
    expect(resolved.challenge?.lastCardSlug).toBe('jiu_sha');
    expect(resolved.baseCard.card?.slug).toBe('jiu_sha');
    expect(resolved.baseCard.card?.uid).toBe(greenSha.uid);

    const challengePrompt = resolved.pendingPrompt;
    expect(challengePrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (challengePrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
    expect(challengePrompt.penalty).toBe(2);
  });

  it('普通武将不可异色酒+杀：无组合，异色【杀】不合法', () => {
    const { registry, state } = setupMatch({ p2Hand: ['jiu_red', 'fire_sha_green'] });
    const p2Sha = cardInHand(state, 'p2', 'fire_sha');

    expect(queryPlayableCombos(state, registry, 'p2').some((entry) => entry.asSlug === 'jiu_sha')).toBe(false);

    // Simulate the state right after p2 played a red 酒: only 武圣 may answer off-colour.
    const helpers = createEngineHelpers(state, registry);
    helpers.setBaseCard(cardInHand(state, 'p2', 'jiu'), 'red', true, 'p2');
    state.turnState.lastPlayedCardSlug = 'jiu';

    expect(queryCanPlayCard(state, registry, 'p2', p2Sha)).toBe(false);
  });

  it('武圣在【酒】作为基准牌时放行任意颜色【杀】，普通武将仍需同色', () => {
    const { registry, state } = setupMatch({
      hand: ['jiu_red', 'wind_sha_blue'],
      p2Hand: ['fire_sha_green'],
    });
    const helpers = createEngineHelpers(state, registry);
    const jiu = cardInHand(state, 'guanyu', 'jiu');
    helpers.setBaseCard(jiu, 'red', true, 'guanyu');
    state.turnState.lastPlayedCardSlug = 'jiu';

    expect(queryCanPlayCard(state, registry, 'guanyu', cardInHand(state, 'guanyu', 'wind_sha'))).toBe(true);
    expect(queryCanPlayCard(state, registry, 'p2', cardInHand(state, 'p2', 'fire_sha'))).toBe(false);
  });

  it('TURN_START 时为关羽标记 wushengAnyColor（回合内生效）', () => {
    const { registry, state } = setupMatch({ hand: ['jiu_red', 'wind_sha_blue'] });

    const hook = registry.hooks.find((entry) => entry.id === 'guanyu.wusheng:flag_on_turn_start');
    expect(hook).toBeDefined();
    expect(hook!.phase).toBe('AFTER');

    const helpers = createEngineHelpers(state, registry);
    const makeFrame = (playerId: string): ResolutionFrame => ({
      frameId: `frame_${playerId}`,
      event: { id: `ev_${playerId}`, type: 'TURN_START', playerId },
      phase: 'AFTER',
      canceled: false,
      cursor: 3,
      locals: {},
      resolvedTriggerIds: [],
    });

    const guanyuFrame = makeFrame('guanyu');
    expect(hook!.when(state, guanyuFrame, helpers)).toBe(true);
    hook!.run(state, guanyuFrame, helpers);
    expect(playerOf(state, 'guanyu').turnFlags.wushengAnyColor).toBe(true);

    // The engine resets all turnFlags on each TURN_START, so the latch is re-applied there.
    const p2Frame = makeFrame('p2');
    expect(hook!.when(state, p2Frame, helpers)).toBe(false);
  });

  it('导出插件携带 guanyu 武将信息与 guanyu.wusheng 技能', () => {
    expect(GUANYU_GENERAL.info.slug).toBe('guanyu');
    expect(GUANYU_GENERAL.skills.map((skill) => skill.id)).toEqual(['guanyu.wusheng']);
  });
});
