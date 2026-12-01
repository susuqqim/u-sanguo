import { describe, expect, it } from 'vitest';

import type { RulePolicy } from '@u3k/protocol';
import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance } from '../../../../assets/asset-loader.js';
import { GAOSHUN_GENERAL } from '../gaoshun.js';

const JINJIU_SKILL_ID = 'gaoshun.jinjiu';
const XIANZHEN_SKILL_ID = 'gaoshun.xianzhen';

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
  gaoshunHand?: string[];
  p2Hand?: string[];
  startingPlayerId?: 'gaoshun' | 'p2';
  policyOverrides?: Partial<RulePolicy>;
}

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(options: SetupOptions = {}): Harness {
  const pack: RulePack = { ...BASE_U3K_RULE_PACK, generals: [GAOSHUN_GENERAL] };
  const registry = options.policyOverrides
    ? composeRulePacks([pack], { policyOverrides: options.policyOverrides })
    : composeRulePacks([pack]);

  expect(registry.generals.has('gaoshun')).toBe(true);
  expect(registry.skills.has(JINJIU_SKILL_ID)).toBe(true);
  expect(registry.skills.has(XIANZHEN_SKILL_ID)).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'gaoshun_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'gaoshun', name: '高顺', generalSlug: 'gaoshun' },
      { id: 'p2', name: 'P2' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: options.startingPlayerId ?? 'gaoshun',
  });

  const giveHand = (playerId: string, defIds: string[]): void => {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  };
  giveHand('gaoshun', options.gaoshunHand ?? ['jiu_sha_red', 'fire_sha_blue']);
  giveHand('p2', options.p2Hand ?? ['jiu_sha_red', 'fire_sha_blue', 'earth_sha_yellow']);

  return { registry, state };
}

function playerOf(state: EngineState, playerId: string) {
  return state.players.find((player) => player.id === playerId)!;
}

function handUids(state: EngineState, playerId: string): string[] {
  return playerOf(state, playerId).hand.map((card) => card.uid);
}

describe('高顺【禁酒】', () => {
  it('单张【酒杀】被视作普通【杀】，不触发决战', () => {
    const { registry, state } = setupMatch();
    const jiuShaUid = handUids(state, 'gaoshun')[0]!;

    const result = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'gaoshun',
      cardUid: jiuShaUid,
      promptId: state.pendingPrompt!.id,
    });

    expect(result.ok).toBe(true);
    const after = result.state;
    expect(after.challenge).toBeNull();
    expect(playerOf(after, 'gaoshun').hand).toHaveLength(1);
    expect(after.discardPile.some((card) => card.uid === jiuShaUid)).toBe(true);
    expect(after.logs.some((entry) => entry.effectSource === JINJIU_SKILL_ID)).toBe(true);
    // No 决战 response window: play passes straight to the next player's turn.
    expect(after.currentPlayerId).toBe('p2');
    expect(after.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(after.pendingPrompt?.playerId).toBe('p2');
  });

  it('单张【酒】同样视作普通【杀】（基准牌照常更新，不开启决战）', () => {
    const { registry, state } = setupMatch({ gaoshunHand: ['jiu_red', 'fire_sha_blue'] });
    const jiuUid = handUids(state, 'gaoshun')[0]!;

    const result = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'gaoshun',
      cardUid: jiuUid,
      promptId: state.pendingPrompt!.id,
    });

    expect(result.ok).toBe(true);
    expect(result.state.challenge).toBeNull();
    expect(result.state.logs.some((entry) => entry.effectSource === JINJIU_SKILL_ID)).toBe(true);
  });

  it('决战中 jinjiuAppliesInDuel=true 时单张【酒杀】不可响应', () => {
    const { registry, state } = setupMatch({
      startingPlayerId: 'p2',
      gaoshunHand: ['jiu_sha_red', 'fire_sha_blue'],
      p2Hand: ['jiu_sha_red', 'fire_sha_blue'],
      policyOverrides: { jinjiuAppliesInDuel: true },
    });
    const attackUid = handUids(state, 'p2')[0]!;
    const gaoshunJiuShaUid = handUids(state, 'gaoshun')[0]!;

    const attacked = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: attackUid,
      promptId: state.pendingPrompt!.id,
    });
    expect(attacked.ok).toBe(true);
    expect(attacked.state.challenge?.active).toBe(true);
    expect(attacked.state.challenge?.penalty).toBe(2);
    expect(attacked.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(attacked.state.pendingPrompt?.playerId).toBe('gaoshun');

    const prompt = attacked.state.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
    expect(prompt.playableCardUids).not.toContain(gaoshunJiuShaUid);
    expect(prompt.playableCardUids).toHaveLength(0);
  });

  it('切换 jinjiuAppliesInDuel=false 后单张【酒杀】可响应并使惩罚 +2', () => {
    const { registry, state } = setupMatch({
      startingPlayerId: 'p2',
      gaoshunHand: ['jiu_sha_red', 'fire_sha_blue'],
      p2Hand: ['jiu_sha_red', 'fire_sha_blue'],
      policyOverrides: { jinjiuAppliesInDuel: false },
    });
    const attackUid = handUids(state, 'p2')[0]!;
    const gaoshunJiuShaUid = handUids(state, 'gaoshun')[0]!;

    const attacked = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: attackUid,
      promptId: state.pendingPrompt!.id,
    });
    expect(attacked.ok).toBe(true);
    expect(attacked.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');

    const prompt = attacked.state.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
    expect(prompt.playableCardUids).toContain(gaoshunJiuShaUid);

    const responded = dispatchAction(attacked.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'gaoshun',
      cardUid: gaoshunJiuShaUid,
      promptId: prompt.id,
    });

    expect(responded.ok).toBe(true);
    expect(responded.state.challenge?.active).toBe(true);
    expect(responded.state.challenge?.penalty).toBe(4);
  });
});

