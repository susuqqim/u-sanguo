import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  queryMaxHandSize,
  type DistributiveOmit,
  type EngineRegistry,
  type EngineState,
  type EventHook,
  type GameEvent,
  type GeneralPlugin,
  type RulePack,
} from '@u3k/engine';
import type {
  ChooseCardsPrompt,
  ChooseTargetPrompt,
  PlayerId,
  RulePolicy,
  TurnActionPrompt,
} from '@u3k/protocol';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { YUANSHAO_GENERAL } from '../yuanshao.js';

const PLAYER_IDS: PlayerId[] = ['p1', 'p2', 'p3'];
const LUANJI_SKILL_ID = 'yuanshao.luanji';
const XUEYI_SKILL_ID = 'yuanshao.xueyi';

const FILLER_DEF_IDS = [
  'wind_sha_red',
  'earth_sha_green',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
];

type DiscardEvent = Extract<GameEvent, { type: 'DISCARD_CARDS' }>;
type DrawEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;

interface MatchOptions {
  generalSlugs?: Partial<Record<PlayerId, string>>;
  hands?: Partial<Record<PlayerId, string[]>>;
  policyOverrides?: Partial<RulePolicy>;
}

interface TestMatch {
  registry: EngineRegistry;
  state: EngineState;
  discardEvents: DiscardEvent[];
  drawEvents: DrawEvent[];
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function playerOf(state: EngineState, playerId: PlayerId) {
  const player = state.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`missing player ${playerId}`);
  return player;
}

function fillerDefIds(count: number): string[] {
  return Array.from({ length: count }, (_value, index) => FILLER_DEF_IDS[index % FILLER_DEF_IDS.length]!);
}

/** Real catalog info without any behaviour (for faction/cap fixtures). */
function stubGeneral(slug: string): GeneralPlugin {
  const info = GENERAL_MAP[slug];
  if (!info) throw new Error(`unknown general ${slug}`);
  return { info, skills: [] };
}

function createYuanshaoMatch(options: MatchOptions = {}): TestMatch {
  const discardEvents: DiscardEvent[] = [];
  const drawEvents: DrawEvent[] = [];

  const recorder: EventHook = {
    id: 'test:record-yuanshao-events',
    sourceId: 'test',
    phase: 'APPLY',
    eventTypes: ['DISCARD_CARDS', 'DRAW_CARDS'],
    priority: 1000,
    when: () => true,
    run: (_state, frame) => {
      if (frame.event.type === 'DISCARD_CARDS') discardEvents.push(frame.event);
      else if (frame.event.type === 'DRAW_CARDS') drawEvents.push(frame.event);
    },
  };

  const generalSlugs: Partial<Record<PlayerId, string>> = {
    p1: 'yuanshao',
    ...options.generalSlugs,
  };
  const uniqueSlugs = Array.from(
    new Set(Object.values(generalSlugs).filter(isString)),
  );
  const generals = uniqueSlugs.map((slug) =>
    slug === 'yuanshao' ? YUANSHAO_GENERAL : stubGeneral(slug),
  );

  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals,
    globalHooks: [...(BASE_U3K_RULE_PACK.globalHooks ?? []), recorder],
  };
  const registry = composeRulePacks([pack], { policyOverrides: options.policyOverrides });

  const deckDefIds = ['wind_sha_red', ...fillerDefIds(30)];
  const deck = deckDefIds.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'yuanshao_match',
    seed: 2026,
    mode: 'uno',
    players: PLAYER_IDS.map((id) => ({
      id,
      name: id,
      generalSlug: generalSlugs[id],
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

  return { registry, state, discardEvents, drawEvents };
}

function clearPrompt(state: EngineState): void {
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];
}

function pushAndDrain(test: TestMatch, event: DistributiveOmit<GameEvent, 'id'>): void {
  const helpers = createEngineHelpers(test.state, test.registry);
  helpers.pushEvent(event);
  drainStack(test.state, test.registry);
}

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('YUANSHAO_GENERAL', () => {
  it('exports 袁绍 with 乱击 and 血裔 from the asset catalog', () => {
    expect(YUANSHAO_GENERAL.info).toBe(GENERAL_MAP['yuanshao']);
    expect(YUANSHAO_GENERAL.info.nameCn).toBe('袁绍');
    expect(YUANSHAO_GENERAL.info.faction).toBe('qun');
    expect(YUANSHAO_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'yuanshao.luanji',
      'yuanshao.xueyi',
    ]);
  });

  it('registers 乱击 as a limited active skill with target + discard continuations', () => {
    const luanji = YUANSHAO_GENERAL.skills[0]!;
    expect(luanji.type).toBe('limited');
    expect(luanji.activeSkill?.isLimited).toBe(true);
    expect(luanji.continuations?.map((handler) => handler.key)).toEqual([
      'skill:yuanshao.luanji:target',
      'skill:yuanshao.luanji:discard',
    ]);
    expect(luanji.hooks?.[0]).toMatchObject({
      phase: 'APPLY',
      eventTypes: ['CUSTOM'],
      priority: 10,
    });
  });

  it('registers 血裔 as an L4 hand-limit modifier plus BEFORE/AFTER draw hooks', () => {
    const xueyi = YUANSHAO_GENERAL.skills[1]!;
    expect(xueyi.ruleModifiers?.[0]).toMatchObject({
      sourceId: XUEYI_SKILL_ID,
      layer: 'L4_LIMITS',
      priority: 10,
    });
    expect(xueyi.hooks?.map((hook) => hook.phase)).toEqual(['BEFORE', 'AFTER']);
    expect(xueyi.continuations?.[0]?.key).toBe('skill:yuanshao.xueyi:overflow');
  });
});

