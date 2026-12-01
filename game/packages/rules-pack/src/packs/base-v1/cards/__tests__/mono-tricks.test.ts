import { describe, expect, it } from 'vitest';

import type {
  CardInstance,
  ChallengeState,
  ChooseTargetPrompt,
  EffectiveCardView,
  MonoColor,
  PlayerId,
  RulePolicy,
} from '@u3k/protocol';
import type {
  CardPlugin,
  EngineHelpers,
  EngineState,
  GameEvent,
  PlayerState,
  ResolutionFrame,
} from '@u3k/engine';

import { createCardInstance } from '../../../../assets/asset-loader.js';
import { DEFAULT_RULE_POLICY } from '../../policy.js';
import { CHAIN_CONDUCTION_HOOK, MONO_TRICK_CARDS } from '../mono-tricks.js';

// ---------------------------------------------------------------------------
// Lightweight engine harness
// ---------------------------------------------------------------------------

interface HarnessOptions {
  playerIds?: PlayerId[];
  direction?: 'ccw' | 'cw';
  chained?: PlayerId[];
  challenge?: ChallengeState | null;
  policy?: Partial<RulePolicy>;
  hand?: Record<PlayerId, CardInstance[]>;
}

interface SuspendedPrompt {
  prompt: Omit<ChooseTargetPrompt, 'id'>;
  handlerKey: string;
  meta: Record<string, unknown> | undefined;
}

interface BaseCardCall {
  card: CardInstance;
  effectiveColor: string | null;
  matchContent: boolean | undefined;
  sourcePlayerId: PlayerId | undefined;
}

const DEFAULT_PLAYERS: PlayerId[] = ['p1', 'p2', 'p3', 'p4'];

function makePlayer(id: PlayerId, seatIndex: number, hand: CardInstance[]): PlayerState {
  return {
    id,
    name: id,
    seatIndex,
    isBot: false,
    connected: true,
    general: null,
    hand,
    isChained: false,
    isFlipped: false,
    hasLightning: false,
    hasLeftGame: false,
    wushuangDeclared: false,
    wushuangVulnerable: false,
    wushuangMissedLastCycle: false,
    markers: {},
    usedLimitedSkills: [],
    lostSkills: [],
    identityRevealed: false,
    turnFlags: {},
    matchFlags: {},
  };
}

function toView(card: CardInstance): EffectiveCardView {
  return {
    uid: card.uid,
    base: card,
    color: card.baseColor,
    slug: card.slug,
    asSlugs: [card.slug],
    kind: card.kind,
    element: card.element,
    tags: [...card.baseTags],
    appliedModifiers: [],
  };
}

