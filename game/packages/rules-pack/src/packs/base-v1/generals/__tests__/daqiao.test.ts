import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  queryCanPlayCard,
  queryCardView,
  type EngineRegistry,
  type EngineState,
  type EventHook,
  type GameEvent,
  type RulePack,
  type RulePackOverlay,
} from '@u3k/engine';
import type { ChooseTargetPrompt, PlayerId, RulePolicy, TurnActionPrompt } from '@u3k/protocol';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { DAQIAO_GENERAL } from '../daqiao.js';
import { JIAXU_GENERAL } from '../jiaxu.js';

const WEIMU_RULE_ID = 'interact:jiaxu.weimu:immune_mono_trick';
const PLAYER_IDS: PlayerId[] = ['p1', 'p2', 'p3'];

type DrawEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;

interface MatchOptions {
  /** Seat that plays 贾诩; `null` (default) boots a match without him. */
  jiaxuId?: PlayerId | null;
  policyOverrides?: Partial<RulePolicy>;
  overlay?: RulePackOverlay;
  hands?: Partial<Record<PlayerId, string[]>>;
  /** First deck card, which becomes the opening base card (must be normal mono). */
  baseDefId?: string;
}

interface TestMatch {
  registry: EngineRegistry;
  state: EngineState;
  skillDraws: DrawEvent[];
}

const OPENING_DECK = [
  'earth_sha_yellow',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
  'wind_sha_blue',
  'earth_sha_green',
  'fire_sha_red',
  'water_sha_yellow',
];

function playerOf(state: EngineState, playerId: PlayerId) {
  const player = state.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`missing player ${playerId}`);
  return player;
}

function weimuLogs(state: EngineState) {
  return state.logs.filter((entry) => entry.effectSource === 'jiaxu.weimu');
}

/**
 * Real engine boot: `composeRulePacks` -> `createMatchState`, then hands are
 * injected on top of the opening TURN_ACTION prompt (which `dispatchAction`
 * re-derives from the real hand when actions are applied).
 */
function createDaqiaoMatch(options: MatchOptions = {}): TestMatch {
  const jiaxuId = options.jiaxuId ?? null;
  const skillDraws: DrawEvent[] = [];

  const recorder: EventHook = {
    id: 'test:record-skill-draw',
    sourceId: 'test',
    phase: 'APPLY',
    eventTypes: ['DRAW_CARDS'],
    priority: 1000,
    when: () => true,
    run: (_state, frame) => {
      if (frame.event.type === 'DRAW_CARDS' && frame.event.cause === 'skill') {
        skillDraws.push(frame.event);
      }
    },
  };

  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [DAQIAO_GENERAL, JIAXU_GENERAL],
    globalHooks: [...(BASE_U3K_RULE_PACK.globalHooks ?? []), recorder],
  };
  const registry = composeRulePacks([pack], {
    policyOverrides: options.policyOverrides,
    overlay: options.overlay,
  });

  const baseDefId = options.baseDefId ?? 'wind_sha_red';
  const deck = [baseDefId, ...OPENING_DECK].map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'daqiao_match',
    seed: 2026,
    mode: 'uno',
    players: PLAYER_IDS.map((id) => ({
      id,
      name: id,
      generalSlug: id === 'p1' ? 'daqiao' : id === jiaxuId ? 'jiaxu' : undefined,
    })),
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  for (const playerId of PLAYER_IDS) {
    const defIds = options.hands?.[playerId] ?? ['earth_sha_green'];
    playerOf(state, playerId).hand = defIds.map((defId, index) =>
      createCardInstance(defId, `${playerId}_${index}_${defId}`),
    );
  }

  return { registry, state, skillDraws };
}