// ---------------------------------------------------------------------------
// 乱击
// ---------------------------------------------------------------------------

describe('乱击: 限定技', () => {
  it('has every other player draw 1, then the chosen target discards 1, once only', () => {
    const test = createYuanshaoMatch({
      hands: {
        p1: ['wind_sha_red', 'earth_sha_green'],
        p2: ['fire_sha_blue', 'water_sha_green'],
        p3: ['ice_sha_red', 'thunder_sha_yellow'],
      },
    });

    const activated = dispatchAction(test.state, test.registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: LUANJI_SKILL_ID,
      promptId: test.state.pendingPrompt!.id,
    });
    expect(activated.ok).toBe(true);
    expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    const targetPrompt = activated.state.pendingPrompt as ChooseTargetPrompt;
    expect(targetPrompt.playerId).toBe('p1');
    expect(targetPrompt.eligiblePlayerIds).toEqual(['p2', 'p3']);
    expect(targetPrompt.minCount).toBe(1);
    expect(targetPrompt.maxCount).toBe(1);
    expect(targetPrompt.canPass).toBe(false);
    expect(playerOf(activated.state, 'p1').usedLimitedSkills).toContain(LUANJI_SKILL_ID);

    const drawn = dispatchAction(activated.state, test.registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: targetPrompt.id,
      targetIds: ['p2'],
    });
    expect(drawn.ok).toBe(true);
    expect(playerOf(drawn.state, 'p2').hand).toHaveLength(3);
    expect(playerOf(drawn.state, 'p3').hand).toHaveLength(3);

    const luanjiDraws = test.drawEvents.filter(
      (event) => event.sourceEffectId === LUANJI_SKILL_ID,
    );
    expect(luanjiDraws.map((event) => event.playerId)).toEqual(['p2', 'p3']);
    expect(luanjiDraws.every((event) => event.count === 1 && event.cause === 'skill')).toBe(
      true,
    );

    // The deferred discard step runs only after every draw resolved.
    expect(drawn.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    const discardPrompt = drawn.state.pendingPrompt as ChooseCardsPrompt;
    expect(discardPrompt.playerId).toBe('p2');
    expect(discardPrompt.minCount).toBe(1);
    expect(discardPrompt.maxCount).toBe(1);
    expect(discardPrompt.canPass).toBe(false);
    expect(discardPrompt.eligibleCardUids).toHaveLength(3);

    const [uid] = discardPrompt.eligibleCardUids;
    const discarded = dispatchAction(drawn.state, test.registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p2',
      promptId: discardPrompt.id,
      cardUids: [uid!],
    });
    expect(discarded.ok).toBe(true);
    expect(playerOf(discarded.state, 'p2').hand).toHaveLength(2);
    expect(test.discardEvents).toHaveLength(1);
    expect(test.discardEvents[0]).toMatchObject({
      playerId: 'p2',
      cardUids: [uid],
      cause: 'other_effect',
      sourcePlayerId: 'p1',
      sourceEffectId: LUANJI_SKILL_ID,
    });

    // 乱击 ends 袁绍's turn; it must not be offered again when it comes back.
    expect(discarded.state.currentPlayerId).toBe('p2');

    const p2Pass = dispatchAction(discarded.state, test.registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: discarded.state.pendingPrompt!.id,
    });
    expect(p2Pass.ok).toBe(true);
    const p3Pass = dispatchAction(p2Pass.state, test.registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: p2Pass.state.pendingPrompt!.id,
    });
    expect(p3Pass.ok).toBe(true);
    expect(p3Pass.state.currentPlayerId).toBe('p1');

    const turnPrompt = p3Pass.state.pendingPrompt as TurnActionPrompt;
    expect(turnPrompt.activatableSkills.map((skill) => skill.skillId)).not.toContain(
      LUANJI_SKILL_ID,
    );

    const second = dispatchAction(p3Pass.state, test.registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: LUANJI_SKILL_ID,
      promptId: turnPrompt.id,
    });
    expect(second.ok).toBe(false);
    expect(second.error).toContain('cannot be activated');
  });
});

