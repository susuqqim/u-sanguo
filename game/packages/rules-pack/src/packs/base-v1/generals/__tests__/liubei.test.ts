import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  type EngineRegistry,
  type EngineState,
  type EventHook,
  type GameEvent,
  type GeneralPlugin,
  type RulePack,
} from '@u3k/engine';
import type { ChooseTargetPrompt, RespondSubstitutePrompt } from '@u3k/protocol';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { LIUBEI_GENERAL } from '../liubei.js';

type PlayCardEvent = Extract<GameEvent, { type: 'PLAY_CARD' }>;

/**
 * 蜀 allies only need their catalog info here: 激将 keys off
 * `general.faction === 'shu'`, and wiring in the full 关羽/张飞 plugins would
 * add their own modifiers (武圣/咆哮) to the playability maths under test.
 */
const GUANYU_ALLY: GeneralPlugin = { info: GENERAL_MAP['guanyu']!, skills: [] };
const ZHANGFEI_ALLY: GeneralPlugin = { info: GENERAL_MAP['zhangfei']!, skills: [] };

const DECK_FACES = [
  'wind_sha_red',
  'earth_sha_yellow',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
];

function hand(owner: string, defIds: string[]) {
  return defIds.map((defId, index) => createCardInstance(defId, `${owner}_${index}_${defId}`));
}