function createHarness(options: HarnessOptions = {}) {
  const playerIds = options.playerIds ?? DEFAULT_PLAYERS;
  const hand = options.hand ?? {};
  const chained = new Set(options.chained ?? []);
  const state: EngineState = {
    matchId: 'test-match',
    seed: 1,
    rngState: 1,
    mode: 'uno',
    policy: { ...DEFAULT_RULE_POLICY, ...options.policy },
    phase: 'playing',
    turnNumber: 1,
    direction: options.direction ?? 'ccw',
    currentPlayerId: playerIds[0] ?? 'p1',
    turnPhase: 'ACTION',
    deck: [],
    discardPile: [],
    baseCard: { card: null, effectiveColor: null, matchContent: true },
    challenge: options.challenge ?? null,
    players: playerIds.map((id, index) =>
      makePlayer(id, index, hand[id] ?? []),
    ),
    turnState: {
      playedCardCount: 0,
      drewCardCount: 0,
      extraPlaysAllowed: 0,
      skipNextPlayerCount: 0,
      revealedHandsTo: {},
      custom: {},
    },
    stack: [],
    pendingPrompt: null,
    pendingContinuation: null,
    logs: [],
    winner: null,
    nextEventSeq: 1,
    nextPromptSeq: 1,
    nextLogSeq: 1,
  };

  for (const player of state.players) {
    if (chained.has(player.id)) player.isChained = true;
  }

  const baseCalls: BaseCardCall[] = [];
  const prompts: SuspendedPrompt[] = [];
  const events: Array<Omit<GameEvent, 'id'>> = [];

  const getPlayer = (id: PlayerId): PlayerState => {
    const found = state.players.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`unknown player ${id}`);
    return found;
  };

  const nextId = (from: PlayerId, steps = 1): PlayerId => {
    const seated = state.players.filter((player) => !player.hasLeftGame);
    const index = seated.findIndex((player) => player.id === from);
    if (index < 0 || seated.length === 0) return from;
    const step = state.direction === 'cw' ? -steps : steps;
    const target = ((((index + step) % seated.length) + seated.length) % seated.length);
    return seated[target]?.id ?? from;
  };

  const helpers: EngineHelpers = {
    nextRandom: () => 0,
    randomInt: () => 0,
    shuffle: <T>(items: T[]) => [...items],
    getPlayer,
    getActivePlayers: () => state.players.filter((player) => !player.hasLeftGame),
    getNextPlayerId: (from, steps) => nextId(from, steps),
    queryCardView: (_playerId, card) => toView(card),
    canPlayCard: () => true,
    queryInteraction: () => null,
    isRuleEnabled: () => true,
    getRulePriority: (_ruleId, fallback) => fallback,
    pushEvent: (event) => {
      events.push(event);
      return `evt-${events.length}`;
    },
    suspendForPrompt: (prompt, handlerKey, meta) => {
      prompts.push({ prompt: prompt as Omit<ChooseTargetPrompt, 'id'>, handlerKey, meta });
    },
    addLog: () => {},
    drawRawCards: () => [],
    discardCard: (card) => {
      state.discardPile.push(card);
      for (const player of state.players) {
        player.hand = player.hand.filter((held) => held.uid !== card.uid);
      }
    },
    setBaseCard: (card, effectiveColor, matchContent, sourcePlayerId) => {
      baseCalls.push({ card, effectiveColor, matchContent, sourcePlayerId });
      state.baseCard = { card, effectiveColor, matchContent: matchContent ?? true, sourcePlayerId };
    },
    hasActiveSkill: () => false,
    markLimitedSkillUsed: () => {},
  };

  return { state, helpers, baseCalls, prompts, events, getPlayer };
}

type Harness = ReturnType<typeof createHarness>;

function trickCard(slug: string): CardPlugin {
  const plugin = MONO_TRICK_CARDS.find((candidate) => candidate.slug === slug);
  if (!plugin) throw new Error(`missing plugin ${slug}`);
  return plugin;
}

function playCard(
  harness: Harness,
  plugin: CardPlugin,
  play: {
    cards: CardInstance[];
    asSlug?: string;
    targetIds?: PlayerId[];
    playerId?: PlayerId;
    chosenColor?: MonoColor;
  },
): void {
  const playerId = play.playerId ?? 'p1';
  const event: Extract<GameEvent, { type: 'PLAY_CARD' }> = {
    id: 'event-1',
    type: 'PLAY_CARD',
    playerId,
    cardUids: play.cards.map((card) => card.uid),
    cards: play.cards,
    asSlug: play.asSlug ?? plugin.slug,
  };
  if (play.targetIds !== undefined) event.targetIds = play.targetIds;
  if (play.chosenColor !== undefined) event.chosenColor = play.chosenColor;
  const frame: ResolutionFrame = {
    frameId: 'frame-1',
    event,
    phase: 'APPLY',
    canceled: false,
    cursor: 0,
    locals: {},
    resolvedTriggerIds: [],
  };
  plugin.onPlay(harness.state, frame, harness.helpers);
}