function playLeBu(test: TestMatch) {
  const card = playerOf(test.state, 'p1').hand.find((held) => held.slug === 'le_bu_si_shu');
  if (!card) throw new Error('p1 is missing 乐不思蜀');
  return dispatchAction(test.state, test.registry, {
    type: 'PLAY_CARD',
    playerId: 'p1',
    cardUid: card.uid,
    promptId: test.state.pendingPrompt!.id,
  });
}

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('DAQIAO_GENERAL', () => {
  it('exports 大乔 with 国色 and 流离 from the asset catalog', () => {
    expect(DAQIAO_GENERAL.info).toBe(GENERAL_MAP['daqiao']);
    expect(DAQIAO_GENERAL.info.nameCn).toBe('大乔');
    expect(DAQIAO_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'daqiao.guose',
      'daqiao.liuli',
    ]);
  });

  it('registers 国色 as a priority-10 L1 color/tag modifier', () => {
    const guose = DAQIAO_GENERAL.skills.find((skill) => skill.id === 'daqiao.guose')!;
    expect(guose.type).toBe('normal');
    expect(guose.cardModifiers).toHaveLength(1);
    expect(guose.cardModifiers?.[0]).toMatchObject({
      sourceId: 'daqiao.guose',
      layer: 'L1_COLOR_AND_TAGS',
      priority: 10,
    });
  });

  it('registers 流离 as a limited active skill with a target continuation', () => {
    const liuli = DAQIAO_GENERAL.skills.find((skill) => skill.id === 'daqiao.liuli')!;
    expect(liuli.type).toBe('limited');
    expect(liuli.activeSkill?.skillId).toBe('daqiao.liuli');
    expect(liuli.activeSkill?.isLimited).toBe(true);
    expect(liuli.continuations?.[0]?.key).toBe('skill:daqiao.liuli:target');
  });
});

// ---------------------------------------------------------------------------
// 国色
// ---------------------------------------------------------------------------

