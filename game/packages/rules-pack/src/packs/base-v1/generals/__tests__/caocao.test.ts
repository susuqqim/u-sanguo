import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  type DispatchResult,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';
import type { CardInstance } from '@u3k/protocol';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance } from '../../../../assets/asset-loader.js';
import { CAOCAO_GENERAL } from '../caocao.js';
import { XIAHOUDUN_GENERAL } from '../xiahoudun.js';
import { ZHENJI_GENERAL } from '../zhenji.js';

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
  caocaoHand?: string[];
  allySlug?: 'xiahoudun' | 'zhenji';
  allyHand?: string[];
  attackerHand?: string[];
}

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(options: SetupOptions = {}): Harness {
  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [CAOCAO_GENERAL, XIAHOUDUN_GENERAL, ZHENJI_GENERAL],
  };
  const registry = composeRulePacks([pack]);

  expect(registry.generals.has('caocao')).toBe(true);
  expect(registry.skills.has('caocao.jianxiong')).toBe(true);
  expect(registry.skills.has('caocao.hujia')).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'caocao_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'caocao', name: '曹操', generalSlug: 'caocao' },
      { id: 'ally', name: '盟友', generalSlug: options.allySlug ?? 'xiahoudun' },
      { id: 'p3', name: 'P3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p3',
  });

  const giveHand = (playerId: string, defIds: string[]): void => {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  };
  giveHand('caocao', options.caocaoHand ?? ['tao_red']);
  giveHand('ally', options.allyHand ?? []);
  giveHand('p3', options.attackerHand ?? []);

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

function expectOk(result: DispatchResult): EngineState {
  if (!result.ok) throw new Error(result.error ?? 'dispatch failed');
  return result.state;
}

/** p3 (seat 2) plays the trick; 乐不思蜀's implicit target is the next seat: 曹操. */
function playTrickAtCaocao(
  registry: EngineRegistry,
  state: EngineState,
  slug: string,
): EngineState {
  const card = cardInHand(state, 'p3', slug);
  return expectOk(
    dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p3',
      cardUid: card.uid,
      targetIds: ['caocao'],
    }),
  );
}

/** p3 duels 曹操 and 曹操 activates 护驾; returns the substitute prompt state. */
function activateHujiaInDuel(
  registry: EngineRegistry,
  state: EngineState,
  allyHand: string[],
  allySlug: 'xiahoudun' | 'zhenji' = 'xiahoudun',
): { duel: EngineState; substitute: EngineState } {
  const duel = playTrickAtCaocao(registry, state, 'jue_dou');
  const prompt = duel.pendingPrompt;
  expect(prompt?.kind).toBe('RESPOND_CHALLENGE');
  if (prompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
  expect(prompt.activatableSkills.map((skill) => skill.skillId)).toContain('caocao.hujia');

  const substituted = expectOk(
    dispatchAction(duel, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'caocao',
      skillId: 'caocao.hujia',
      promptId: prompt.id,
    }),
  );
  expect(substituted.pendingPrompt?.kind).toBe('RESPOND_SUBSTITUTE');
  expect(playerOf(substituted, 'ally').general?.slug).toBe(allySlug);
  expect(playerOf(substituted, 'ally').general?.faction).toBe('wei');
  expect(allyHand.length).toBeGreaterThan(0);
  return { duel, substitute: substituted };
}

