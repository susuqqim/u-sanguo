import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  playerHasActiveSkill,
  queryCardView,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';
import type { PlayerId, TurnActionPrompt } from '@u3k/protocol';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { YANLIANGWENCHOU_GENERAL } from '../yanliangwenchou.js';

const SKILL_ID = 'yanliangwenchou.shuangxiong';
const PLAYER_IDS: PlayerId[] = ['p1', 'p2', 'p3'];

const FILLER_DEF_IDS = [
  'wind_sha_red',
  'earth_sha_green',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
];

interface MatchOptions {
  baseDefId?: string;
  /** Card on top of the deck when 双雄 reveals it (deck index 1). */
  revealDefId?: string;
  hands?: Partial<Record<PlayerId, string[]>>;
}

interface TestMatch {
  registry: EngineRegistry;
  state: EngineState;
  revealUid: string;
}

function playerOf(state: EngineState, playerId: PlayerId) {
  const player = state.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`missing player ${playerId}`);
  return player;
}

function fillerDefIds(count: number): string[] {
  return Array.from({ length: count }, (_value, index) => FILLER_DEF_IDS[index % FILLER_DEF_IDS.length]!);
}

function createYlwMatch(options: MatchOptions = {}): TestMatch {
  const baseDefId = options.baseDefId ?? 'wind_sha_red';
  const revealDefId = options.revealDefId ?? 'earth_sha_red';

  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [YANLIANGWENCHOU_GENERAL],
  };
  const registry = composeRulePacks([pack]);

  const deckDefIds = [baseDefId, revealDefId, ...fillerDefIds(30)];
  const deck = deckDefIds.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'yanliangwenchou_match',
    seed: 2026,
    mode: 'uno',
    players: PLAYER_IDS.map((id) => ({
      id,
      name: id,
      generalSlug: id === 'p1' ? 'yanliangwenchou' : undefined,
    })),
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  for (const playerId of PLAYER_IDS) {
    const defIds = options.hands?.[playerId] ?? fillerDefIds(2);
    playerOf(state, playerId).hand = defIds.map((defId, index) =>
      createCardInstance(defId, `${playerId}_${index}_${defId}`),
    );
  }

  return { registry, state, revealUid: `deck_1_${revealDefId}` };
}

function activate(test: TestMatch) {
  return dispatchAction(test.state, test.registry, {
    type: 'ACTIVATE_SKILL',
    playerId: 'p1',
    skillId: SKILL_ID,
    promptId: test.state.pendingPrompt!.id,
  });
}

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('YANLIANGWENCHOU_GENERAL', () => {
  it('exports 颜良文丑 with 双雄 from the asset catalog', () => {
    expect(YANLIANGWENCHOU_GENERAL.info).toBe(GENERAL_MAP['yanliangwenchou']);
    expect(YANLIANGWENCHOU_GENERAL.info.nameCn).toBe('颜良文丑');
    expect(YANLIANGWENCHOU_GENERAL.info.faction).toBe('qun');
    expect(YANLIANGWENCHOU_GENERAL.skills.map((skill) => skill.id)).toEqual([SKILL_ID]);
  });

  it('registers the reveal hook, L2 alias modifier and unlimited-duel hook', () => {
    const skill = YANLIANGWENCHOU_GENERAL.skills[0]!;
    expect(skill.activeSkill?.skillId).toBe(SKILL_ID);

    expect(skill.cardModifiers?.[0]).toMatchObject({
      sourceId: SKILL_ID,
      layer: 'L2_AS_CARD',
      priority: 25,
    });

    expect(skill.hooks?.map((hook) => [hook.phase, hook.priority])).toEqual([
      ['AFTER', 30],
      ['AFTER', 25],
      ['BEFORE', 10],
    ]);
    expect(skill.hooks?.[0]?.eventTypes).toEqual(['REVEAL_TOP_DECK']);
    expect(skill.hooks?.[1]?.eventTypes).toEqual(['PLAY_CARD']);
  });
});

// ---------------------------------------------------------------------------
// 展示牌堆顶：颜色不一致
// ---------------------------------------------------------------------------