describe('高顺【陷阵】', () => {
  it('用两张同色【杀】响应【酒杀】，使决战累加至 +4 并继续流转', () => {
    const { registry, state } = setupMatch({
      startingPlayerId: 'p2',
      gaoshunHand: ['wind_sha_red', 'fire_sha_red', 'earth_sha_yellow'],
      p2Hand: ['jiu_sha_red', 'fire_sha_blue'],
    });
    const attackUid = handUids(state, 'p2')[0]!;
    const [firstShaUid, secondShaUid] = handUids(state, 'gaoshun');

    const attacked = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: attackUid,
      promptId: state.pendingPrompt!.id,
    });
    expect(attacked.ok).toBe(true);
    expect(attacked.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');

    const prompt = attacked.state.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
    expect(prompt.playerId).toBe('gaoshun');
    expect(prompt.penalty).toBe(2);

    const xianzhenCombo = prompt.playableCombos.find((combo) => combo.asSlug === 'jiu_sha');
    expect(xianzhenCombo).toBeDefined();
    expect(xianzhenCombo!.cardUids).toEqual([firstShaUid, secondShaUid]);

    const responded = dispatchAction(attacked.state, registry, {
      type: 'PLAY_COMBO',
      playerId: 'gaoshun',
      cardUids: [firstShaUid!, secondShaUid!],
      asSlug: 'jiu_sha',
      promptId: prompt.id,
    });

    expect(responded.ok).toBe(true);
    const after = responded.state;
    // 禁酒 must not rewrite the 2-card 陷阵 combo: the 酒杀 chain grows 2 -> 4.
    expect(after.challenge?.active).toBe(true);
    expect(after.challenge?.penalty).toBe(4);
    expect(handUids(after, 'gaoshun')).toHaveLength(1);
    expect(after.discardPile.some((card) => card.uid === firstShaUid)).toBe(true);
    expect(after.discardPile.some((card) => card.uid === secondShaUid)).toBe(true);

    // The chain continues to the next responder with the raised penalty.
    const nextPrompt = after.pendingPrompt;
    expect(nextPrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (nextPrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected RESPOND_CHALLENGE');
    expect(nextPrompt.playerId).toBe('p2');
    expect(nextPrompt.penalty).toBe(4);
  });
});