describe('曹操【奸雄】', () => {
  it('被【乐不思蜀】影响后可以获得该锦囊牌', () => {
    const { registry, state } = setupMatch({ attackerHand: ['le_bu_si_shu_red'] });
    const lebu = cardInHand(state, 'p3', 'le_bu_si_shu');

    const resolved = playTrickAtCaocao(registry, state, 'le_bu_si_shu');
    const prompt = resolved.pendingPrompt;
    expect(prompt?.kind).toBe('RESPOND_YES_NO');
    if (prompt?.kind !== 'RESPOND_YES_NO') throw new Error('expected RESPOND_YES_NO');
    expect(prompt.playerId).toBe('caocao');
    expect(prompt.description).toContain('乐不思蜀');

    const after = expectOk(
      dispatchAction(resolved, registry, {
        type: 'RESPOND_YES_NO',
        playerId: 'caocao',
        promptId: prompt.id,
        choice: true,
      }),
    );

    const caocao = playerOf(after, 'caocao');
    expect(caocao.hand.some((card) => card.uid === lebu.uid)).toBe(true);
    expect(after.discardPile.some((card) => card.uid === lebu.uid)).toBe(false);
  });

  it('选择放弃时不获得锦囊', () => {
    const { registry, state } = setupMatch({ attackerHand: ['le_bu_si_shu_red'] });
    const lebu = cardInHand(state, 'p3', 'le_bu_si_shu');

    const resolved = playTrickAtCaocao(registry, state, 'le_bu_si_shu');
    const prompt = resolved.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_YES_NO') throw new Error('expected RESPOND_YES_NO');

    const after = expectOk(
      dispatchAction(resolved, registry, {
        type: 'RESPOND_YES_NO',
        playerId: 'caocao',
        promptId: prompt.id,
        choice: false,
      }),
    );

    expect(playerOf(after, 'caocao').hand.some((card) => card.uid === lebu.uid)).toBe(false);
    expect(after.discardPile.some((card) => card.uid === lebu.uid)).toBe(true);
  });

  it('被【无懈可击】抵消的锦囊不触发【奸雄】', () => {
    const { registry, state } = setupMatch({
      caocaoHand: ['tao_red', 'wuxiekeji_wild'],
      attackerHand: ['le_bu_si_shu_red'],
    });
    const lebu = cardInHand(state, 'p3', 'le_bu_si_shu');

    const wuxiePromptState = playTrickAtCaocao(registry, state, 'le_bu_si_shu');
    expect(wuxiePromptState.pendingPrompt?.kind).toBe('RESPOND_WUXIE');
    const wuxie = cardInHand(wuxiePromptState, 'caocao', 'wuxiekeji');
    const wuxiePromptId = wuxiePromptState.pendingPrompt?.id;

    const resolved = expectOk(
      dispatchAction(wuxiePromptState, registry, {
        type: 'PLAY_CARD',
        playerId: 'caocao',
        cardUid: wuxie.uid,
        promptId: wuxiePromptId,
      }),
    );

    expect(resolved.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');
    expect(playerOf(resolved, 'caocao').hand.some((card) => card.uid === lebu.uid)).toBe(false);
  });

  it('被【决斗】影响（结算完决战惩罚后）可以获得【决斗】', () => {
    const { registry, state } = setupMatch({ attackerHand: ['jue_dou_red'] });
    const duelCard = cardInHand(state, 'p3', 'jue_dou');

    const duel = playTrickAtCaocao(registry, state, 'jue_dou');
    expect(duel.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    const passPromptId = duel.pendingPrompt?.id;
    if (!passPromptId) throw new Error('expected RESPOND_CHALLENGE prompt');

    const afterPass = expectOk(
      dispatchAction(duel, registry, { type: 'PASS', playerId: 'caocao', promptId: passPromptId }),
    );

    const prompt = afterPass.pendingPrompt;
    expect(prompt?.kind).toBe('RESPOND_YES_NO');
    if (prompt?.kind !== 'RESPOND_YES_NO') throw new Error('expected RESPOND_YES_NO');
    expect(prompt.playerId).toBe('caocao');
    expect(prompt.description).toContain('决斗');

    const after = expectOk(
      dispatchAction(afterPass, registry, {
        type: 'RESPOND_YES_NO',
        playerId: 'caocao',
        promptId: prompt.id,
        choice: true,
      }),
    );

    expect(playerOf(after, 'caocao').hand.some((card) => card.uid === duelCard.uid)).toBe(true);
    expect(after.discardPile.some((card) => card.uid === duelCard.uid)).toBe(false);
  });
});

describe('曹操【护驾】', () => {
  it('夏侯惇替曹操出【闪】，决战继续到对方响应', () => {
    const { registry, state } = setupMatch({
      allySlug: 'xiahoudun',
      allyHand: ['shan_wild'],
      attackerHand: ['jue_dou_red'],
    });

    const { substitute, duel } = activateHujiaInDuel(registry, state, ['shan_wild'], 'xiahoudun');
    expect(duel.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');

    const prompt = substitute.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_SUBSTITUTE') throw new Error('expected RESPOND_SUBSTITUTE');
    expect(prompt.playerId).toBe('ally');
    expect(prompt.requesterId).toBe('caocao');
    expect(prompt.skillId).toBe('caocao.hujia');
    expect(prompt.requestedSlug).toBe('shan');
    expect(prompt.canPass).toBe(true);

    const shan = cardInHand(substitute, 'ally', 'shan');
    expect(prompt.eligibleCardUids).toEqual([shan.uid]);
    expect(substitute.pendingContinuation?.handlerKey).toBe('skill:caocao.hujia:respond');

    const resolved = expectOk(
      dispatchAction(substitute, registry, {
        type: 'PLAY_CARD',
        playerId: 'ally',
        cardUid: shan.uid,
        promptId: prompt.id,
      }),
    );

    // The substitute 【闪】 resolves as 曹操's play and the duel passes to p3.
    expect(resolved.challenge?.duelResponderId).toBe('p3');
    expect(resolved.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(resolved.pendingPrompt?.playerId).toBe('p3');
    expect(playerOf(resolved, 'ally').hand).toHaveLength(0);
    expect(resolved.discardPile.some((card) => card.uid === shan.uid)).toBe(true);
  });

  it('甄姬【倾国】的【雷杀】可作为【闪】响应护驾', () => {
    const { registry, state } = setupMatch({
      allySlug: 'zhenji',
      allyHand: ['thunder_sha_yellow'],
      attackerHand: ['jue_dou_red'],
    });

    const { substitute } = activateHujiaInDuel(registry, state, ['thunder_sha_yellow'], 'zhenji');
    const prompt = substitute.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_SUBSTITUTE') throw new Error('expected RESPOND_SUBSTITUTE');

    const thunderSha = cardInHand(substitute, 'ally', 'thunder_sha');
    expect(prompt.eligibleCardUids).toEqual([thunderSha.uid]);

    const resolved = expectOk(
      dispatchAction(substitute, registry, {
        type: 'PLAY_CARD',
        playerId: 'ally',
        cardUid: thunderSha.uid,
        promptId: prompt.id,
      }),
    );

    expect(resolved.challenge?.duelResponderId).toBe('p3');
    expect(resolved.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(resolved.pendingPrompt?.playerId).toBe('p3');
    expect(playerOf(resolved, 'ally').hand).toHaveLength(0);
    expect(resolved.discardPile.some((card) => card.uid === thunderSha.uid)).toBe(true);
  });

  it('魏将全部放弃后回到曹操自己响应，且不再提供【护驾】', () => {
    const { registry, state } = setupMatch({
      allySlug: 'xiahoudun',
      allyHand: ['shan_wild'],
      attackerHand: ['jue_dou_red'],
    });

    const { substitute } = activateHujiaInDuel(registry, state, ['shan_wild']);
    const prompt = substitute.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_SUBSTITUTE') throw new Error('expected RESPOND_SUBSTITUTE');

    const resolved = expectOk(
      dispatchAction(substitute, registry, {
        type: 'PASS',
        playerId: 'ally',
        promptId: prompt.id,
      }),
    );

    const challengePrompt = resolved.pendingPrompt;
    expect(challengePrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (challengePrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
    expect(challengePrompt.playerId).toBe('caocao');
    expect(challengePrompt.activatableSkills.map((skill) => skill.skillId)).not.toContain(
      'caocao.hujia',
    );
    expect(resolved.turnState.custom['caocao.hujia.failed']).toBe(true);
  });

  it('导出插件携带 caocao 武将信息与两个技能', () => {
    expect(CAOCAO_GENERAL.info.slug).toBe('caocao');
    expect(CAOCAO_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'caocao.jianxiong',
      'caocao.hujia',
    ]);
  });
});