// ---------------------------------------------------------------------------
// 血裔: 手牌上限
// ---------------------------------------------------------------------------

describe('血裔: 手牌上限 7 + 2X', () => {
  it('counts only other active 群 generals', () => {
    const match = createYuanshaoMatch({
      generalSlugs: { p1: 'yuanshao', p2: 'lvbu', p3: 'jiaxu' },
    });
    expect(queryMaxHandSize(match.state, match.registry, 'p1')).toBe(11);

    // Non-owners do not get the modifier.
    expect(queryMaxHandSize(match.state, match.registry, 'p2')).toBeNull();

    playerOf(match.state, 'p3').hasLeftGame = true;
    expect(queryMaxHandSize(match.state, match.registry, 'p1')).toBe(9);

    const nonQun = createYuanshaoMatch({
      generalSlugs: { p1: 'yuanshao', p2: 'lvbu', p3: 'guanyu' },
    });
    expect(queryMaxHandSize(nonQun.state, nonQun.registry, 'p1')).toBe(9);
  });
});

// ---------------------------------------------------------------------------
// 血裔: xueyiOverflowPolicy = block_extra_draw
// ---------------------------------------------------------------------------

describe('血裔: block_extra_draw', () => {
  function blockMatch(handSize: number) {
    const match = createYuanshaoMatch({
      generalSlugs: { p1: 'yuanshao', p2: 'lvbu' },
      policyOverrides: { xueyiOverflowPolicy: 'block_extra_draw' },
      hands: { p1: fillerDefIds(handSize), p2: fillerDefIds(2), p3: fillerDefIds(2) },
    });
    clearPrompt(match.state);
    return match;
  }

  it('truncates a draw to the remaining capacity', () => {
    const match = blockMatch(8); // cap 9 (one other 群 general) => remaining 1
    pushAndDrain(match, { type: 'DRAW_CARDS', playerId: 'p1', count: 3, cause: 'skill' });

    expect(playerOf(match.state, 'p1').hand).toHaveLength(9);
    const draw = match.drawEvents.find((event) => event.playerId === 'p1')!;
    expect(draw.count).toBe(1);
    expect(draw.drawnCards).toHaveLength(1);
  });

  it('cancels a draw entirely when the hand is already at the cap', () => {
    const match = blockMatch(9);
    pushAndDrain(match, { type: 'DRAW_CARDS', playerId: 'p1', count: 2, cause: 'skill' });

    expect(playerOf(match.state, 'p1').hand).toHaveLength(9);
    const draw = match.drawEvents.find((event) => event.playerId === 'p1')!;
    expect(draw.count).toBe(0);
    expect(draw.drawnCards).toBeUndefined();
  });

  it('does not cap setup draws or non-owners', () => {
    const setup = blockMatch(9);
    pushAndDrain(setup, { type: 'DRAW_CARDS', playerId: 'p1', count: 3, cause: 'setup' });
    expect(playerOf(setup.state, 'p1').hand).toHaveLength(12);

    const other = blockMatch(2);
    pushAndDrain(other, { type: 'DRAW_CARDS', playerId: 'p2', count: 3, cause: 'skill' });
    expect(playerOf(other.state, 'p2').hand).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// 血裔: xueyiOverflowPolicy = discard_to_cap_immediately
// ---------------------------------------------------------------------------

describe('血裔: discard_to_cap_immediately', () => {
  function overflowMatch(handSize: number, extraHand: string[] = []) {
    const match = createYuanshaoMatch({
      generalSlugs: { p1: 'yuanshao', p2: 'lvbu' },
      policyOverrides: { xueyiOverflowPolicy: 'discard_to_cap_immediately' },
      hands: { p1: fillerDefIds(handSize), p2: extraHand, p3: fillerDefIds(1) },
    });
    clearPrompt(match.state);
    return match;
  }

  it('asks the owner to discard the excess after a draw, with cause overflow', () => {
    const match = overflowMatch(8); // cap 9, draw 3 => excess 2
    pushAndDrain(match, { type: 'DRAW_CARDS', playerId: 'p1', count: 3, cause: 'skill' });

    expect(playerOf(match.state, 'p1').hand).toHaveLength(11);
    expect(match.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');

    const prompt = match.state.pendingPrompt as ChooseCardsPrompt;
    expect(prompt.playerId).toBe('p1');
    expect(prompt.minCount).toBe(2);
    expect(prompt.maxCount).toBe(2);
    expect(prompt.canPass).toBe(false);
    expect(prompt.purpose).toBe('xueyi_overflow');
    expect(prompt.eligibleCardUids).toHaveLength(11);

    const uids = prompt.eligibleCardUids.slice(0, 2);
    const resolved = dispatchAction(match.state, match.registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: prompt.id,
      cardUids: uids,
    });
    expect(resolved.ok).toBe(true);
    expect(playerOf(resolved.state, 'p1').hand).toHaveLength(9);
    expect(match.discardEvents).toHaveLength(1);
    expect(match.discardEvents[0]).toMatchObject({
      playerId: 'p1',
      cardUids: uids,
      cause: 'overflow',
      sourceEffectId: XUEYI_SKILL_ID,
    });
  });

  it('also reacts to TRANSFER_CARDS that push the owner over the cap', () => {
    const match = overflowMatch(8, ['fire_sha_blue', 'water_sha_green', 'ice_sha_red']);
    const movingUids = playerOf(match.state, 'p2').hand.map((card) => card.uid);

    pushAndDrain(match, {
      type: 'TRANSFER_CARDS',
      fromPlayerId: 'p2',
      toPlayerId: 'p1',
      cardUids: movingUids,
      cause: 'swap',
      sourcePlayerId: 'p2',
    });

    expect(playerOf(match.state, 'p1').hand).toHaveLength(11);
    const prompt = match.state.pendingPrompt as ChooseCardsPrompt;
    expect(prompt.kind).toBe('CHOOSE_CARDS');
    expect(prompt.playerId).toBe('p1');
    expect(prompt.minCount).toBe(2);

    const resolved = dispatchAction(match.state, match.registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: prompt.id,
      cardUids: prompt.eligibleCardUids.slice(0, 2),
    });
    expect(resolved.ok).toBe(true);
    expect(playerOf(resolved.state, 'p1').hand).toHaveLength(9);
    expect(match.discardEvents[0]).toMatchObject({ playerId: 'p1', cause: 'overflow' });
  });
});