describe('国色: 大乔的【乐不思蜀】为多色', () => {
  it('makes a red 乐不思蜀 playable under a blue base card', () => {
    const test = createDaqiaoMatch({
      baseDefId: 'fire_sha_blue',
      hands: {
        p1: ['le_bu_si_shu_red', 'wind_sha_red', 'earth_sha_green'],
        p2: ['le_bu_si_shu_red', 'water_sha_blue'],
        p3: ['ice_sha_red', 'thunder_sha_yellow'],
      },
    });
    const state = test.state;
    expect(state.baseCard.effectiveColor).toBe('blue');

    const daqiaoLeBu = playerOf(state, 'p1').hand.find((card) => card.slug === 'le_bu_si_shu')!;
    const otherLeBu = playerOf(state, 'p2').hand.find((card) => card.slug === 'le_bu_si_shu')!;

    const view = queryCardView(state, test.registry, 'p1', daqiaoLeBu);
    expect(view.color).toBe('wild');
    expect(view.tags).toContain('wild');
    expect(view.tags).toContain('wild_trick');
    expect(view.tags).not.toContain('mono');
    expect(view.tags).not.toContain('mono_trick');
    // The printed face and its base tags stay untouched.
    expect(daqiaoLeBu.baseTags).toContain('mono');
    expect(daqiaoLeBu.baseTags).toContain('mono_trick');
    expect(view.base.baseTags).toContain('mono_trick');

    // Only 大乔 may ignore the blue base; another seat holding the same red card cannot.
    expect(queryCanPlayCard(state, test.registry, 'p1', daqiaoLeBu)).toBe(true);
    expect(queryCanPlayCard(state, test.registry, 'p2', otherLeBu)).toBe(false);

    const played = playLeBu(test);
    expect(played.ok).toBe(true);
    // A wild play keeps the previous base card under official_balanced policy.
    expect(played.state.baseCard.effectiveColor).toBe('blue');
    expect(played.state.baseCard.card?.defId).toBe('fire_sha_blue');
    // 乐不思蜀 resolved and skipped p2, so p3 is now on turn.
    expect(played.state.currentPlayerId).toBe('p3');
    expect(playerOf(played.state, 'p2').hand).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 国色 x 帷幕 跨将联动
// ---------------------------------------------------------------------------

describe('国色 x 贾诩【帷幕】', () => {
  it('effective mode: the converted 乐不思蜀 lands and skips 贾诩', () => {
    const test = createDaqiaoMatch({
      jiaxuId: 'p2',
      hands: {
        p1: ['le_bu_si_shu_red', 'wind_sha_red'],
        p2: ['earth_sha_green', 'fire_sha_blue'],
        p3: ['water_sha_green', 'ice_sha_red'],
      },
    });

    const played = playLeBu(test);
    expect(played.ok).toBe(true);
    expect(weimuLogs(played.state)).toHaveLength(0);
    // p1 -> next is 贾诩(p2); the resolved trick skips him => p3.
    expect(played.state.currentPlayerId).toBe('p3');
  });

  it('weimuMatchMode=base: 贾诩【帷幕】still sees the printed mono trick and is immune', () => {
    const test = createDaqiaoMatch({
      jiaxuId: 'p2',
      policyOverrides: { weimuMatchMode: 'base' },
      // The shipped rule pins matchMode='effective'; clear it so the policy knob
      // (the same one the /sandbox uses) decides the judgement.
      overlay: {
        overlayId: 'weimu-follow-policy',
        nameCn: '帷幕跟随策略',
        interactionOverrides: [{ id: WEIMU_RULE_ID, matchMode: undefined }],
      },
      hands: {
        p1: ['le_bu_si_shu_red', 'wind_sha_red'],
        p2: ['earth_sha_green', 'fire_sha_blue'],
        p3: ['water_sha_green', 'ice_sha_red'],
      },
    });
    expect(test.registry.interactions.get(WEIMU_RULE_ID)?.matchMode).toBeUndefined();

    const played = playLeBu(test);
    expect(played.ok).toBe(true);
    expect(weimuLogs(played.state)).toHaveLength(1);
    expect(weimuLogs(played.state)[0]).toMatchObject({ type: 'skill', actorId: 'p2' });
    // Immune: 贾诩 keeps the next turn.
    expect(played.state.currentPlayerId).toBe('p2');
  });
});

// ---------------------------------------------------------------------------
// 流离
// ---------------------------------------------------------------------------

describe('流离: 限定技', () => {
  it('draws two cards, then hands the turn to a chosen non-next player, once only', () => {
    const test = createDaqiaoMatch({
      hands: {
        p1: ['wind_sha_red', 'earth_sha_green', 'fire_sha_blue'],
        p2: ['water_sha_green', 'ice_sha_red'],
        p3: ['thunder_sha_yellow', 'wind_sha_blue'],
      },
    });
    const handBefore = playerOf(test.state, 'p1').hand.length;

    const activated = dispatchAction(test.state, test.registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'daqiao.liuli',
      promptId: test.state.pendingPrompt!.id,
    });
    expect(activated.ok).toBe(true);
    // 先摸两张牌，再弹出选目标提示（大乔能先看到摸到的牌再选人）。
    expect(playerOf(activated.state, 'p1').hand).toHaveLength(handBefore + 2);
    expect(test.skillDraws).toHaveLength(1);
    expect(test.skillDraws[0]).toMatchObject({
      type: 'DRAW_CARDS',
      playerId: 'p1',
      count: 2,
      cause: 'skill',
      sourceEffectId: 'daqiao.liuli',
    });
    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const prompt = activated.state.pendingPrompt as ChooseTargetPrompt;
    expect(prompt.playerId).toBe('p1');
    expect(prompt.eligiblePlayerIds).toEqual(['p2', 'p3']);
    expect(prompt.minCount).toBe(1);
    expect(prompt.maxCount).toBe(1);
    expect(prompt.canPass).toBe(false);
    expect(playerOf(activated.state, 'p1').usedLimitedSkills).toContain('daqiao.liuli');

    const resolved = dispatchAction(activated.state, test.registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: prompt.id,
      targetIds: ['p3'],
    });
    expect(resolved.ok).toBe(true);
    expect(playerOf(resolved.state, 'p1').hand).toHaveLength(handBefore + 2);
    // Natural next seat would be p2; 流离 forces the chosen p3.
    expect(resolved.state.currentPlayerId).toBe('p3');
    expect(resolved.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(resolved.state.pendingPrompt?.playerId).toBe('p3');

    // p3 passes -> back to 大乔; 流离 must no longer be offered or activatable.
    const p3Prompt = resolved.state.pendingPrompt!;
    const backToDaqiao = dispatchAction(resolved.state, test.registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: p3Prompt.id,
    });
    expect(backToDaqiao.ok).toBe(true);
    expect(backToDaqiao.state.currentPlayerId).toBe('p1');
    expect(backToDaqiao.state.pendingPrompt?.kind).toBe('TURN_ACTION');

    const turnPrompt = backToDaqiao.state.pendingPrompt as TurnActionPrompt;
    expect(turnPrompt.activatableSkills.map((skill) => skill.skillId)).not.toContain(
      'daqiao.liuli',
    );
    expect(playerOf(backToDaqiao.state, 'p1').usedLimitedSkills).toContain('daqiao.liuli');

    const second = dispatchAction(backToDaqiao.state, test.registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'daqiao.liuli',
      promptId: turnPrompt.id,
    });
    expect(second.ok).toBe(false);
    expect(second.error).toContain('cannot be activated');
  });
});