function resolveTrick(
  harness: Harness,
  plugin: CardPlugin,
  payload: {
    trickSlug: string;
    card: CardInstance;
    sourcePlayerId?: PlayerId;
    targetId?: PlayerId;
    targetIds?: PlayerId[];
  },
): void {
  const event: Extract<GameEvent, { type: 'RESOLVE_TRICK' }> = {
    id: 'event-resolve',
    type: 'RESOLVE_TRICK',
    trickSlug: payload.trickSlug,
    trickCard: payload.card,
    effectiveTags: [...payload.card.baseTags],
    baseTags: [...payload.card.baseTags],
    sourcePlayerId: payload.sourcePlayerId ?? 'p1',
  };
  if (payload.targetId !== undefined) event.targetId = payload.targetId;
  if (payload.targetIds !== undefined) event.targetIds = payload.targetIds;
  const frame: ResolutionFrame = {
    frameId: 'frame-resolve',
    event,
    phase: 'APPLY',
    canceled: false,
    cursor: 0,
    locals: {},
    resolvedTriggerIds: [],
  };
  plugin.onResolveTrick?.(harness.state, frame, harness.helpers);
}

function respondTargets(harness: Harness, plugin: CardPlugin, targetIds: PlayerId[]): void {
  const suspended = harness.prompts[harness.prompts.length - 1];
  if (!suspended) throw new Error('no suspended prompt to respond to');
  const handler = plugin.continuations?.find((candidate) => candidate.key === suspended.handlerKey);
  if (!handler) throw new Error(`no continuation for ${suspended.handlerKey}`);
  handler.handle(
    harness.state,
    { type: 'RESPOND_TARGETS', playerId: 'p1', promptId: 'prompt-1', targetIds },
    { promptId: 'prompt-1', handlerKey: suspended.handlerKey, meta: suspended.meta },
    undefined,
    harness.helpers,
  );
}

function pass(harness: Harness, plugin: CardPlugin): void {
  const suspended = harness.prompts[harness.prompts.length - 1];
  if (!suspended) throw new Error('no suspended prompt to respond to');
  const handler = plugin.continuations?.find((candidate) => candidate.key === suspended.handlerKey);
  if (!handler) throw new Error(`no continuation for ${suspended.handlerKey}`);
  handler.handle(
    harness.state,
    { type: 'PASS', playerId: 'p1', promptId: 'prompt-1' },
    { promptId: 'prompt-1', handlerKey: suspended.handlerKey, meta: suspended.meta },
    undefined,
    harness.helpers,
  );
}

function drawFrame(harness: Harness, payload: {
  playerId: PlayerId;
  count: number;
  cause?: 'setup' | 'turn_draw' | 'chain_conduct' | 'skill';
  replaced?: boolean;
}): ResolutionFrame {
  const event: Extract<GameEvent, { type: 'DRAW_CARDS' }> = {
    id: 'event-draw',
    type: 'DRAW_CARDS',
    playerId: payload.playerId,
    count: payload.count,
    cause: payload.cause ?? 'turn_draw',
  };
  if (payload.replaced !== undefined) event.replaced = payload.replaced;
  return {
    frameId: 'frame-draw',
    event,
    phase: 'AFTER',
    canceled: false,
    cursor: 0,
    locals: {},
    resolvedTriggerIds: [],
  };
}

const JUE_DOU = (): CardPlugin => trickCard('jue_dou');
const LE_BU = (): CardPlugin => trickCard('le_bu_si_shu');
const DOU_ZHUAN = (): CardPlugin => trickCard('dou_zhuan_xing_yi');
const TIE_SUO = (): CardPlugin => trickCard('tie_suo_lian_huan');

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('MONO_TRICK_CARDS', () => {
  it('exports the four mono tricks in rules order', () => {
    expect(MONO_TRICK_CARDS.map((card) => card.slug)).toEqual([
      'jue_dou',
      'le_bu_si_shu',
      'dou_zhuan_xing_yi',
      'tie_suo_lian_huan',
    ]);
  });

  it('declares every trick as a mono trick card', () => {
    for (const card of MONO_TRICK_CARDS) {
      expect(card.kind).toBe('trick');
      expect(card.isWild).toBe(false);
      expect(card.defaultTags).toEqual(expect.arrayContaining(['trick', 'mono', 'mono_trick', card.slug]));
    }
  });

  it('carries the behavioural tags the rules matrix matches on', () => {
    expect(JUE_DOU().defaultTags).toContain('starts_challenge');
    expect(LE_BU().defaultTags).toContain('turn_skip');
    expect(JUE_DOU().nameCn).toBe('决斗');
    expect(LE_BU().nameCn).toBe('乐不思蜀');
    expect(DOU_ZHUAN().nameCn).toBe('斗转星移');
    expect(TIE_SUO().nameCn).toBe('铁索连环');
  });

  it('exposes a resolve handler for every trick', () => {
    for (const card of MONO_TRICK_CARDS) {
      expect(typeof card.onResolveTrick).toBe('function');
    }
  });
});