describe('双雄: revealed colour differs from the base card', () => {
  it('draws 1, keeps the skill and passes the turn', () => {
    const test = createYlwMatch({
      baseDefId: 'wind_sha_red',
      revealDefId: 'fire_sha_blue',
      hands: {
        p1: ['earth_sha_red', 'water_sha_blue'],
        p2: ['wind_sha_red', 'earth_sha_green'],
        p3: ['ice_sha_red', 'thunder_sha_yellow'],
      },
    });
    const handBefore = playerOf(test.state, 'p1').hand.length;

    const activated = activate(test);
    expect(activated.ok).toBe(true);

    // Revealed card is revealed only (keepInHand: false) and the mismatch draws 1.
    expect(activated.state.discardPile.some((card) => card.uid === test.revealUid)).toBe(true);
    expect(playerOf(activated.state, 'p1').hand).toHaveLength(handBefore + 1);

    // The skill is not lost.
    expect(playerOf(activated.state, 'p1').lostSkills).not.toContain(SKILL_ID);
    expect(playerHasActiveSkill(activated.state, 'p1', SKILL_ID)).toBe(true);

    // No extra action window: the turn goes straight to the next seat.
    expect(activated.state.currentPlayerId).toBe('p2');

    // It is offered again on the next own turn.
    const p2Pass = dispatchAction(activated.state, test.registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: activated.state.pendingPrompt!.id,
    });
    expect(p2Pass.ok).toBe(true);
    const p3Pass = dispatchAction(p2Pass.state, test.registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: p2Pass.state.pendingPrompt!.id,
    });
    expect(p3Pass.ok).toBe(true);
    expect(p3Pass.state.currentPlayerId).toBe('p1');

    const prompt = p3Pass.state.pendingPrompt as TurnActionPrompt;
    expect(prompt.activatableSkills.map((skill) => skill.skillId)).toContain(SKILL_ID);
  });
});

// ---------------------------------------------------------------------------
// 展示牌堆顶：颜色一致
// ---------------------------------------------------------------------------