function createLiubeiMatch(hands: { p1: string[]; p2?: string[]; p3?: string[] }) {
  const playedEvents: PlayCardEvent[] = [];
  const recorder: EventHook = {
    id: 'test:record-play',
    sourceId: 'test',
    phase: 'APPLY',
    eventTypes: ['PLAY_CARD'],
    priority: 1000,
    when: () => true,
    run: (_state, frame) => {
      if (frame.event.type === 'PLAY_CARD') playedEvents.push(frame.event);
    },
  };

  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [LIUBEI_GENERAL, GUANYU_ALLY, ZHANGFEI_ALLY],
    globalHooks: [...(BASE_U3K_RULE_PACK.globalHooks ?? []), recorder],
  };
  const registry = composeRulePacks([pack]);

  const deck = DECK_FACES.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`));
  const state = createMatchState(registry, {
    matchId: 'liubei_rende_jijiang',
    seed: 424242,
    mode: 'uno',
    players: [
      { id: 'p1', name: '刘备', generalSlug: 'liubei' },
      { id: 'p2', name: '关羽', generalSlug: 'guanyu' },
      { id: 'p3', name: '张飞', generalSlug: 'zhangfei' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  state.players[0]!.hand = hand('p1', hands.p1);
  state.players[1]!.hand = hand('p2', hands.p2 ?? []);
  state.players[2]!.hand = hand('p3', hands.p3 ?? []);

  return { registry, state, playedEvents };
}

function activate(
  registry: EngineRegistry,
  state: EngineState,
  skillId: string,
  targetIds?: string[],
) {
  return dispatchAction(state, registry, {
    type: 'ACTIVATE_SKILL',
    playerId: 'p1',
    skillId,
    ...(targetIds !== undefined ? { targetIds } : {}),
    promptId: state.pendingPrompt!.id,
  });
}

describe('LIUBEI_GENERAL', () => {
  it('exposes 刘备 with 仁德 (limited) and 激将 active skills', () => {
    expect(LIUBEI_GENERAL.info).toBe(GENERAL_MAP['liubei']);
    expect(LIUBEI_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'liubei.rende',
      'liubei.jijiang',
    ]);

    const rende = LIUBEI_GENERAL.skills[0]!;
    expect(rende.type).toBe('limited');
    expect(rende.activeSkill?.isLimited).toBe(true);
    expect(rende.continuations?.[0]?.key).toBe('skill:liubei.rende:target');

    const jijiang = LIUBEI_GENERAL.skills[1]!;
    expect(jijiang.activeSkill?.skillId).toBe('liubei.jijiang');
    expect(jijiang.continuations?.[0]?.key).toBe('skill:liubei.jijiang:respond');
  });
});

describe('刘备【仁德】', () => {
  it('cannot be activated with fewer than 4 hand cards', () => {
    const { registry, state } = createLiubeiMatch({ p1: ['tao_red', 'tao_blue', 'jiu_red'] });
    const rende = registry.skills.get('liubei.rende')!;
    const helpers = createEngineHelpers(state, registry);

    expect(rende.activeSkill!.canActivate(state, 'p1', helpers)).toBe(false);

    const attempted = activate(registry, state, 'liubei.rende');
    expect(attempted.ok).toBe(false);
    expect(attempted.state.players[0]!.hand).toHaveLength(3);
  });

  it('picks a target, gives 2 random distinct cards once, then returns to the action window', () => {
    const { registry, state } = createLiubeiMatch({
      p1: ['tao_red', 'tao_blue', 'jiu_red', 'wind_sha_blue', 'earth_sha_green'],
      p2: ['water_sha_blue'],
      p3: ['thunder_sha_yellow'],
    });
    const p1Before = state.players[0]!.hand.map((card) => card.uid);
    const p2Before = state.players[1]!.hand.map((card) => card.uid);
    expect(state.baseCard.card?.slug).toBe('wind_sha');

    const activated = activate(registry, state, 'liubei.rende');
    expect(activated.ok).toBe(true);
    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const prompt = activated.state.pendingPrompt as ChooseTargetPrompt;
    expect(prompt.playerId).toBe('p1');
    expect(prompt.eligiblePlayerIds).toEqual(['p2', 'p3']);
    expect(prompt.minCount).toBe(1);
    expect(prompt.maxCount).toBe(1);
    expect(prompt.canPass).toBe(false);
    expect(activated.state.players[0]!.usedLimitedSkills).toContain('liubei.rende');

    const transferred = dispatchAction(activated.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: activated.state.pendingPrompt!.id,
      targetIds: ['p2'],
    });
    expect(transferred.ok).toBe(true);

    const p1After = transferred.state.players[0]!.hand.map((card) => card.uid);
    const p2After = transferred.state.players[1]!.hand.map((card) => card.uid);
    const gained = p2After.filter((uid) => !p2Before.includes(uid));

    expect(p1After).toHaveLength(3);
    expect(gained).toHaveLength(2);
    expect(new Set(gained).size).toBe(2);
    expect(gained.every((uid) => p1Before.includes(uid))).toBe(true);

    // 仁德 is a limited skill: the post-transfer action window no longer offers it.
    expect(transferred.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(transferred.state.pendingPrompt?.playerId).toBe('p1');

    const again = dispatchAction(transferred.state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'liubei.rende',
      promptId: transferred.state.pendingPrompt!.id,
    });
    expect(again.ok).toBe(false);
  });

  it('resolves immediately when the target is supplied on activation', () => {
    const { registry, state } = createLiubeiMatch({
      p1: ['tao_red', 'tao_blue', 'jiu_red', 'wind_sha_blue'],
      p2: ['water_sha_blue'],
    });
    const p2Before = state.players[1]!.hand.map((card) => card.uid);

    const activated = activate(registry, state, 'liubei.rende', ['p2']);
    expect(activated.ok).toBe(true);
    expect(activated.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(activated.state.players[0]!.hand).toHaveLength(2);
    expect(
      activated.state.players[1]!.hand.filter((card) => !p2Before.includes(card.uid)),
    ).toHaveLength(2);
  });
});

describe('刘备【激将】', () => {
  it('asks 蜀 allies in flow order and plays the supplied 杀 as 刘备, updating the base card', () => {
    const { registry, state, playedEvents } = createLiubeiMatch({
      p1: ['tao_red', 'wind_sha_blue'],
      p2: ['earth_sha_red'],
      p3: ['fire_sha_blue'],
    });

    const activated = activate(registry, state, 'liubei.jijiang');
    expect(activated.ok).toBe(true);
    expect(activated.state.pendingPrompt?.kind).toBe('RESPOND_SUBSTITUTE');

    const prompt = activated.state.pendingPrompt as RespondSubstitutePrompt;
    expect(prompt.playerId).toBe('p2');
    expect(prompt.requesterId).toBe('p1');
    expect(prompt.skillId).toBe('liubei.jijiang');
    expect(prompt.requestedSlug).toBe('sha');
    expect(prompt.requiredColor).toBe('red');
    expect(prompt.canPass).toBe(true);

    const allySha = activated.state.players[1]!.hand[0]!;
    expect(prompt.eligibleCardUids).toEqual([allySha.uid]);

    const substituted = dispatchAction(activated.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: allySha.uid,
      promptId: activated.state.pendingPrompt!.id,
    });
    expect(substituted.ok).toBe(true);

    // The ally's card is spent, 刘备's own hand is untouched.
    expect(substituted.state.players[1]!.hand).toHaveLength(0);
    expect(substituted.state.players[0]!.hand).toHaveLength(2);
    expect(substituted.state.discardPile.map((card) => card.uid)).toContain(allySha.uid);

    // The play is emitted as 刘备's virtual 杀 and becomes the new base card.
    const virtualPlay = playedEvents.at(-1)!;
    expect(virtualPlay.playerId).toBe('p1');
    expect(virtualPlay.cardUids).toEqual([allySha.uid]);
    expect(virtualPlay.asSlug).toBe('earth_sha');
    expect(virtualPlay.isVirtual).toBe(true);
    expect(virtualPlay.isSubstituteFor).toBe('p1');
    expect(virtualPlay.countTowardsTurnPlay).toBe(true);
    expect(virtualPlay.sourceEffectId).toBe('liubei.jijiang');

    expect(substituted.state.baseCard.card?.uid).toBe(allySha.uid);
    expect(substituted.state.baseCard.card?.slug).toBe('earth_sha');
    expect(substituted.state.baseCard.effectiveColor).toBe('red');
    expect(substituted.state.currentPlayerId).toBe('p2');
  });

  it('accepts a RESPOND_CARDS answer from the ally', () => {
    const { registry, state, playedEvents } = createLiubeiMatch({
      p1: ['tao_red', 'wind_sha_blue'],
      p2: ['earth_sha_red'],
    });

    const activated = activate(registry, state, 'liubei.jijiang');
    expect(activated.state.pendingPrompt?.kind).toBe('RESPOND_SUBSTITUTE');
    const allySha = activated.state.players[1]!.hand[0]!;

    const substituted = dispatchAction(activated.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p2',
      promptId: activated.state.pendingPrompt!.id,
      cardUids: [allySha.uid],
    });
    expect(substituted.ok).toBe(true);
    expect(playedEvents.at(-1)?.playerId).toBe('p1');
    expect(playedEvents.at(-1)?.cardUids).toEqual([allySha.uid]);
  });

  it('falls back to 刘备\'s own action window when every 蜀 ally declines', () => {
    const { registry, state, playedEvents } = createLiubeiMatch({
      p1: ['tao_red', 'wind_sha_blue'],
      p2: ['earth_sha_red'],
      p3: ['wind_sha_red'],
    });

    const first = activate(registry, state, 'liubei.jijiang');
    const firstPrompt = first.state.pendingPrompt as RespondSubstitutePrompt;
    expect(firstPrompt.playerId).toBe('p2');

    const declinedFirst = dispatchAction(first.state, registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: first.state.pendingPrompt!.id,
    });
    expect(declinedFirst.ok).toBe(true);
    const secondPrompt = declinedFirst.state.pendingPrompt as RespondSubstitutePrompt;
    expect(secondPrompt.kind).toBe('RESPOND_SUBSTITUTE');
    expect(secondPrompt.playerId).toBe('p3');

    const declinedAll = dispatchAction(declinedFirst.state, registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: declinedFirst.state.pendingPrompt!.id,
    });
    expect(declinedAll.ok).toBe(true);

    // Back to 刘备, still before his first play, no substitute play happened.
    expect(declinedAll.state.currentPlayerId).toBe('p1');
    expect(declinedAll.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(declinedAll.state.pendingPrompt?.playerId).toBe('p1');
    expect(declinedAll.state.turnState.playedCardCount).toBe(0);
    expect(declinedAll.state.turnState.extraPlaysAllowed).toBe(0);
    expect(playEventsFor(playedEvents, 'p1')).toHaveLength(0);
    expect(declinedAll.state.players[1]!.hand).toHaveLength(1);
    expect(declinedAll.state.players[2]!.hand).toHaveLength(1);
  });

  it('is unavailable after 刘备 already played, but available as a duel responder', () => {
    const { registry, state } = createLiubeiMatch({
      p1: ['tao_red', 'wind_sha_blue'],
      p2: ['earth_sha_red'],
    });
    const jijiang = registry.skills.get('liubei.jijiang')!;
    const helpers = createEngineHelpers(state, registry);

    expect(jijiang.activeSkill!.canActivate(state, 'p1', helpers)).toBe(true);

    state.turnState.playedCardCount = 1;
    expect(jijiang.activeSkill!.canActivate(state, 'p1', helpers)).toBe(false);

    state.turnState.playedCardCount = 0;
    state.challenge = {
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'p2',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    };
    // 刘备是这场决战的响应者：【激将】仍可发动。
    expect(jijiang.activeSkill!.canActivate(state, 'p1', helpers)).toBe(true);
  });
});

function playEventsFor(events: PlayCardEvent[], playerId: string): PlayCardEvent[] {
  return events.filter((event) => event.playerId === playerId);
}
