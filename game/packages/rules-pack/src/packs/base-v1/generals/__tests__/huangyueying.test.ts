import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';
import type { PlayerId } from '@u3k/protocol';

import { createCardInstance } from '../../../../assets/asset-loader.js';
import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { HUANGYUEYING_GENERAL } from '../huangyueying.js';

const JIZHI_SKILL_ID = 'huangyueying.jizhi';
const QICAI_SKILL_ID = 'huangyueying.qicai';
const JIZHI_HANDLER_KEY = 'skill:huangyueying.jizhi:color';
const QICAI_HANDLER_KEY = 'skill:huangyueying.qicai:target';

const PLAYER_IDS: PlayerId[] = ['p1', 'p2', 'p3', 'p4'];

const HUANGYUEYING_PACK: RulePack = { ...BASE_U3K_RULE_PACK, generals: [HUANGYUEYING_GENERAL] };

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
function createHuangyueyingMatch(huangyueyingId: PlayerId | null = 'p1'): TestMatch {
  const registry = composeRulePacks([HUANGYUEYING_PACK]);
  const state = createMatchState(registry, {
    matchId: 'huangyueying_match',
    seed: 2026,
    mode: 'uno',
    players: PLAYER_IDS.map((id) => ({
      id,
      name: id,
      generalSlug: id === huangyueyingId ? 'huangyueying' : undefined,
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

function skillLogs(state: EngineState, skillId: string) {
  return state.logs.filter((entry) => entry.effectSource === skillId);
}

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('HUANGYUEYING_GENERAL', () => {
  it('exports 黄月英 with 集智 and 奇才 from the asset catalog', () => {
    expect(HUANGYUEYING_GENERAL.info.slug).toBe('huangyueying');
    expect(HUANGYUEYING_GENERAL.info.nameCn).toBe('黄月英');
    expect(HUANGYUEYING_GENERAL.info.faction).toBe('shu');

    expect(HUANGYUEYING_GENERAL.skills.map((skill) => skill.id)).toEqual([JIZHI_SKILL_ID, QICAI_SKILL_ID]);

    const [jizhi, qicai] = HUANGYUEYING_GENERAL.skills;
    expect(jizhi?.name).toBe('集智');
    expect(jizhi?.type).toBe('normal');
    expect(qicai?.name).toBe('奇才');
    expect(qicai?.type).toBe('normal');
    expect(HUANGYUEYING_GENERAL.info.skills.map((skill) => skill.id)).toEqual([
      JIZHI_SKILL_ID,
      QICAI_SKILL_ID,
    ]);
  });

  it('declares AFTER PLAY_CARD hooks (55 / 60) with matching continuations', () => {
    const [jizhi, qicai] = HUANGYUEYING_GENERAL.skills;

    expect(jizhi?.hooks?.[0]).toMatchObject({
      id: 'skill:huangyueying.jizhi:choose_color',
      sourceId: JIZHI_SKILL_ID,
      phase: 'AFTER',
      eventTypes: ['PLAY_CARD'],
      priority: 55,
    });
    expect(jizhi?.continuations?.[0]?.key).toBe(JIZHI_HANDLER_KEY);

    expect(qicai?.hooks?.[0]).toMatchObject({
      id: 'skill:huangyueying.qicai:choose_target',
      sourceId: QICAI_SKILL_ID,
      phase: 'AFTER',
      eventTypes: ['PLAY_CARD'],
      priority: 60,
    });
    expect(qicai?.continuations?.[0]?.key).toBe(QICAI_HANDLER_KEY);
  });

  it('composes into a healthy registry', () => {
    const { registry } = createHuangyueyingMatch();
    expect(registry.generals.get('huangyueying')).toBe(HUANGYUEYING_GENERAL);
    expect(registry.skills.get(JIZHI_SKILL_ID)).toBe(HUANGYUEYING_GENERAL.skills[0]);
    expect(registry.continuations.get(JIZHI_HANDLER_KEY)).toBeDefined();
    expect(registry.continuations.get(QICAI_HANDLER_KEY)).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 集智: mono trick -> repaint the base colour
// ---------------------------------------------------------------------------

describe('集智 (huangyueying.jizhi)', () => {
  it('offers a colour choice after a mono trick and repaints the base colour', () => {
    const { registry, state } = createHuangyueyingMatch();
    const card = giveCard(state, 'p1', 'p1_douzhuan', 'dou_zhuan_xing_yi_red');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });
    expect(played.ok).toBe(true);

    const prompt = played.state.pendingPrompt;
    expect(prompt?.kind).toBe('CHOOSE_COLOR');
    if (prompt?.kind !== 'CHOOSE_COLOR') throw new Error('expected a CHOOSE_COLOR prompt');
    expect(prompt.playerId).toBe('p1');
    expect(prompt.canPass).toBe(true);
    expect(prompt.allowedColors).toEqual(['red', 'yellow', 'blue', 'green']);
    expect(played.state.pendingContinuation?.handlerKey).toBe(JIZHI_HANDLER_KEY);

    // The trick itself already became the base card (red); 集智 repaints it blue.
    expect(played.state.baseCard.card?.slug).toBe('dou_zhuan_xing_yi');

    const colored = dispatchAction(played.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p1',
      promptId: prompt.id,
      color: 'blue',
    });
    expect(colored.ok).toBe(true);

    expect(colored.state.baseCard.effectiveColor).toBe('blue');
    expect(colored.state.baseCard.card?.slug).toBe('dou_zhuan_xing_yi');
    expect(skillLogs(colored.state, JIZHI_SKILL_ID)).toHaveLength(1);

    // The turn ended (direction flipped by 斗转星移, so p4 acts next).
    expect(colored.state.turnNumber).toBe(1);
    expect(colored.state.currentPlayerId).toBe('p4');
    expect(colored.state.pendingPrompt?.kind).toBe('TURN_ACTION');
  });

  it('keeps the printed colour when the player passes on 集智', () => {
    const { registry, state } = createHuangyueyingMatch();
    const card = giveCard(state, 'p1', 'p1_douzhuan2', 'dou_zhuan_xing_yi_red');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });
    const prompt = played.state.pendingPrompt;
    if (prompt?.kind !== 'CHOOSE_COLOR') throw new Error('expected a CHOOSE_COLOR prompt');

    const passed = dispatchAction(played.state, registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: prompt.id,
    });
    expect(passed.ok).toBe(true);

    expect(passed.state.baseCard.effectiveColor).toBe('red');
    expect(skillLogs(passed.state, JIZHI_SKILL_ID)).toHaveLength(0);
  });

  it('does not fire for a multi-colour trick', () => {
    const { registry, state } = createHuangyueyingMatch();
    const card = giveCard(state, 'p1', 'p1_wuzhong', 'wuzhongshengyou_wild');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });

    // The card's own colour prompt is raised; 集智 is not involved.
    const prompt = played.state.pendingPrompt;
    expect(prompt?.kind).toBe('CHOOSE_COLOR');
    expect(played.state.pendingContinuation?.handlerKey).toBe('card:wuzhong:color');
  });

  it('does not fire for a player without the skill', () => {
    const { registry, state } = createHuangyueyingMatch(null);
    const card = giveCard(state, 'p1', 'p1_douzhuan3', 'dou_zhuan_xing_yi_blue');
    // 开局基准牌是红色；先换成蓝色基准牌，让这张蓝色锦囊合法打出。
    state.baseCard = {
      card: createCardInstance('wind_sha_blue', 'blue_base'),
      effectiveColor: 'blue',
      matchContent: true,
    };

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(played.state.pendingPrompt?.playerId).toBe('p4');
  });
});

// ---------------------------------------------------------------------------
// 奇才: wild trick -> choose who plays next
// ---------------------------------------------------------------------------

describe('奇才 (huangyueying.qicai)', () => {
  it('offers a target after a wild trick and forces that player to act next', () => {
    const { registry, state } = createHuangyueyingMatch();
    const card = giveCard(state, 'p1', 'p1_wuzhong', 'wuzhongshengyou_wild');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });
    const colorPrompt = played.state.pendingPrompt;
    if (colorPrompt?.kind !== 'CHOOSE_COLOR') throw new Error('expected the card colour prompt');

    const colored = dispatchAction(played.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p1',
      promptId: colorPrompt.id,
      color: 'green',
    });
    expect(colored.ok).toBe(true);

    // 无中生有 resolved -> 奇才 asks who acts next.
    const targetPrompt = colored.state.pendingPrompt;
    expect(targetPrompt?.kind).toBe('CHOOSE_TARGET');
    if (targetPrompt?.kind !== 'CHOOSE_TARGET') throw new Error('expected a CHOOSE_TARGET prompt');
    expect(targetPrompt.playerId).toBe('p1');
    expect(targetPrompt.canPass).toBe(true);
    expect(targetPrompt.minCount).toBe(0);
    expect(targetPrompt.maxCount).toBe(1);
    expect(targetPrompt.eligiblePlayerIds).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(colored.state.pendingContinuation?.handlerKey).toBe(QICAI_HANDLER_KEY);

    // The natural next player is p2; 奇才 jumps to p3.
    const targeted = dispatchAction(colored.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: targetPrompt.id,
      targetIds: ['p3'],
    });
    expect(targeted.ok).toBe(true);

    expect(targeted.state.turnNumber).toBe(1);
    expect(targeted.state.currentPlayerId).toBe('p3');
    expect(targeted.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(targeted.state.pendingPrompt?.playerId).toBe('p3');
    expect(skillLogs(targeted.state, QICAI_SKILL_ID)).toHaveLength(1);
  });

  it('falls back to the normal turn order when the player passes on 奇才', () => {
    const { registry, state } = createHuangyueyingMatch();
    const card = giveCard(state, 'p1', 'p1_wuzhong2', 'wuzhongshengyou_wild');

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: card.uid,
    });
    const colorPrompt = played.state.pendingPrompt;
    if (colorPrompt?.kind !== 'CHOOSE_COLOR') throw new Error('expected the card colour prompt');

    const colored = dispatchAction(played.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p1',
      promptId: colorPrompt.id,
      color: 'yellow',
    });
    const targetPrompt = colored.state.pendingPrompt;
    if (targetPrompt?.kind !== 'CHOOSE_TARGET') throw new Error('expected a CHOOSE_TARGET prompt');

    const passed = dispatchAction(colored.state, registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: targetPrompt.id,
    });
    expect(passed.ok).toBe(true);

    expect(passed.state.currentPlayerId).toBe('p2');
    expect(passed.state.turnState.forcedNextPlayerId).toBeUndefined();
    expect(skillLogs(passed.state, QICAI_SKILL_ID)).toHaveLength(0);
  });
});
