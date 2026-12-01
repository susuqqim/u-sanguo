import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  type EngineState,
  type EventHook,
  type GameEvent,
  type RulePack,
} from '@u3k/engine';
import type { ChooseCardsPrompt, ChooseTargetPrompt, PlayerId } from '@u3k/protocol';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { GANNING_GENERAL } from '../ganning.js';

type DiscardEvent = Extract<GameEvent, { type: 'DISCARD_CARDS' }>;

const DECK_DEF_IDS = [
  'wind_sha_red',
  'earth_sha_yellow',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
  'wind_sha_blue',
  'earth_sha_green',
];

interface MatchSetup {
  p1Hand: string[];
  p2Hand: string[];
  p3Hand: string[];
  /** Players that declare 无双 before the scenario starts (must hold ≤ 1 card). */
  declareWushuang?: PlayerId[];
}

function hand(owner: string, defIds: string[]) {
  return defIds.map((defId, index) => createCardInstance(defId, `${owner}_${index}_${defId}`));
}

function createGanningMatch(setup: MatchSetup) {
  const discardEvents: DiscardEvent[] = [];

  const recorder: EventHook = {
    id: 'test:record-discard',
    sourceId: 'test',
    phase: 'APPLY',
    eventTypes: ['DISCARD_CARDS'],
    priority: 1000,
    when: () => true,
    run: (_state, frame) => {
      if (frame.event.type === 'DISCARD_CARDS') discardEvents.push(frame.event);
    },
  };

  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [GANNING_GENERAL],
    globalHooks: [...(BASE_U3K_RULE_PACK.globalHooks ?? []), recorder],
  };
  const registry = composeRulePacks([pack]);

  const deck = DECK_DEF_IDS.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`));
  let state: EngineState = createMatchState(registry, {
    matchId: 'ganning_qixi',
    seed: 20261201,
    mode: 'uno',
    players: [
      { id: 'p1', name: '甘宁', generalSlug: 'ganning' },
      { id: 'p2', name: 'p2' },
      { id: 'p3', name: 'p3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  state.players[0]!.hand = hand('p1', setup.p1Hand);
  state.players[1]!.hand = hand('p2', setup.p2Hand);
  state.players[2]!.hand = hand('p3', setup.p3Hand);

  for (const playerId of setup.declareWushuang ?? []) {
    const declared = dispatchAction(state, registry, { type: 'DECLARE_WUSHUANG', playerId });
    if (!declared.ok) throw new Error(`declare wushuang failed: ${declared.error}`);
    state = declared.state;
  }

  return { registry, state, discardEvents };
}

function playWildCard(registry: ReturnType<typeof composeRulePacks>, state: EngineState) {
  const ganning = state.players.find((player) => player.id === 'p1')!;
  const wild = ganning.hand.find((card) => card.slug === 'wuzhongshengyou');
  if (!wild) throw new Error('p1 is missing 无中生有');
  return dispatchAction(state, registry, {
    type: 'PLAY_CARD',
    playerId: 'p1',
    cardUid: wild.uid,
    chosenColor: 'red',
    promptId: state.pendingPrompt!.id,
  });
}

describe('GANNING_GENERAL', () => {
  it('exposes ganning info and a single AFTER hook for 奇袭', () => {
    expect(GANNING_GENERAL.info).toBe(GENERAL_MAP['ganning']);
    expect(GANNING_GENERAL.skills.map((skill) => skill.id)).toEqual(['ganning.qixi']);

    const skill = GANNING_GENERAL.skills[0]!;
    expect(skill.generalSlug).toBe('ganning');
    expect(skill.type).toBe('normal');
    expect(skill.hooks?.[0]).toMatchObject({
      phase: 'AFTER',
      priority: 50,
      eventTypes: ['PLAY_CARD'],
    });
    expect(skill.continuations?.[0]?.key).toBe('skill:ganning.qixi:target');
  });

  it('offers every non-wushuang opponent as a target and lets Ganning pick a blind card index to discard', () => {
    const match = createGanningMatch({
      p1Hand: ['wuzhongshengyou_wild', 'fire_sha_blue', 'wind_sha_red'],
      p2Hand: ['earth_sha_green', 'water_sha_blue', 'ice_sha_red'],
      p3Hand: ['thunder_sha_yellow', 'fire_sha_red'],
    });
    const p2UidsBefore = match.state.players[1]!.hand.map((card) => card.uid);

    const played = playWildCard(match.registry, match.state);
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const prompt = played.state.pendingPrompt as ChooseTargetPrompt;
    expect(prompt.playerId).toBe('p1');
    expect(prompt.eligiblePlayerIds).toEqual(['p2', 'p3']);
    expect(prompt.minCount).toBe(0);
    expect(prompt.maxCount).toBe(1);
    expect(prompt.canPass).toBe(true);

    const targeted = dispatchAction(played.state, match.registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: prompt.id,
      targetIds: ['p2'],
    });
    expect(targeted.ok).toBe(true);
    expect(targeted.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');

    // Second step: opaque blind slot picker (`blind:0..2`), leaking zero card identities.
    const blindPrompt = targeted.state.pendingPrompt as ChooseCardsPrompt;
    expect(blindPrompt.playerId).toBe('p1');
    expect(blindPrompt.purpose).toBe('qixi_blind_discard');
    expect(blindPrompt.blindTargetId).toBe('p2');
    expect(blindPrompt.eligibleCardUids).toEqual(['blind:0', 'blind:1', 'blind:2']);
    expect(blindPrompt.minCount).toBe(1);
    expect(blindPrompt.maxCount).toBe(1);

    // Pick index 1 (the second blind card = water_sha_blue).
    const responded = dispatchAction(targeted.state, match.registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: blindPrompt.id,
      cardUids: ['blind:1'],
    });
    expect(responded.ok).toBe(true);

    const p2After = responded.state.players[1]!;
    expect(p2After.hand).toHaveLength(2);
    expect(p2After.hand.map((card) => card.uid)).toEqual([p2UidsBefore[0], p2UidsBefore[2]]);

    expect(match.discardEvents).toHaveLength(1);
    const discard = match.discardEvents[0]!;
    expect(discard.playerId).toBe('p2');
    expect(discard.cause).toBe('other_effect');
    expect(discard.sourcePlayerId).toBe('p1');
    expect(discard.sourceEffectId).toBe('ganning.qixi');
    expect(discard.cardUids).toEqual([p2UidsBefore[1]]);
    expect(responded.state.discardPile.some((card) => card.uid === p2UidsBefore[1])).toBe(true);
  });

  it('excludes players who have already declared 无双 from the target list', () => {
    const match = createGanningMatch({
      p1Hand: ['wuzhongshengyou_wild', 'wind_sha_red'],
      p2Hand: ['earth_sha_green', 'water_sha_blue'],
      p3Hand: ['thunder_sha_yellow'],
      declareWushuang: ['p3'],
    });
    expect(match.state.players[2]!.wushuangDeclared).toBe(true);

    const played = playWildCard(match.registry, match.state);
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const prompt = played.state.pendingPrompt as ChooseTargetPrompt;
    expect(prompt.eligiblePlayerIds).toEqual(['p2']);
    expect(prompt.eligiblePlayerIds).not.toContain('p3');
  });

  it('does not prompt when every other player is wushuang or has no hand', () => {
    const match = createGanningMatch({
      p1Hand: ['wuzhongshengyou_wild', 'wind_sha_red'],
      p2Hand: ['earth_sha_green'],
      p3Hand: ['thunder_sha_yellow'],
      declareWushuang: ['p2', 'p3'],
    });

    const played = playWildCard(match.registry, match.state);
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).not.toBe('CHOOSE_TARGET');
    expect(match.discardEvents).toEqual([]);
  });

  it('does not trigger when the played card is monochrome', () => {
    const match = createGanningMatch({
      p1Hand: ['fire_sha_red', 'wind_sha_red', 'water_sha_blue'],
      p2Hand: ['earth_sha_green', 'ice_sha_red'],
      p3Hand: ['thunder_sha_yellow'],
    });
    const p2HandBefore = match.state.players[1]!.hand.map((card) => card.uid);
    const sha = match.state.players[0]!.hand.find((card) => card.slug === 'fire_sha');

    const played = dispatchAction(match.state, match.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: sha!.uid,
      promptId: match.state.pendingPrompt!.id,
    });

    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(played.state.pendingPrompt?.playerId).toBe('p2');
    expect(match.discardEvents).toEqual([]);
    expect(played.state.players[1]!.hand.map((card) => card.uid)).toEqual(p2HandBefore);
  });

  it('allows the Ganning player to pass on 奇袭', () => {
    const match = createGanningMatch({
      p1Hand: ['wuzhongshengyou_wild', 'fire_sha_blue', 'wind_sha_red'],
      p2Hand: ['earth_sha_green', 'water_sha_blue', 'ice_sha_red'],
      p3Hand: ['thunder_sha_yellow', 'fire_sha_red'],
    });

    const played = playWildCard(match.registry, match.state);
    expect(played.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const passed = dispatchAction(played.state, match.registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: played.state.pendingPrompt!.id,
    });
    expect(passed.ok).toBe(true);
    expect(match.discardEvents).toEqual([]);
    expect(passed.state.players[1]!.hand).toHaveLength(3);
  });
});