// ---------------------------------------------------------------------------
// 决斗
// ---------------------------------------------------------------------------

describe('决斗 (jue_dou)', () => {
  it('sets the base card and resolves straight away when a target is given', () => {
    const harness = createHarness();
    const card = createCardInstance('jue_dou_red');

    playCard(harness, JUE_DOU(), { cards: [card], targetIds: ['p3'] });

    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'red', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.prompts).toEqual([]);
    expect(harness.events).toEqual([
      {
        type: 'RESOLVE_TRICK',
        trickSlug: 'jue_dou',
        trickCard: card,
        effectiveTags: card.baseTags,
        baseTags: card.baseTags,
        sourcePlayerId: 'p1',
        targetId: 'p3',
      },
    ]);
  });

  it('ignores the caster when they are listed as the target', () => {
    const harness = createHarness();
    const card = createCardInstance('jue_dou_blue');

    playCard(harness, JUE_DOU(), { cards: [card], targetIds: ['p1'] });

    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:jue_dou:target');
    expect(harness.events).toEqual([]);
  });

  it('suspends a single-target 选择目标 prompt when no target was passed', () => {
    const harness = createHarness();
    const card = createCardInstance('jue_dou_yellow');

    playCard(harness, JUE_DOU(), { cards: [card] });

    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'yellow', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.events).toEqual([]);
    expect(harness.prompts).toHaveLength(1);

    const prompt = harness.prompts[0]?.prompt;
    expect(prompt?.kind).toBe('CHOOSE_TARGET');
    expect(prompt?.playerId).toBe('p1');
    expect(prompt?.canPass).toBe(false);
    expect(prompt?.minCount).toBe(1);
    expect(prompt?.maxCount).toBe(1);
    expect(prompt?.eligiblePlayerIds).toEqual(['p2', 'p3', 'p4']);
  });

  it('pushes the resolution once the caster picks a target', () => {
    const harness = createHarness();
    const card = createCardInstance('jue_dou_green');

    playCard(harness, JUE_DOU(), { cards: [card] });
    respondTargets(harness, JUE_DOU(), ['p2']);

    expect(harness.events).toEqual([
      {
        type: 'RESOLVE_TRICK',
        trickSlug: 'jue_dou',
        trickCard: card,
        effectiveTags: card.baseTags,
        baseTags: card.baseTags,
        sourcePlayerId: 'p1',
        targetId: 'p2',
      },
    ]);
  });

  it('rejects targets outside the offered set', () => {
    const harness = createHarness({ playerIds: ['p1', 'p2'] });
    const card = createCardInstance('jue_dou_red');

    playCard(harness, JUE_DOU(), { cards: [card] });
    respondTargets(harness, JUE_DOU(), ['p1']);

    expect(harness.events).toEqual([]);
  });

  it('does not prompt when nobody else is left in the match', () => {
    const harness = createHarness({ playerIds: ['p1'] });
    playCard(harness, JUE_DOU(), { cards: [createCardInstance('jue_dou_red')] });

    expect(harness.prompts).toEqual([]);
    expect(harness.events).toEqual([]);
    expect(harness.baseCalls).toHaveLength(1);
  });

  it('enters 决战 with +2 penalty, target first, and a challenge step', () => {
    const harness = createHarness();
    const card = createCardInstance('jue_dou_red');

    resolveTrick(harness, JUE_DOU(), { trickSlug: 'jue_dou', card, targetId: 'p2' });

    expect(harness.state.challenge).toEqual({
      active: true,
      kind: 'duel',
      penalty: 2,
      sourcePlayerId: 'p1',
      lastCardSlug: 'jue_dou',
      onlyWeijisifuAllowed: false,
      duelParticipants: ['p1', 'p2'],
      duelResponderId: 'p2',
      afterVictimNextRule: 'victim_next',
    });
    expect(harness.events).toEqual([{ type: 'CHALLENGE_STEP', responderId: 'p2' }]);
  });

  it('extends a running 决战 by +2', () => {
    const harness = createHarness({
      challenge: {
        active: true,
        kind: 'duel',
        penalty: 4,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jue_dou',
        onlyWeijisifuAllowed: false,
        duelParticipants: ['p2', 'p3'],
        duelResponderId: 'p3',
      },
    });
    const card = createCardInstance('jue_dou_blue');

    resolveTrick(harness, JUE_DOU(), { trickSlug: 'jue_dou', card, targetId: 'p4' });

    expect(harness.state.challenge?.kind).toBe('duel');
    expect(harness.state.challenge?.penalty).toBe(6);
    expect(harness.state.challenge?.duelParticipants).toEqual(['p1', 'p4']);
    expect(harness.state.challenge?.duelResponderId).toBe('p4');
    expect(harness.state.challenge?.afterVictimNextRule).toBe('victim_next');
  });

  it('does nothing on a resolution without a target', () => {
    const harness = createHarness();
    resolveTrick(harness, JUE_DOU(), { trickSlug: 'jue_dou', card: createCardInstance('jue_dou_red') });

    expect(harness.state.challenge).toBeNull();
    expect(harness.events).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 乐不思蜀
// ---------------------------------------------------------------------------

describe('乐不思蜀 (le_bu_si_shu)', () => {
  it('sets the mono base card and targets the next player', () => {
    const harness = createHarness();
    const card = createCardInstance('le_bu_si_shu_green');

    playCard(harness, LE_BU(), { cards: [card] });

    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'green', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.events).toHaveLength(1);
    expect(harness.events[0]).toMatchObject({
      type: 'RESOLVE_TRICK',
      trickSlug: 'le_bu_si_shu',
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });
  });

  it('follows the current direction when picking the next player', () => {
    const cw = createHarness({ direction: 'cw' });
    playCard(cw, LE_BU(), { cards: [createCardInstance('le_bu_si_shu_red')] });
    expect(cw.events[0]).toMatchObject({ targetId: 'p4' });
  });

  it('adds one skipped player per resolution', () => {
    const harness = createHarness();
    const card = createCardInstance('le_bu_si_shu_red');

    resolveTrick(harness, LE_BU(), { trickSlug: 'le_bu_si_shu', card, targetId: 'p2' });
    expect(harness.state.turnState.skipNextPlayerCount).toBe(1);

    resolveTrick(harness, LE_BU(), { trickSlug: 'le_bu_si_shu', card, targetId: 'p3' });
    expect(harness.state.turnState.skipNextPlayerCount).toBe(2);
  });

  describe('non-colour (wild) play', () => {
    const wildLeBu = (): CardInstance => ({ ...createCardInstance('le_bu_si_shu_red'), baseColor: 'wild' });

    it('keeps the running base under keep_previous_base', () => {
      const previous = createCardInstance('wind_sha_blue');
      const harness = createHarness({ policy: { nonColorWildBasePolicy: 'keep_previous_base' } });
      harness.helpers.setBaseCard(previous, 'blue', true, 'p2');

      playCard(harness, LE_BU(), { cards: [wildLeBu()] });

      expect(harness.baseCalls).toHaveLength(1);
      expect(harness.state.baseCard.card).toBe(previous);
      expect(harness.state.baseCard.effectiveColor).toBe('blue');
      expect(harness.events[0]).toMatchObject({ type: 'RESOLVE_TRICK', trickSlug: 'le_bu_si_shu' });
    });

    it('keeps the colour but clears matching under wild_clears_content_keeps_color', () => {
      const previous = createCardInstance('wind_sha_blue');
      const harness = createHarness({ policy: { nonColorWildBasePolicy: 'wild_clears_content_keeps_color' } });
      harness.helpers.setBaseCard(previous, 'blue', true, 'p2');

      playCard(harness, LE_BU(), { cards: [wildLeBu()] });

      expect(harness.state.baseCard.effectiveColor).toBe('blue');
      expect(harness.state.baseCard.matchContent).toBe(false);
      expect(harness.baseCalls[1]).toMatchObject({ effectiveColor: 'blue', matchContent: false, sourcePlayerId: 'p1' });
    });

    it('overwrites the base without a colour under overwrite_base', () => {
      const previous = createCardInstance('wind_sha_red');
      const harness = createHarness({ policy: { nonColorWildBasePolicy: 'overwrite_base' } });
      harness.helpers.setBaseCard(previous, 'red', true, 'p2');

      playCard(harness, LE_BU(), { cards: [wildLeBu()] });

      expect(harness.baseCalls[1]).toMatchObject({ effectiveColor: null, matchContent: true });
      expect(harness.state.baseCard.effectiveColor).toBeNull();
    });

    it('uses a chosen colour as the base colour', () => {
      const harness = createHarness();
      playCard(harness, LE_BU(), { cards: [wildLeBu()], chosenColor: 'yellow' });

      expect(harness.state.baseCard.effectiveColor).toBe('yellow');
      expect(harness.state.baseCard.matchContent).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// 斗转星移
// ---------------------------------------------------------------------------

describe('斗转星移 (dou_zhuan_xing_yi)', () => {
  it('sets the base card and resolves the direction flip', () => {
    const harness = createHarness();
    const card = createCardInstance('dou_zhuan_xing_yi_blue');

    playCard(harness, DOU_ZHUAN(), { cards: [card] });

    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'blue', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.events).toEqual([
      {
        type: 'RESOLVE_TRICK',
        trickSlug: 'dou_zhuan_xing_yi',
        trickCard: card,
        effectiveTags: card.baseTags,
        baseTags: card.baseTags,
        sourcePlayerId: 'p1',
      },
    ]);
  });

  it('flips ccw <-> cw', () => {
    const harness = createHarness({ direction: 'ccw' });
    const card = createCardInstance('dou_zhuan_xing_yi_red');

    resolveTrick(harness, DOU_ZHUAN(), { trickSlug: 'dou_zhuan_xing_yi', card });
    expect(harness.state.direction).toBe('cw');

    resolveTrick(harness, DOU_ZHUAN(), { trickSlug: 'dou_zhuan_xing_yi', card });
    expect(harness.state.direction).toBe('ccw');
  });

  it('picks the next player along the flipped direction', () => {
    const harness = createHarness();
    playCard(harness, DOU_ZHUAN(), { cards: [createCardInstance('dou_zhuan_xing_yi_green')] });
    resolveTrick(harness, DOU_ZHUAN(), {
      trickSlug: 'dou_zhuan_xing_yi',
      card: createCardInstance('dou_zhuan_xing_yi_green'),
    });

    expect(harness.helpers.getNextPlayerId('p1')).toBe('p4');
  });
});

// ---------------------------------------------------------------------------
// 铁索连环
// ---------------------------------------------------------------------------

describe('铁索连环 (tie_suo_lian_huan)', () => {
  it('sets the base card and pushes one resolution per target in reverse', () => {
    const harness = createHarness();
    const card = createCardInstance('tie_suo_lian_huan_yellow');

    playCard(harness, TIE_SUO(), { cards: [card], targetIds: ['p2', 'p3'] });

    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'yellow', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.prompts).toEqual([]);
    expect(harness.events.map((event) => (event as { targetId?: PlayerId }).targetId)).toEqual(['p3', 'p2']);
    expect(harness.events).toEqual([
      {
        type: 'RESOLVE_TRICK',
        trickSlug: 'tie_suo_lian_huan',
        trickCard: card,
        effectiveTags: card.baseTags,
        baseTags: card.baseTags,
        sourcePlayerId: 'p1',
        targetId: 'p3',
      },
      {
        type: 'RESOLVE_TRICK',
        trickSlug: 'tie_suo_lian_huan',
        trickCard: card,
        effectiveTags: card.baseTags,
        baseTags: card.baseTags,
        sourcePlayerId: 'p1',
        targetId: 'p2',
      },
    ]);
  });

  it('caps the target list at two and drops unknown players', () => {
    const harness = createHarness();
    const card = createCardInstance('tie_suo_lian_huan_red');

    playCard(harness, TIE_SUO(), { cards: [card], targetIds: ['p2', 'ghost', 'p3', 'p4'] });

    const targets = harness.events.map((event) => (event as { targetId?: PlayerId }).targetId);
    expect(targets).toHaveLength(2);
    expect(new Set(targets)).toEqual(new Set(['p2', 'p3']));
  });

  it('suspends a 0..2 prompt covering every seated player, self included', () => {
    const harness = createHarness();
    const card = createCardInstance('tie_suo_lian_huan_blue');

    playCard(harness, TIE_SUO(), { cards: [card] });

    expect(harness.events).toEqual([]);
    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:tie_suo:targets');

    const prompt = harness.prompts[0]?.prompt;
    expect(prompt?.kind).toBe('CHOOSE_TARGET');
    expect(prompt?.canPass).toBe(true);
    expect(prompt?.minCount).toBe(0);
    expect(prompt?.maxCount).toBe(2);
    expect(prompt?.eligiblePlayerIds).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('pushes the chosen targets from the continuation', () => {
    const harness = createHarness();
    const card = createCardInstance('tie_suo_lian_huan_green');

    playCard(harness, TIE_SUO(), { cards: [card] });
    respondTargets(harness, TIE_SUO(), ['p1', 'p4']);

    expect(harness.events.map((event) => (event as { targetId?: PlayerId }).targetId)).toEqual(['p4', 'p1']);
    expect(harness.state.baseCard.card).toBe(card);
  });

  it('allows passing on both targets', () => {
    const harness = createHarness();

    playCard(harness, TIE_SUO(), { cards: [createCardInstance('tie_suo_lian_huan_red')] });
    pass(harness, TIE_SUO());

    expect(harness.events).toEqual([]);
  });

  it('pushes CHAIN_TOGGLE for the resolved target', () => {
    const harness = createHarness();
    const card = createCardInstance('tie_suo_lian_huan_red');

    resolveTrick(harness, TIE_SUO(), { trickSlug: 'tie_suo_lian_huan', card, targetId: 'p3' });

    expect(harness.events).toEqual([
      { type: 'CHAIN_TOGGLE', sourcePlayerId: 'p1', targetIds: ['p3'] },
    ]);
  });

  it('handles every target when the resolution carries a target list', () => {
    const harness = createHarness();
    const card = createCardInstance('tie_suo_lian_huan_red');

    resolveTrick(harness, TIE_SUO(), { trickSlug: 'tie_suo_lian_huan', card, targetIds: ['p2', 'p3'] });

    expect(harness.events).toEqual([
      { type: 'CHAIN_TOGGLE', sourcePlayerId: 'p1', targetIds: ['p2', 'p3'] },
    ]);
  });

  it('ignores a resolution without any target', () => {
    const harness = createHarness();
    resolveTrick(harness, TIE_SUO(), {
      trickSlug: 'tie_suo_lian_huan',
      card: createCardInstance('tie_suo_lian_huan_red'),
    });
    expect(harness.events).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 横置传导
// ---------------------------------------------------------------------------

describe('CHAIN_CONDUCTION_HOOK', () => {
  it('is an AFTER hook on DRAW_CARDS with priority 30', () => {
    expect(CHAIN_CONDUCTION_HOOK.phase).toBe('AFTER');
    expect(CHAIN_CONDUCTION_HOOK.eventTypes).toEqual(['DRAW_CARDS']);
    expect(CHAIN_CONDUCTION_HOOK.priority).toBe(30);
  });

  it('fires for a chained drawer drawing more than two cards', () => {
    const harness = createHarness({ chained: ['p1', 'p2'] });
    const frame = drawFrame(harness, { playerId: 'p1', count: 3 });
    expect(CHAIN_CONDUCTION_HOOK.when(harness.state, frame, harness.helpers)).toBe(true);
  });

  it.each([
    ['the drawer is not chained', { chained: ['p2'] }, { playerId: 'p1' as PlayerId, count: 3 }],
    ['the draw is the setup deal', { chained: ['p1'] }, { playerId: 'p1' as PlayerId, count: 3, cause: 'setup' as const }],
    ['the draw is already a chain conduction', { chained: ['p1'] }, { playerId: 'p1' as PlayerId, count: 3, cause: 'chain_conduct' as const }],
    ['the draw was replaced upstream', { chained: ['p1'] }, { playerId: 'p1' as PlayerId, count: 3, replaced: true }],
    ['the draw is exactly two cards', { chained: ['p1'] }, { playerId: 'p1' as PlayerId, count: 2 }],
  ])('does not fire when %s', (_label, options, payload) => {
    const harness = createHarness(options);
    const frame = drawFrame(harness, payload);
    expect(CHAIN_CONDUCTION_HOOK.when(harness.state, frame, harness.helpers)).toBe(false);
  });

  it('resets every chain marker and conducts in ccw order', () => {
    const harness = createHarness({ chained: ['p1', 'p2', 'p4'] });
    const frame = drawFrame(harness, { playerId: 'p1', count: 4 });

    CHAIN_CONDUCTION_HOOK.run(harness.state, frame, harness.helpers);

    expect(harness.state.players.every((player) => player.isChained === false)).toBe(true);
    expect(harness.events).toEqual([
      {
        type: 'DRAW_CARDS',
        playerId: 'p2',
        count: 4,
        cause: 'chain_conduct',
        sourceCardSlug: 'tie_suo_lian_huan',
      },
      {
        type: 'DRAW_CARDS',
        playerId: 'p4',
        count: 4,
        cause: 'chain_conduct',
        sourceCardSlug: 'tie_suo_lian_huan',
      },
    ]);
  });

  it('conducts in cw order when the direction is reversed', () => {
    const harness = createHarness({ direction: 'cw', chained: ['p1', 'p2', 'p4'] });
    const frame = drawFrame(harness, { playerId: 'p1', count: 3 });

    CHAIN_CONDUCTION_HOOK.run(harness.state, frame, harness.helpers);

    expect(harness.events.map((event) => (event as { playerId?: PlayerId }).playerId)).toEqual(['p4', 'p2']);
  });

  it('never conducts to itself', () => {
    const harness = createHarness({ chained: ['p1'] });
    const frame = drawFrame(harness, { playerId: 'p1', count: 5 });

    CHAIN_CONDUCTION_HOOK.run(harness.state, frame, harness.helpers);

    expect(harness.events).toEqual([]);
    expect(harness.state.players[0]?.isChained).toBe(false);
  });

  it('does not re-enter on the draws it conducts itself', () => {
    const harness = createHarness({ chained: ['p1', 'p2', 'p3'] });
    const frame = drawFrame(harness, { playerId: 'p1', count: 3 });

    CHAIN_CONDUCTION_HOOK.run(harness.state, frame, harness.helpers);
    const conductedEvents = [...harness.events];

    // Every conducted draw must fail the gate, otherwise the wave would loop.
    for (const event of conductedEvents) {
      const conductedFrame: ResolutionFrame = {
        frameId: 'frame-conducted',
        event: { id: 'evt', ...event } as GameEvent,
        phase: 'AFTER',
        canceled: false,
        cursor: 0,
        locals: {},
        resolvedTriggerIds: [],
      };
      expect(CHAIN_CONDUCTION_HOOK.when(harness.state, conductedFrame, harness.helpers)).toBe(false);
    }

    // Re-running the hook on the same (now reset) board yields nothing new.
    CHAIN_CONDUCTION_HOOK.run(harness.state, frame, harness.helpers);
    expect(harness.events).toHaveLength(conductedEvents.length);
  });

  it('leaves unchained players untouched', () => {
    const harness = createHarness({ chained: ['p1', 'p3'] });
    const frame = drawFrame(harness, { playerId: 'p1', count: 3 });

    CHAIN_CONDUCTION_HOOK.run(harness.state, frame, harness.helpers);

    expect(harness.getPlayer('p2').isChained).toBe(false);
    expect(harness.getPlayer('p3').isChained).toBe(false);
    expect(harness.events.map((event) => (event as { playerId?: PlayerId }).playerId)).toEqual(['p3']);
  });
});
