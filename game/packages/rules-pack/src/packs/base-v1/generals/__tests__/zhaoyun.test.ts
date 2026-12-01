import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  queryCardView,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';
import type { ChallengeState, PlayerId } from '@u3k/protocol';

import { createCardInstance } from '../../../../assets/asset-loader.js';
import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { ZHAOYUN_GENERAL } from '../zhaoyun.js';

const LONGDAN_SKILL_ID = 'zhaoyun.longdan';
const PLAYER_IDS: PlayerId[] = ['p1', 'p2', 'p3', 'p4'];

const ZHAOYUN_PACK: RulePack = { ...BASE_U3K_RULE_PACK, generals: [ZHAOYUN_GENERAL] };

const OPENING_DECK = [
  'wind_sha_red',
  'earth_sha_yellow',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
];

interface TestMatch {
  registry: EngineRegistry;
  state: EngineState;
}

/** Real engine boot: composeRulePacks -> createMatchState (no initial deal). */
function createZhaoyunMatch(zhaoyunId: PlayerId | null = 'p1'): TestMatch {
  const registry = composeRulePacks([ZHAOYUN_PACK]);
  const state = createMatchState(registry, {
    matchId: 'zhaoyun_match',
    seed: 2026,
    mode: 'uno',
    players: PLAYER_IDS.map((id) => ({
      id,
      name: id,
      generalSlug: id === zhaoyunId ? 'zhaoyun' : undefined,
    })),
    customDeck: OPENING_DECK.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`)),
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  state.currentPlayerId = 'p1';
  for (const player of state.players) {
    // One filler so a played card never empties a hand (UNO win check).
    player.hand = [createCardInstance('water_sha_green', `${player.id}_filler`)];
  }
  return { registry, state };
}

function playerOf(state: EngineState, playerId: PlayerId) {
  const player = state.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`missing player ${playerId}`);
  return player;
}

function giveCard(state: EngineState, playerId: PlayerId, cardUid: string, defId: string) {
  const card = createCardInstance(defId, cardUid);
  playerOf(state, playerId).hand.push(card);
  return card;
}

function clearPrompt(state: EngineState): void {
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];
}

function startChallenge(state: EngineState, registry: EngineRegistry, challenge: ChallengeState): void {
  state.challenge = challenge;
  clearPrompt(state);
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: challenge.duelResponderId ?? 'p1' });
  drainStack(state, registry);
}

const DUEL_WITH_P1_RESPONDING: ChallengeState = {
  active: true,
  kind: 'duel',
  penalty: 2,
  sourcePlayerId: 'p2',
  lastCardSlug: 'jue_dou',
  onlyWeijisifuAllowed: false,
  duelParticipants: ['p2', 'p1'],
  duelResponderId: 'p1',
};

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('ZHAOYUN_GENERAL', () => {
  it('exports 赵云 with the 龙胆 skill from the asset catalog', () => {
    expect(ZHAOYUN_GENERAL.info.slug).toBe('zhaoyun');
    expect(ZHAOYUN_GENERAL.info.nameCn).toBe('赵云');
    expect(ZHAOYUN_GENERAL.info.faction).toBe('shu');

    expect(ZHAOYUN_GENERAL.skills).toHaveLength(1);
    const [longdan] = ZHAOYUN_GENERAL.skills;
    expect(longdan?.id).toBe(LONGDAN_SKILL_ID);
    expect(longdan?.generalSlug).toBe('zhaoyun');
    expect(longdan?.name).toBe('龙胆');
    expect(longdan?.type).toBe('normal');
    expect(longdan?.desc).toBe('你可以将【酒杀】当【决斗】，【决斗】当【酒杀】。');
  });

  it('declares an L2_AS_CARD modifier at priority 20 and a BEFORE PLAY_CARD hook', () => {
    const skill = ZHAOYUN_GENERAL.skills[0]!;

    const modifiers = skill.cardModifiers ?? [];
    expect(modifiers).toHaveLength(1);
    expect(modifiers[0]).toMatchObject({
      id: 'modifier:zhaoyun.longdan:jiusha_duel_swap',
      sourceId: LONGDAN_SKILL_ID,
      layer: 'L2_AS_CARD',
      priority: 20,
    });

    const hooks = skill.hooks ?? [];
    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toMatchObject({
      id: 'skill:zhaoyun.longdan:jue_dou_as_jiu_sha',
      sourceId: LONGDAN_SKILL_ID,
      phase: 'BEFORE',
      eventTypes: ['PLAY_CARD'],
      priority: 5,
    });
  });

  it('composes into a healthy registry', () => {
    const { registry } = createZhaoyunMatch();
    expect(registry.generals.get('zhaoyun')).toBe(ZHAOYUN_GENERAL);
    expect(registry.skills.get(LONGDAN_SKILL_ID)).toBe(ZHAOYUN_GENERAL.skills[0]);
    expect(registry.cardModifiers.map((modifier) => modifier.id)).toContain(
      'modifier:zhaoyun.longdan:jiusha_duel_swap',
    );
  });
});

// ---------------------------------------------------------------------------
// queryCardView: bidirectional aliases
// ---------------------------------------------------------------------------

describe('龙胆 effective card view', () => {
  it('aliases 【酒杀】 to 【决斗】 for 赵云 while keeping the printed face tags', () => {
    const { registry, state } = createZhaoyunMatch();
    const card = createCardInstance('jiu_sha_red', 'jiu_sha_view');

    const view = queryCardView(state, registry, 'p1', card);

    expect(view.slug).toBe('jiu_sha');
    expect(view.asSlugs).toEqual(['jue_dou']);
    expect(view.tags).toEqual(
      expect.arrayContaining(['basic', 'mono', 'jiu_sha', 'jue_dou', 'trick', 'mono_trick']),
    );
    expect(view.appliedModifiers).toContain('modifier:zhaoyun.longdan:jiusha_duel_swap');
  });

  it('aliases 【决斗】 to 【酒杀】 for 赵云 so it answers a 决战', () => {
    const { registry, state } = createZhaoyunMatch();
    const card = createCardInstance('jue_dou_blue', 'jue_dou_view');

    const view = queryCardView(state, registry, 'p1', card);

    expect(view.slug).toBe('jue_dou');
    expect(view.asSlugs).toEqual(['jiu_sha']);
    expect(view.tags).toEqual(
      expect.arrayContaining(['trick', 'mono', 'mono_trick', 'jue_dou', 'jiu_sha', 'basic']),
    );
    expect(view.appliedModifiers).toContain('modifier:zhaoyun.longdan:jiusha_duel_swap');
  });

  it('leaves the view untouched for players without 龙胆', () => {
    const { registry, state } = createZhaoyunMatch();

    const jiuShaView = queryCardView(state, registry, 'p3', createCardInstance('jiu_sha_red', 'x1'));
    const jueDouView = queryCardView(state, registry, 'p3', createCardInstance('jue_dou_blue', 'x2'));

    expect(jiuShaView.asSlugs).toEqual([]);
    expect(jiuShaView.tags).not.toContain('jue_dou');
    expect(jueDouView.asSlugs).toEqual([]);
    expect(jueDouView.tags).not.toContain('jiu_sha');
  });

  it('stops applying once 龙胆 is lost', () => {
    const { registry, state } = createZhaoyunMatch();
    playerOf(state, 'p1').lostSkills = [LONGDAN_SKILL_ID];

    const view = queryCardView(state, registry, 'p1', createCardInstance('jue_dou_blue', 'lost'));

    expect(view.asSlugs).toEqual([]);
    expect(view.tags).not.toContain('jiu_sha');
  });
});

// ---------------------------------------------------------------------------
// 【决斗】 as 【酒杀】 during 决战
// ---------------------------------------------------------------------------

describe('龙胆: 决斗当酒杀响应决战', () => {
  it('plays 决斗 as 酒杀 inside a duel and adds +2 to the penalty', () => {
    const { registry, state } = createZhaoyunMatch();
    const card = giveCard(state, 'p1', 'p1_duel', 'jue_dou_red');

    startChallenge(state, registry, DUEL_WITH_P1_RESPONDING);

    expect(state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    const prompt = state.pendingPrompt;
    if (prompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected a challenge prompt');
    // 龙胆 makes the 决斗 a legal 酒杀 answer.
    expect(prompt.playableCardUids).toContain(card.uid);

    const result = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });

    expect(result.ok).toBe(true);

    const next = result.state;
    expect(next.challenge?.active).toBe(true);
    expect(next.challenge?.kind).toBe('duel');
    expect(next.challenge?.penalty).toBe(4);
    expect(next.challenge?.lastCardSlug).toBe('jiu_sha');

    // Resolved through the 酒杀 plugin: base card set and the 酒杀 chain recorded.
    expect(next.baseCard.card?.uid).toBe(card.uid);
    expect(next.baseCard.effectiveColor).toBe('red');
    expect(next.turnState.lastPlayedCardSlug).toBe('jiu_sha');
    expect(next.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(next.logs.some((entry) => entry.effectSource === LONGDAN_SKILL_ID)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 【酒杀】 as 【决斗】 on a normal turn
// ---------------------------------------------------------------------------

describe('龙胆: 酒杀当决斗', () => {
  it('resolves an explicitly converted 酒杀 as a 决斗 and opens a duel', () => {
    const { registry, state } = createZhaoyunMatch();
    const card = giveCard(state, 'p1', 'p1_jiusha', 'jiu_sha_red');

    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
      asSlug: 'jue_dou',
    });
    expect(played.ok).toBe(true);

    // 决斗 without a target asks for one.
    expect(played.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    const prompt = played.state.pendingPrompt;
    if (prompt?.kind !== 'CHOOSE_TARGET') throw new Error('expected a CHOOSE_TARGET prompt');
    expect(prompt.eligiblePlayerIds).toEqual(['p2', 'p3', 'p4']);

    const resolved = dispatchAction(played.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: prompt.id,
      targetIds: ['p2'],
    });
    expect(resolved.ok).toBe(true);

    const next = resolved.state;
    expect(next.challenge?.active).toBe(true);
    expect(next.challenge?.kind).toBe('duel');
    expect(next.challenge?.penalty).toBe(2);
    expect(next.challenge?.duelParticipants).toEqual(['p1', 'p2']);
    expect(next.challenge?.duelResponderId).toBe('p2');
    expect(next.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(next.pendingPrompt?.playerId).toBe('p2');
  });

  it('leaves a plain 决斗 play as a 决斗 when no challenge is running', () => {
    const { registry, state } = createZhaoyunMatch();
    const card = giveCard(state, 'p1', 'p1_juedou', 'jue_dou_yellow');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });

    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    expect(played.state.challenge).toBeNull();
  });

  it('keeps a plain 酒杀 a 酒杀 outside a challenge', () => {
    const { registry, state } = createZhaoyunMatch();
    const card = giveCard(state, 'p1', 'p1_plain', 'jiu_sha_green');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });

    expect(played.ok).toBe(true);
    expect(played.state.challenge).toMatchObject({ active: true, kind: 'jiusha_chain', penalty: 2 });
    expect(played.state.baseCard.card?.uid).toBe(card.uid);
  });

  it('resolves an explicitly converted 决斗 as 酒杀 on a normal turn and logs 龙胆', () => {
    const { registry, state } = createZhaoyunMatch();
    const card = giveCard(state, 'p1', 'p1_duel_as_jiusha', 'jue_dou_red');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
      asSlug: 'jiu_sha',
    });

    expect(played.ok).toBe(true);
    expect(played.state.challenge).toMatchObject({ active: true, kind: 'jiusha_chain', penalty: 2 });
    expect(played.state.baseCard.card?.uid).toBe(card.uid);
    expect(played.state.logs.some((entry) => entry.effectSource === LONGDAN_SKILL_ID)).toBe(true);
  });

  it('auto-converts red 酒杀 to 决斗 when matching blue 决斗 by content only', () => {
    const { registry, state } = createZhaoyunMatch();
    state.baseCard = {
      card: createCardInstance('jue_dou_blue', 'base_blue_duel'),
      effectiveColor: 'blue',
      matchContent: true,
    };
    const card = giveCard(state, 'p1', 'p1_red_jiusha', 'jiu_sha_red');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });

    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    expect(played.state.logs.some((entry) => entry.effectSource === LONGDAN_SKILL_ID)).toBe(true);
  });
});
