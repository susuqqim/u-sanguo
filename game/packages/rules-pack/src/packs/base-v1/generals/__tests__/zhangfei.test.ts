import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  queryCanPlayCard,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';
import type { TurnActionPrompt } from '@u3k/protocol';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { ZHANGFEI_GENERAL } from '../zhangfei.js';

const DECK_DEF_IDS = ['wind_sha_red', 'earth_sha_yellow', 'fire_sha_blue', 'water_sha_green'];

function hand(owner: string, defIds: string[]) {
  return defIds.map((defId, index) => createCardInstance(defId, `${owner}_${index}_${defId}`));
}

function createZhangfeiMatch(p1Hand: string[]) {
  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [ZHANGFEI_GENERAL],
  };
  const registry = composeRulePacks([pack]);

  const deck = DECK_DEF_IDS.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`));
  const state = createMatchState(registry, {
    matchId: 'zhangfei_paoxiao',
    seed: 20261201,
    mode: 'uno',
    players: [
      { id: 'p1', name: '张飞', generalSlug: 'zhangfei' },
      { id: 'p2', name: 'p2' },
      { id: 'p3', name: 'p3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  state.players[0]!.hand = hand('p1', p1Hand);
  state.players[1]!.hand = hand('p2', ['earth_sha_green']);
  state.players[2]!.hand = hand('p3', ['water_sha_blue']);

  return { registry, state };
}

function cardOf(state: EngineState, slug: string, color?: string) {
  const card = state.players[0]!.hand.find(
    (held) => held.slug === slug && (color === undefined || held.baseColor === color),
  );
  if (!card) throw new Error(`p1 has no ${color ?? ''} ${slug}`);
  return card;
}

function playFromHand(registry: EngineRegistry, state: EngineState, cardUid: string) {
  return dispatchAction(state, registry, {
    type: 'PLAY_CARD',
    playerId: 'p1',
    cardUid,
    promptId: state.pendingPrompt!.id,
  });
}

function paoxiaoLogs(state: EngineState) {
  return state.logs.filter((entry) => entry.effectSource === 'zhangfei.paoxiao');
}

describe('ZHANGFEI_GENERAL', () => {
  it('exposes zhangfei info, an AFTER PLAY_CARD hook and an L3 play modifier', () => {
    expect(ZHANGFEI_GENERAL.info).toBe(GENERAL_MAP['zhangfei']);
    expect(ZHANGFEI_GENERAL.skills.map((skill) => skill.id)).toEqual(['zhangfei.paoxiao']);

    const skill = ZHANGFEI_GENERAL.skills[0]!;
    expect(skill.generalSlug).toBe('zhangfei');
    expect(skill.name).toBe('咆哮');
    expect(skill.hooks?.[0]).toMatchObject({
      phase: 'AFTER',
      priority: 60,
      eventTypes: ['PLAY_CARD'],
    });
    expect(skill.ruleModifiers?.[0]).toMatchObject({
      layer: 'L3_PLAY_MATCHING',
    });
  });
});

describe('张飞【咆哮】', () => {
  it('opens an extra play window after an elemental 杀 and only allows the same element', () => {
    const { registry, state } = createZhangfeiMatch([
      'fire_sha_red',
      'fire_sha_blue',
      'wind_sha_red',
      'tao_red',
    ]);

    const played = playFromHand(registry, state, cardOf(state, 'fire_sha', 'red').uid);
    expect(played.ok).toBe(true);

    // Still 张飞's turn, but now on the 咆哮 extra-play window.
    expect(played.state.currentPlayerId).toBe('p1');
    expect(played.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(played.state.pendingPrompt?.playerId).toBe('p1');
    expect(played.state.turnState.playedCardCount).toBe(1);

    const zhangfei = played.state.players[0]!;
    expect(zhangfei.turnFlags.paoxiaoActive).toBe(true);
    expect(zhangfei.turnFlags.paoxiaoElement).toBe('fire');
    expect(paoxiaoLogs(played.state)).toHaveLength(1);

    const blueFire = cardOf(played.state, 'fire_sha', 'blue');
    const wind = cardOf(played.state, 'wind_sha', 'red');
    const tao = cardOf(played.state, 'tao', 'red');

    // Same element, different colour is allowed.
    expect(queryCanPlayCard(played.state, registry, 'p1', blueFire)).toBe(true);
    // Other elements and non-杀 faces are locked out of the extra window.
    expect(queryCanPlayCard(played.state, registry, 'p1', wind)).toBe(false);
    expect(queryCanPlayCard(played.state, registry, 'p1', tao)).toBe(false);

    const prompt = played.state.pendingPrompt as TurnActionPrompt;
    expect(prompt.playableCardUids).toEqual([blueFire.uid]);
  });

  it('lets 张飞 play a blue 火杀 as the extra 杀 and then ends the turn (no infinite loop)', () => {
    const { registry, state } = createZhangfeiMatch([
      'fire_sha_red',
      'fire_sha_blue',
      'wind_sha_red',
      'tao_red',
    ]);

    const first = playFromHand(registry, state, cardOf(state, 'fire_sha', 'red').uid);
    expect(first.ok).toBe(true);

    const blueFire = cardOf(first.state, 'fire_sha', 'blue');
    const second = playFromHand(registry, first.state, blueFire.uid);
    expect(second.ok).toBe(true);

    // 咆哮 was consumed: no third play window, the turn passed to p2.
    expect(second.state.currentPlayerId).toBe('p2');
    expect(second.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(second.state.pendingPrompt?.playerId).toBe('p2');
    expect(second.state.turnState.extraPlaysAllowed).toBe(0);
    // Turn start clears per-turn flags for everyone.
    expect(second.state.players[0]!.turnFlags).toEqual({});
    expect(paoxiaoLogs(second.state)).toHaveLength(2);
  });

  it('allows 张飞 to PASS on the extra play window and end the turn', () => {
    const { registry, state } = createZhangfeiMatch([
      'fire_sha_red',
      'fire_sha_blue',
      'wind_sha_red',
      'tao_red',
    ]);

    const played = playFromHand(registry, state, cardOf(state, 'fire_sha', 'red').uid);
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.playerId).toBe('p1');

    const passed = dispatchAction(played.state, registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: played.state.pendingPrompt!.id,
    });
    expect(passed.ok).toBe(true);
    expect(passed.state.currentPlayerId).toBe('p2');
    expect(passed.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('does not arm 咆哮 when no same-element 杀 is left in hand', () => {
    const { registry, state } = createZhangfeiMatch(['fire_sha_red', 'wind_sha_red', 'tao_red']);

    const played = playFromHand(registry, state, cardOf(state, 'fire_sha', 'red').uid);
    expect(played.ok).toBe(true);

    expect(played.state.currentPlayerId).toBe('p2');
    expect(played.state.pendingPrompt?.playerId).toBe('p2');
    expect(played.state.turnState.extraPlaysAllowed).toBe(0);
    expect(paoxiaoLogs(played.state)).toHaveLength(0);
  });

  it('does not arm 咆哮 for a 酒杀 that opens a 决战', () => {
    const { registry, state } = createZhangfeiMatch(['jiu_red', 'fire_sha_red', 'fire_sha_blue']);

    const jiu = cardOf(state, 'jiu', 'red');
    const fireSha = cardOf(state, 'fire_sha', 'red');
    const played = dispatchAction(state, registry, {
      type: 'PLAY_COMBO',
      playerId: 'p1',
      cardUids: [jiu.uid, fireSha.uid],
      asSlug: 'jiu_sha',
      promptId: state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);
    expect(played.state.challenge?.active).toBe(true);

    // 决战 overrides 咆哮: p2 answers the 酒杀 instead of 张飞 getting an extra play.
    expect(played.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(played.state.pendingPrompt?.playerId).toBe('p2');
    expect(played.state.turnState.extraPlaysAllowed).toBe(0);
    expect(paoxiaoLogs(played.state)).toHaveLength(0);
  });
});