describe('双雄: revealed colour matches the base card', () => {
  it('loses the skill, aliases same-colour 杀 as 决斗/酒杀 and chains multiple 决斗', () => {
    const test = createYlwMatch({
      baseDefId: 'wind_sha_red',
      revealDefId: 'earth_sha_red',
      hands: {
        p1: ['fire_sha_red', 'jue_dou_red', 'water_sha_red', 'ice_sha_red'],
        p2: ['wind_sha_blue', 'earth_sha_green'],
        p3: ['ice_sha_blue', 'thunder_sha_yellow'],
      },
    });

    const activated = activate(test);
    expect(activated.ok).toBe(true);

    // The skill is permanently lost, but the current-turn effect stays active.
    const p1 = playerOf(activated.state, 'p1');
    expect(p1.lostSkills).toContain(SKILL_ID);
    expect(playerHasActiveSkill(activated.state, 'p1', SKILL_ID)).toBe(false);
    expect(p1.turnFlags['shuangxiongColor']).toBe('red');
    expect(p1.turnFlags['shuangxiongUnlimitedDuel']).toBe(true);

    // A matching reveal is not taken into hand and does not draw.
    expect(activated.state.discardPile.some((card) => card.uid === test.revealUid)).toBe(true);
    expect(playerOf(activated.state, 'p1').hand).toHaveLength(4);

    // The extra play window is open and the red 杀 now aliases 决斗/酒杀.
    expect(activated.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(activated.state.pendingPrompt?.playerId).toBe('p1');

    const convertedSha = playerOf(activated.state, 'p1').hand.find(
      (card) => card.slug === 'fire_sha',
    )!;
    const view = queryCardView(activated.state, test.registry, 'p1', convertedSha);
    expect(view.color).toBe('red');
    expect(view.tags).toContain('sha');
    expect(view.asSlugs).toContain('jue_dou');
    expect(view.asSlugs).toContain('jiu_sha');

    // 1) Play the converted 杀 as 决斗.
    const firstDuel = dispatchAction(activated.state, test.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: convertedSha.uid,
      asSlug: 'jue_dou',
      targetIds: ['p2'],
      promptId: activated.state.pendingPrompt!.id,
    });
    expect(firstDuel.ok).toBe(true);
    expect(firstDuel.state.challenge?.active).toBe(true);
    expect(firstDuel.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(firstDuel.state.pendingPrompt?.playerId).toBe('p2');

    // p2 passes the duel: 颜良文丑 gets another action window for more 决斗.
    const afterFirst = dispatchAction(firstDuel.state, test.registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: firstDuel.state.pendingPrompt!.id,
    });
    expect(afterFirst.ok).toBe(true);
    expect(afterFirst.state.challenge).toBeNull();
    expect(afterFirst.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(afterFirst.state.pendingPrompt?.playerId).toBe('p1');

    // 2) Play an actual 【决斗】 as the second one.
    const realDuel = playerOf(afterFirst.state, 'p1').hand.find(
      (card) => card.slug === 'jue_dou',
    )!;
    const secondDuel = dispatchAction(afterFirst.state, test.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: realDuel.uid,
      asSlug: 'jue_dou',
      targetIds: ['p3'],
      promptId: afterFirst.state.pendingPrompt!.id,
    });
    expect(secondDuel.ok).toBe(true);
    expect(secondDuel.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(secondDuel.state.pendingPrompt?.playerId).toBe('p3');

    const afterSecond = dispatchAction(secondDuel.state, test.registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: secondDuel.state.pendingPrompt!.id,
    });
    expect(afterSecond.ok).toBe(true);
    expect(afterSecond.state.challenge).toBeNull();
    expect(afterSecond.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(afterSecond.state.pendingPrompt?.playerId).toBe('p1');

    // 3) PASS ends the chain and hands the turn to the next seat.
    const passed = dispatchAction(afterSecond.state, test.registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: afterSecond.state.pendingPrompt!.id,
    });
    expect(passed.ok).toBe(true);
    expect(passed.state.currentPlayerId).toBe('p2');

    // Back to 颜良文丑: the conversion is gone and the skill cannot be used again.
    const p2Pass = dispatchAction(passed.state, test.registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: passed.state.pendingPrompt!.id,
    });
    expect(p2Pass.ok).toBe(true);
    const p3Pass = dispatchAction(p2Pass.state, test.registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: p2Pass.state.pendingPrompt!.id,
    });
    expect(p3Pass.ok).toBe(true);
    expect(p3Pass.state.currentPlayerId).toBe('p1');

    const remainingSha = playerOf(p3Pass.state, 'p1').hand.find(
      (card) => card.slug === 'water_sha',
    )!;
    const plainView = queryCardView(p3Pass.state, test.registry, 'p1', remainingSha);
    expect(plainView.asSlugs).not.toContain('jue_dou');
    expect(plainView.asSlugs).not.toContain('jiu_sha');

    const prompt = p3Pass.state.pendingPrompt as TurnActionPrompt;
    expect(prompt.activatableSkills.map((skill) => skill.skillId)).not.toContain(SKILL_ID);

    const again = dispatchAction(p3Pass.state, test.registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: SKILL_ID,
      promptId: prompt.id,
    });
    expect(again.ok).toBe(false);
    expect(again.error).toContain('lost');
  });

  it('does not open an extra window after a non-duel play', () => {
    const test = createYlwMatch({
      baseDefId: 'wind_sha_red',
      revealDefId: 'earth_sha_red',
      hands: {
        p1: ['dou_zhuan_xing_yi_red', 'fire_sha_red'],
        p2: ['wind_sha_blue', 'earth_sha_green'],
        p3: ['ice_sha_blue', 'thunder_sha_yellow'],
      },
    });

    const activated = activate(test);
    expect(activated.state.pendingPrompt?.kind).toBe('TURN_ACTION');

    const nonDuel = playerOf(activated.state, 'p1').hand.find(
      (card) => card.slug === 'dou_zhuan_xing_yi',
    )!;
    const played = dispatchAction(activated.state, test.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: nonDuel.uid,
      promptId: activated.state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);
    // 斗转星移 reversed direction, so turn moves to p3 without reopening p1's window
    expect(played.state.currentPlayerId).not.toBe('p1');
    expect(played.state.pendingPrompt?.kind).toBe('TURN_ACTION');
  });
});
