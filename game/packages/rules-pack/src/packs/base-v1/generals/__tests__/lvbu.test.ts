import { describe, expect, it } from 'vitest';

import type { TurnActionPrompt } from '@u3k/protocol';
import type { RulePack } from '@u3k/engine';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  queryCanPlayCard,
  validateRegistry,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { LVBU_GENERAL } from '../lvbu.js';

const LVBU_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [LVBU_GENERAL],
};

const DECK_FACES = [
  'earth_sha_green',
  'ice_sha_blue',
  'fire_sha_red',
  'water_sha_yellow',
];

/**
 * Deterministic match: `wind_sha_red` is the opening base card. p1 plays a red
 * 风杀; p2 holds a blue 风杀 (same content, other colour), a red 土杀 (same
 * colour) and a wild trick.
 */
function setupMatch(p1GeneralSlug: string | undefined) {
  const registry = composeRulePacks([LVBU_PACK]);
  expect(validateRegistry(registry)).toEqual([]);

  const deck = [
    createCardInstance('wind_sha_red', 'base_card'),
    ...DECK_FACES.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`)),
  ];

  const state = createMatchState(registry, {
    matchId: 'lvbu-wushuang',
    seed: 29,
    mode: 'uno',
    players: [
      { id: 'p1', name: '吕布', generalSlug: p1GeneralSlug },
      { id: 'p2', name: '玩家2' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  const p1 = state.players.find((player) => player.id === 'p1')!;
  const p2 = state.players.find((player) => player.id === 'p2')!;
  p1.hand = [
    createCardInstance('wind_sha_red', 'p1_red_sha'),
    createCardInstance('earth_sha_blue', 'p1_blue_sha'),
  ];
  p2.hand = [
    createCardInstance('wind_sha_blue', 'p2_blue_sha'),
    createCardInstance('earth_sha_red', 'p2_red_sha'),
    createCardInstance('nanmanruqin_wild', 'p2_wild'),
  ];

  return { registry, state };
}

function playFirstCard(
  registry: ReturnType<typeof setupMatch>['registry'],
  state: ReturnType<typeof setupMatch>['state'],
  cardUid: string,
  chosenColor?: 'red' | 'yellow' | 'blue' | 'green',
) {
  return dispatchAction(state, registry, {
    type: 'PLAY_CARD',
    playerId: 'p1',
    cardUid,
    promptId: state.pendingPrompt!.id,
    ...(chosenColor ? { chosenColor } : {}),
  });
}

describe('吕布【无双】', () => {
  it('出牌后基准牌只保留颜色：同色可出，同内容异色不可出，多色牌可出', () => {
    const { registry, state: s0 } = setupMatch('lvbu');

    const played = playFirstCard(registry, s0, 'p1_red_sha');
    expect(played.ok).toBe(true);

    const afterPlay = played.state;
    expect(afterPlay.baseCard.card?.uid).toBe('p1_red_sha');
    expect(afterPlay.baseCard.effectiveColor).toBe('red');
    expect(afterPlay.baseCard.matchContent).toBe(false);
    expect(afterPlay.logs.some((log) => log.text.includes('吕布【无双】生效，基准牌仅保留颜色'))).toBe(true);

    // 轮到下家，行动窗口的合法出牌由真实查询逻辑生成。
    expect(afterPlay.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(afterPlay.pendingPrompt?.playerId).toBe('p2');
    const prompt = afterPlay.pendingPrompt as TurnActionPrompt;

    const p2 = afterPlay.players.find((player) => player.id === 'p2')!;
    const blueSha = p2.hand.find((card) => card.uid === 'p2_blue_sha')!;
    const redSha = p2.hand.find((card) => card.uid === 'p2_red_sha')!;
    const wild = p2.hand.find((card) => card.uid === 'p2_wild')!;

    // 同内容异色（蓝风杀 vs 红风杀）不可打出。
    expect(queryCanPlayCard(afterPlay, registry, 'p2', blueSha)).toBe(false);
    expect(prompt.playableCardUids).not.toContain('p2_blue_sha');

    // 同色（红土杀）与多色牌均可打出。
    expect(queryCanPlayCard(afterPlay, registry, 'p2', redSha)).toBe(true);
    expect(queryCanPlayCard(afterPlay, registry, 'p2', wild)).toBe(true);
    expect(prompt.playableCardUids).toEqual(['p2_red_sha', 'p2_wild']);
  });

  it('非吕布出牌时基准牌内容仍然匹配，同内容异色可以打出', () => {
    const { registry, state: s0 } = setupMatch(undefined);

    const played = playFirstCard(registry, s0, 'p1_red_sha');
    expect(played.ok).toBe(true);

    const afterPlay = played.state;
    expect(afterPlay.baseCard.effectiveColor).toBe('red');
    expect(afterPlay.baseCard.matchContent).toBe(true);

    const p2 = afterPlay.players.find((player) => player.id === 'p2')!;
    const blueSha = p2.hand.find((card) => card.uid === 'p2_blue_sha')!;
    const prompt = afterPlay.pendingPrompt as TurnActionPrompt;

    expect(queryCanPlayCard(afterPlay, registry, 'p2', blueSha)).toBe(true);
    expect(prompt.playableCardUids).toEqual(['p2_blue_sha', 'p2_red_sha', 'p2_wild']);
  });

  it('选色多色牌（无中生有）结算后同样只保留颜色', () => {
    const { registry, state: s0 } = setupMatch('lvbu');
    const p1 = s0.players.find((player) => player.id === 'p1')!;
    p1.hand = [
      createCardInstance('wuzhongshengyou_wild', 'p1_wuzhong'),
      createCardInstance('earth_sha_blue', 'p1_blue_sha'),
    ];

    const played = playFirstCard(registry, s0, 'p1_wuzhong', 'red');
    expect(played.ok).toBe(true);

    const afterPlay = played.state;
    expect(afterPlay.baseCard.card?.uid).toBe('p1_wuzhong');
    expect(afterPlay.baseCard.effectiveColor).toBe('red');
    expect(afterPlay.baseCard.matchContent).toBe(false);
  });
});
