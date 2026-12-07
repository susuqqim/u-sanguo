import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';
import type { ClientAction, PlayerId } from '@u3k/protocol';

import { createCardInstance } from '../../../../assets/asset-loader.js';
import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { CAOREN_GENERAL } from '../caoren.js';

const JUSHOU_SKILL_ID = 'caoren.jushou';
const PLAYER_IDS: PlayerId[] = ['p1', 'p2', 'p3', 'p4'];

const CAOREN_PACK: RulePack = { ...BASE_U3K_RULE_PACK, generals: [CAOREN_GENERAL] };

/** First deck entry becomes the opening base card: a yellow 土杀. */
const OPENING_DECK = [
  'earth_sha_yellow',
  'wind_sha_red',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
];

interface TestMatch {
  registry: EngineRegistry;
  state: EngineState;
}

function createCaorenMatch(caorenId: PlayerId | null = 'p1'): TestMatch {
  const registry = composeRulePacks([CAOREN_PACK]);
  const state = createMatchState(registry, {
    matchId: 'caoren_match',
    seed: 2026,
    mode: 'uno',
    players: PLAYER_IDS.map((id) => ({
      id,
      name: id,
      generalSlug: id === caorenId ? 'caoren' : undefined,
    })),
    customDeck: OPENING_DECK.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`)),
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  state.currentPlayerId = 'p1';
  for (const player of state.players) {
    player.hand = [createCardInstance('water_sha_green', `${player.id}_filler`)];
  }
  // 曹仁's answers for the double-response turn.
  playerOf(state, 'p1').hand.push(
    createCardInstance('earth_sha_red', 'p1_fire'),
    createCardInstance('earth_sha_blue', 'p1_ice'),
  );
  return { registry, state };
}

function playerOf(state: EngineState, playerId: PlayerId) {
  const player = state.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`missing player ${playerId}`);
  return player;
}

function act(registry: EngineRegistry, state: EngineState, action: ClientAction): EngineState {
  const result = dispatchAction(state, registry, action);
  if (!result.ok) throw new Error(result.error);
  return result.state;
}

function currentPrompt(state: EngineState) {
  const prompt = state.pendingPrompt;
  if (prompt?.kind !== 'TURN_ACTION') throw new Error(`expected TURN_ACTION, got ${prompt?.kind}`);
  return prompt;
}

/** 据守 from the opening action window, then let p2/p3/p4 pass back to 曹仁. */
function reachDoubleResponseTurn(test: TestMatch): EngineState {
  let state = act(test.registry, test.state, {
    type: 'ACTIVATE_SKILL',
    playerId: 'p1',
    skillId: JUSHOU_SKILL_ID,
  });

  for (const playerId of ['p2', 'p3', 'p4'] as PlayerId[]) {
    const prompt = currentPrompt(state);
    expect(prompt.playerId).toBe(playerId);
    state = act(test.registry, state, { type: 'PASS', playerId, promptId: prompt.id });
  }

  return state;
}

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('CAOREN_GENERAL', () => {
  it('exports 曹仁 with the limited 据守 skill', () => {
    expect(CAOREN_GENERAL.info.slug).toBe('caoren');
    expect(CAOREN_GENERAL.info.nameCn).toBe('曹仁');
    expect(CAOREN_GENERAL.info.faction).toBe('wei');

    expect(CAOREN_GENERAL.skills).toHaveLength(1);
    const [jushou] = CAOREN_GENERAL.skills;
    expect(jushou?.id).toBe(JUSHOU_SKILL_ID);
    expect(jushou?.generalSlug).toBe('caoren');
    expect(jushou?.name).toBe('据守');
    expect(jushou?.type).toBe('limited');

    const active = jushou?.activeSkill;
    expect(active?.skillId).toBe(JUSHOU_SKILL_ID);
    expect(active?.isLimited).toBe(true);
    expect(typeof active?.canActivate).toBe('function');
    expect(typeof active?.onActivate).toBe('function');
  });

  it('declares the double-response hooks on the required events', () => {
    const hooks = CAOREN_GENERAL.skills[0]?.hooks ?? [];
    const byId = new Map(hooks.map((hook) => [hook.id, hook]));

    expect(byId.get('skill:caoren.jushou:snapshot_turn_start')).toMatchObject({
      phase: 'BEFORE',
      eventTypes: ['TURN_START'],
    });
    expect(byId.get('skill:caoren.jushou:first_response_play')).toMatchObject({
      phase: 'AFTER',
      eventTypes: ['PLAY_CARD'],
    });
    expect(byId.get('skill:caoren.jushou:first_response_draw')).toMatchObject({
      phase: 'AFTER',
      eventTypes: ['DRAW_CARDS'],
    });
    expect(byId.get('skill:caoren.jushou:turn_end')).toMatchObject({
      phase: 'BEFORE',
      eventTypes: ['TURN_END'],
    });
  });
});

// ---------------------------------------------------------------------------
// 据守 activation
// ---------------------------------------------------------------------------

describe('据守 activation', () => {
  it('flips 曹仁, skips the current turn immediately and marks the skill used', () => {
    const test = createCaorenMatch();

    const state = act(test.registry, test.state, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: JUSHOU_SKILL_ID,
    });

    const caoren = playerOf(state, 'p1');
    expect(caoren.isFlipped).toBe(true);
    expect(caoren.matchFlags['jushouPendingDouble']).toBe(true);
    expect(caoren.usedLimitedSkills).toContain(JUSHOU_SKILL_ID);

    // The turn was skipped: p2 is up right away.
    expect(state.currentPlayerId).toBe('p2');
    expect(state.turnNumber).toBe(1);
    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(state.pendingPrompt?.playerId).toBe('p2');
    expect(state.logs.some((entry) => entry.effectSource === JUSHOU_SKILL_ID)).toBe(true);

    // The limited skill cannot be offered again.
    const active = CAOREN_GENERAL.skills[0]!.activeSkill!;
    const helpers = createEngineHelpers(state, test.registry);
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
  });

  it('gates activation on turn ownership, a clean action window and the limited marker', () => {
    const test = createCaorenMatch();
    const state = test.state;
    const helpers = createEngineHelpers(state, test.registry);
    const active = CAOREN_GENERAL.skills[0]!.activeSkill!;

    expect(active.canActivate(state, 'p1', helpers)).toBe(true);
    expect(active.canActivate(state, 'p2', helpers)).toBe(false);

    state.turnState.playedCardCount = 1;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.turnState.playedCardCount = 0;

    state.turnState.drewCardCount = 1;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.turnState.drewCardCount = 0;

    state.turnState.doubleResponseStage = 1;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.turnState.doubleResponseStage = 0;

    state.challenge = {
      active: true,
      kind: 'duel',
      penalty: 2,
      sourcePlayerId: 'p2',
      lastCardSlug: 'jue_dou',
      onlyWeijisifuAllowed: false,
    };
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.challenge = null;

    expect(active.canActivate(state, 'p1', helpers)).toBe(true);
    playerOf(state, 'p1').usedLimitedSkills.push(JUSHOU_SKILL_ID);
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Double-response turn
// ---------------------------------------------------------------------------

describe('据守 double-response turn', () => {
  it('unflips 曹仁, enters stage 1 and answers twice before handing over', () => {
    const test = createCaorenMatch();
    let state = reachDoubleResponseTurn(test);

    const caoren = playerOf(state, 'p1');
    expect(state.currentPlayerId).toBe('p1');
    expect(caoren.isFlipped).toBe(false);
    expect(caoren.matchFlags['jushouPendingDouble']).toBeUndefined();
    expect(state.turnState.doubleResponseStage).toBe(1);
    expect(currentPrompt(state).playerId).toBe('p1');

    const openingBase = state.baseCard;
    expect(openingBase.card?.slug).toBe('earth_sha');
    expect(openingBase.effectiveColor).toBe('yellow');

    // First response: 红色【土杀】与黄色【土杀】基准牌内容相同，合法。
    state = act(test.registry, state, { type: 'PLAY_CARD', playerId: 'p1', cardUid: 'p1_fire' });

    expect(state.turnState.doubleResponseStage).toBe(2);
    // The action window is reopened for the second response.
    expect(currentPrompt(state).playerId).toBe('p1');
    // The base card is restored to the turn-opening card for the second answer.
    expect(state.baseCard.card?.slug).toBe('earth_sha');
    expect(state.baseCard.effectiveColor).toBe('yellow');

    const firstResult = state.turnState.custom['jushouFirstResultBaseCard'] as {
      card: { slug: string };
      effectiveColor: string;
    };
    expect(firstResult.card.slug).toBe('earth_sha');
    expect(firstResult.effectiveColor).toBe('red');
    expect(state.turnState.playedCardCount).toBe(0);
    expect(state.turnState.drewCardCount).toBe(0);

    // Second response: 蓝色【土杀】与恢复后的黄色【土杀】内容相同，合法。
    state = act(test.registry, state, { type: 'PLAY_CARD', playerId: 'p1', cardUid: 'p1_ice' });

    // The turn advanced to p2 carrying 曹仁's *first* response as the base card.
    expect(state.currentPlayerId).toBe('p2');
    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(state.pendingPrompt?.playerId).toBe('p2');
    expect(state.baseCard.card?.slug).toBe('earth_sha');
    expect(state.baseCard.effectiveColor).toBe('red');
    expect(state.turnState.doubleResponseStage).toBeUndefined();
    expect(playerOf(state, 'p1').isFlipped).toBe(false);
  });

  it('treats a pass as the first response and still restores the base card', () => {
    const test = createCaorenMatch();
    let state = reachDoubleResponseTurn(test);

    const openingBase = state.baseCard;
    expect(openingBase.card?.slug).toBe('earth_sha');

    // First response = PASS: the TURN_END is intercepted and the window reopens.
    let prompt = currentPrompt(state);
    state = act(test.registry, state, { type: 'PASS', playerId: 'p1', promptId: prompt.id });

    expect(state.currentPlayerId).toBe('p1');
    expect(state.turnState.doubleResponseStage).toBe(2);
    expect(state.baseCard.card?.slug).toBe('earth_sha');
    const firstResult = state.turnState.custom['jushouFirstResultBaseCard'] as {
      card: { slug: string };
    };
    expect(firstResult.card.slug).toBe('earth_sha');
    expect(currentPrompt(state).playerId).toBe('p1');

    // Second response = PASS: the turn now advances.
    prompt = currentPrompt(state);
    state = act(test.registry, state, { type: 'PASS', playerId: 'p1', promptId: prompt.id });

    expect(state.currentPlayerId).toBe('p2');
    expect(state.baseCard.card?.slug).toBe('earth_sha');
    expect(state.turnState.doubleResponseStage).toBeUndefined();
  });
});
