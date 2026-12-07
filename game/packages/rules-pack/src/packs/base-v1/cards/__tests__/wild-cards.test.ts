import { describe, expect, it } from 'vitest';

import type {
  CardInstance,
  ChallengeState,
  ChooseColorPrompt,
  ChooseTargetPrompt,
  ClientAction,
  EffectiveCardView,
  MonoColor,
  PendingPrompt,
  PlayerId,
  RespondNanmanPrompt,
  RespondWuxiePrompt,
  RulePolicy,
} from '@u3k/protocol';
import type {
  CardPlugin,
  EngineHelpers,
  EngineState,
  EventHook,
  GameEvent,
  PlayerState,
  ResolutionFrame,
} from '@u3k/engine';

import { createCardInstance } from '../../../../assets/asset-loader.js';
import { DEFAULT_RULE_POLICY, mergeRulePolicy } from '../../policy.js';
import { LIGHTNING_JUDGE_HOOK, WILD_CARDS, WUXIE_RESPONSE_HOOK } from '../wild-cards.js';

// ---------------------------------------------------------------------------
// Lightweight engine harness
// ---------------------------------------------------------------------------

interface HarnessOptions {
  hands?: Partial<Record<PlayerId, CardInstance[]>>;
  deck?: CardInstance[];
  challenge?: ChallengeState | null;
  policy?: Partial<RulePolicy>;
  baseCard?: EngineState['baseCard'];
}

interface SuspendedPrompt {
  prompt: Omit<PendingPrompt, 'id'>;
  handlerKey: string;
  meta: Record<string, unknown> | undefined;
}

interface BaseCardCall {
  card: CardInstance;
  effectiveColor: string | null;
  matchContent: boolean | undefined;
  sourcePlayerId: PlayerId | undefined;
}

const SEATS: PlayerId[] = ['p1', 'p2', 'p3'];

function makePlayer(id: PlayerId, seatIndex: number, hand: CardInstance[] = []): PlayerState {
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
  const asSlugs = card.baseTags.includes('sha') ? [card.slug, 'sha'] : [card.slug];
  return {
    uid: card.uid,
    base: card,
    color: card.baseColor,
    slug: card.slug,
    asSlugs,
    kind: card.kind,
    element: card.element,
    tags: [...card.baseTags],
    appliedModifiers: [],
  };
}

function createHarness(options: HarnessOptions = {}) {
  const players = SEATS.map((id, index) =>
    makePlayer(id, index, [...(options.hands?.[id] ?? [])]),
  );

  const state: EngineState = {
    matchId: 'test-match',
    seed: 1,
    rngState: 1,
    mode: 'uno',
    policy: mergeRulePolicy(DEFAULT_RULE_POLICY, options.policy),
    phase: 'playing',
    turnNumber: 1,
    direction: 'cw',
    currentPlayerId: 'p1',
    turnPhase: 'ACTION',
    deck: [...(options.deck ?? [])],
    discardPile: [],
    baseCard: options.baseCard ?? { card: null, effectiveColor: null, matchContent: true },
    challenge: options.challenge ?? null,
    players,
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

  const baseCalls: BaseCardCall[] = [];
  const prompts: SuspendedPrompt[] = [];
  const events: Array<Omit<GameEvent, 'id'>> = [];
  const discarded: CardInstance[] = [];

  const getPlayer = (id: PlayerId): PlayerState => {
    const found = state.players.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`unknown player ${id}`);
    return found;
  };

  const helpers: EngineHelpers = {
    nextRandom: () => 0,
    randomInt: () => 0,
    shuffle: <T,>(items: T[]) => [...items],
    getPlayer,
    getActivePlayers: () => state.players.filter((player) => !player.hasLeftGame),
    getNextPlayerId: (fromPlayerId, steps = 1) => {
      const active = state.players
        .filter((player) => !player.hasLeftGame)
        .sort((a, b) => a.seatIndex - b.seatIndex);
      if (active.length === 0) return fromPlayerId;
      const dir = state.direction === 'cw' ? 1 : -1;
      const found = active.findIndex((player) => player.id === fromPlayerId);
      let position = found < 0 ? 0 : found;
      for (let i = 0; i < steps; i += 1) {
        position = ((position + dir) % active.length + active.length) % active.length;
      }
      return active[position]!.id;
    },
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
      prompts.push({ prompt, handlerKey, meta });
    },
    addLog: () => {},
    drawRawCards: (count) => state.deck.splice(0, count),
    discardCard: (card) => {
      discarded.push(card);
      state.discardPile.push(card);
      for (const player of state.players) {
        player.hand = player.hand.filter((held) => held.uid !== card.uid);
      }
    },
    setBaseCard: (card, effectiveColor, matchContent, sourcePlayerId) => {
      baseCalls.push({ card, effectiveColor, matchContent, sourcePlayerId });
      state.baseCard = {
        card,
        effectiveColor,
        matchContent: matchContent ?? true,
        sourcePlayerId,
      };
    },
    hasActiveSkill: () => false,
    markLimitedSkillUsed: () => {},
  };

  const nextFrame = (event: GameEvent): ResolutionFrame => {
    const frame: ResolutionFrame = {
      frameId: `frame-${state.stack.length + 1}`,
      event,
      phase: 'APPLY',
      canceled: false,
      cursor: 0,
      locals: {},
      resolvedTriggerIds: [],
    };
    return frame;
  };

  return {
    state,
    helpers,
    baseCalls,
    prompts,
    events,
    discarded,
    getPlayer,
    nextFrame,
  };
}

type Harness = ReturnType<typeof createHarness>;

type PlayCardEvent = Extract<GameEvent, { type: 'PLAY_CARD' }>;
type ResolveTrickEvent = Extract<GameEvent, { type: 'RESOLVE_TRICK' }>;
type LightningJudgeEvent = Extract<GameEvent, { type: 'LIGHTNING_JUDGE' }>;

function playCard(
  harness: Harness,
  plugin: CardPlugin,
  play: {
    cards: CardInstance[];
    asSlug: string;
    chosenColor?: MonoColor;
    targetIds?: PlayerId[];
    playerId?: PlayerId;
  },
): ResolutionFrame {
  const playerId = play.playerId ?? 'p1';
  const event: PlayCardEvent = {
    id: `play-${harness.events.length + 1}`,
    type: 'PLAY_CARD',
    playerId,
    cardUids: play.cards.map((card) => card.uid),
    cards: play.cards,
    asSlug: play.asSlug,
    chosenColor: play.chosenColor,
    targetIds: play.targetIds,
  };
  const frame = harness.nextFrame(event);
  plugin.onPlay(harness.state, frame, harness.helpers);
  return frame;
}

function resolveTrick(
  harness: Harness,
  plugin: CardPlugin,
  options: {
    trickSlug: string;
    trickCard: CardInstance;
    sourcePlayerId?: PlayerId;
    targetId?: PlayerId;
    chosenColor?: MonoColor;
  },
): ResolutionFrame {
  const event: ResolveTrickEvent = {
    id: `trick-${harness.events.length + 1}`,
    type: 'RESOLVE_TRICK',
    trickSlug: options.trickSlug,
    trickCard: options.trickCard,
    effectiveTags: [...options.trickCard.baseTags],
    baseTags: [...options.trickCard.baseTags],
    sourcePlayerId: options.sourcePlayerId ?? 'p1',
    targetId: options.targetId,
    chosenColor: options.chosenColor,
  };
  const frame = harness.nextFrame(event);
  harness.state.stack.push(frame);
  plugin.onResolveTrick?.(harness.state, frame, harness.helpers);
  return frame;
}

function trickFrame(
  harness: Harness,
  options: {
    trickCard: CardInstance;
    trickSlug: string;
    sourcePlayerId?: PlayerId;
    targetId?: PlayerId;
  },
): ResolutionFrame {
  const event: ResolveTrickEvent = {
    id: `frame-${harness.events.length + 1}`,
    type: 'RESOLVE_TRICK',
    trickSlug: options.trickSlug,
    trickCard: options.trickCard,
    effectiveTags: [...options.trickCard.baseTags],
    baseTags: [...options.trickCard.baseTags],
    sourcePlayerId: options.sourcePlayerId ?? 'p1',
    targetId: options.targetId,
  };
  const frame = harness.nextFrame(event);
  harness.state.stack.push(frame);
  return frame;
}

function runHook(harness: Harness, hook: EventHook, frame: ResolutionFrame): boolean {
  if (!hook.when(harness.state, frame, harness.helpers)) return false;
  hook.run(harness.state, frame, harness.helpers);
  return true;
}

function lastPrompt(harness: Harness): Omit<PendingPrompt, 'id'> {
  const suspended = harness.prompts[harness.prompts.length - 1];
  if (!suspended) throw new Error('expected a suspended prompt');
  return suspended.prompt;
}

function respond(harness: Harness, plugin: CardPlugin, action: ClientAction): void {
  const suspended = harness.prompts[harness.prompts.length - 1];
  if (!suspended) throw new Error('no suspended prompt to respond to');
  const continuation = plugin.continuations?.find(
    (candidate) => candidate.key === suspended.handlerKey,
  );
  if (!continuation) throw new Error(`no continuation for ${suspended.handlerKey}`);
  const frame = harness.state.stack[harness.state.stack.length - 1];
  continuation.handle(
    harness.state,
    action,
    { promptId: 'prompt-1', handlerKey: suspended.handlerKey, meta: suspended.meta },
    frame,
    harness.helpers,
  );
}

function respondColor(harness: Harness, plugin: CardPlugin, color: MonoColor): void {
  respond(harness, plugin, { type: 'RESPOND_COLOR', playerId: 'p1', promptId: 'prompt-1', color });
}

function respondCards(
  harness: Harness,
  plugin: CardPlugin,
  cardUids: string[],
  playerId: PlayerId = 'p1',
): void {
  respond(harness, plugin, {
    type: 'RESPOND_CARDS',
    playerId,
    promptId: 'prompt-1',
    cardUids,
  });
}

function respondTargets(
  harness: Harness,
  plugin: CardPlugin,
  targetIds: PlayerId[],
): void {
  respond(harness, plugin, {
    type: 'RESPOND_TARGETS',
    playerId: 'p1',
    promptId: 'prompt-1',
    targetIds,
  });
}

function passPrompt(harness: Harness, plugin: CardPlugin): void {
  respond(harness, plugin, { type: 'PASS', playerId: 'p1', promptId: 'prompt-1' });
}

function wild(slug: string): CardPlugin {
  const plugin = WILD_CARDS.find((candidate) => candidate.slug === slug);
  if (!plugin) throw new Error(`${slug} plugin missing`);
  return plugin;
}

function makeHand(prefix: string, count: number): CardInstance[] {
  return Array.from({ length: count }, (_value, index) =>
    createCardInstance('wind_sha_red', `${prefix}#${index}`),
  );
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

describe('WILD_CARDS', () => {
  it('exports all seven wild cards in rules order', () => {
    expect(WILD_CARDS.map((card) => card.slug)).toEqual([
      'shan',
      'wuzhongshengyou',
      'weijisifu',
      'shandian',
      'wuxiekeji',
      'toulianghuanzhu',
      'nanmanruqin',
    ]);
    expect(WILD_CARDS.every((card) => card.isWild)).toBe(true);
    expect(WILD_CARDS.map((card) => card.kind)).toEqual([
      'basic',
      'trick',
      'trick',
      'trick',
      'trick',
      'trick',
      'trick',
    ]);
  });

  it('carries the behavioural tags used by the rule pack', () => {
    expect(wild('shan').defaultTags).toEqual(['basic', 'wild', 'shan']);
    expect(wild('weijisifu').defaultTags).toEqual([
      'trick',
      'wild',
      'wild_trick',
      'weijisifu',
      'starts_challenge',
      'picks_color',
    ]);
    expect(wild('nanmanruqin').defaultTags).toContain('picks_color');
    expect(wild('toulianghuanzhu').defaultTags).toContain('affects_hand');
    expect(wild('wuzhongshengyou').defaultTags).toContain('picks_color');
  });
});

// ---------------------------------------------------------------------------
// 闪
// ---------------------------------------------------------------------------

describe('闪 (wild basic)', () => {
  it('keeps the previous base card under keep_previous_base', () => {
    const previous = createCardInstance('wind_sha_red');
    const harness = createHarness({
      baseCard: { card: previous, effectiveColor: 'red', matchContent: true, sourcePlayerId: 'p2' },
    });
    const shan = createCardInstance('shan_wild');

    playCard(harness, wild('shan'), { cards: [shan], asSlug: 'shan' });

    expect(harness.baseCalls).toEqual([]);
    expect(harness.state.baseCard.card).toBe(previous);
    expect(harness.state.baseCard.effectiveColor).toBe('red');
  });

  it('clears content but keeps the colour under wild_clears_content_keeps_color', () => {
    const previous = createCardInstance('wind_sha_red');
    const harness = createHarness({
      policy: { nonColorWildBasePolicy: 'wild_clears_content_keeps_color' },
      baseCard: { card: previous, effectiveColor: 'red', matchContent: true },
    });
    const shan = createCardInstance('shan_wild');

    playCard(harness, wild('shan'), { cards: [shan], asSlug: 'shan' });

    expect(harness.baseCalls).toEqual([
      { card: shan, effectiveColor: 'red', matchContent: false, sourcePlayerId: 'p1' },
    ]);
  });

  it('hands a duel response to the other participant and emits CHALLENGE_STEP', () => {
    const harness = createHarness({
      challenge: {
        active: true,
        kind: 'duel',
        penalty: 2,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jue_dou',
        onlyWeijisifuAllowed: false,
        duelParticipants: ['p1', 'p2'],
        duelResponderId: 'p1',
      },
    });

    playCard(harness, wild('shan'), { cards: [createCardInstance('shan_wild')], asSlug: 'shan' });

    expect(harness.state.challenge?.active).toBe(true);
    expect(harness.state.challenge?.kind).toBe('duel');
    expect(harness.state.challenge?.duelResponderId).toBe('p2');
    expect(harness.events).toEqual([{ type: 'CHALLENGE_STEP', responderId: 'p2' }]);
  });

  it('keeps a 决战 chain active and passes the response to the next seat', () => {
    const harness = createHarness({
      challenge: {
        active: true,
        kind: 'jiusha_chain',
        penalty: 4,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jiu_sha',
        onlyWeijisifuAllowed: false,
      },
    });

    playCard(harness, wild('shan'), { cards: [createCardInstance('shan_wild')], asSlug: 'shan' });

    expect(harness.state.challenge).toEqual({
      active: true,
      kind: 'jiusha_chain',
      penalty: 4,
      sourcePlayerId: 'p2',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    });
    expect(harness.events).toEqual([{ type: 'CHALLENGE_STEP', responderId: 'p2' }]);
  });
});

// ---------------------------------------------------------------------------
// 无中生有
// ---------------------------------------------------------------------------

describe('无中生有', () => {
  it('asks for a colour, then pushes RESOLVE_TRICK with it', () => {
    const harness = createHarness();
    const card = createCardInstance('wuzhongshengyou_wild');

    playCard(harness, wild('wuzhongshengyou'), { cards: [card], asSlug: 'wuzhongshengyou' });

    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:wuzhong:color');
    const prompt = lastPrompt(harness) as ChooseColorPrompt;
    expect(prompt.kind).toBe('CHOOSE_COLOR');
    expect(prompt.allowedColors).toEqual(['red', 'yellow', 'blue', 'green']);
    expect(harness.events).toEqual([]);

    respondColor(harness, wild('wuzhongshengyou'), 'green');

    expect(harness.events).toEqual([
      {
        type: 'RESOLVE_TRICK',
        trickSlug: 'wuzhongshengyou',
        trickCard: card,
        effectiveTags: card.baseTags,
        baseTags: card.baseTags,
        sourcePlayerId: 'p1',
        targetId: undefined,
        chosenColor: 'green',
      },
    ]);
  });

  it('sets the chosen colour as the new base card on resolution', () => {
    const harness = createHarness();
    const card = createCardInstance('wuzhongshengyou_wild');

    const frame = resolveTrick(harness, wild('wuzhongshengyou'), {
      trickSlug: 'wuzhongshengyou',
      trickCard: card,
      sourcePlayerId: 'p1',
      chosenColor: 'yellow',
    });

    expect(frame.canceled).toBe(false);
    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'yellow', matchContent: true, sourcePlayerId: 'p1' },
    ]);
  });

  it('accepts a colour already supplied on PLAY_CARD without prompting', () => {
    const harness = createHarness();
    const card = createCardInstance('wuzhongshengyou_wild');

    playCard(harness, wild('wuzhongshengyou'), {
      cards: [card],
      asSlug: 'wuzhongshengyou',
      chosenColor: 'blue',
    });

    expect(harness.prompts).toEqual([]);
    expect(harness.events).toHaveLength(1);
    expect((harness.events[0] as ResolveTrickEvent).chosenColor).toBe('blue');
  });

  it('ignores resolution events for a different trick', () => {
    const harness = createHarness();
    const card = createCardInstance('wuzhongshengyou_wild');
    resolveTrick(harness, wild('wuzhongshengyou'), {
      trickSlug: 'nanmanruqin',
      trickCard: card,
      chosenColor: 'red',
    });
    expect(harness.baseCalls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 危机四伏
// ---------------------------------------------------------------------------

describe('危机四伏', () => {
  it('sets the base card and enters 决战 with +4 / only-weijisifu', () => {
    const harness = createHarness();
    const card = createCardInstance('weijisifu_wild');

    playCard(harness, wild('weijisifu'), { cards: [card], asSlug: 'weijisifu' });
    expect(harness.prompts[0]?.handlerKey).toBe('card:weijisifu:color');
    respondColor(harness, wild('weijisifu'), 'red');

    expect(harness.events).toHaveLength(1);
    resolveTrick(harness, wild('weijisifu'), {
      trickSlug: 'weijisifu',
      trickCard: card,
      sourcePlayerId: 'p1',
      chosenColor: 'red',
    });

    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'red', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.state.challenge).toEqual({
      active: true,
      kind: 'jiusha_chain',
      penalty: 4,
      sourcePlayerId: 'p1',
      lastCardSlug: 'weijisifu',
      onlyWeijisifuAllowed: true,
    });
  });

  it('extends an existing chain by +4', () => {
    const harness = createHarness({
      challenge: {
        active: true,
        kind: 'jiusha_chain',
        penalty: 2,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jiu_sha',
        onlyWeijisifuAllowed: false,
      },
    });
    const card = createCardInstance('weijisifu_wild');

    resolveTrick(harness, wild('weijisifu'), {
      trickSlug: 'weijisifu',
      trickCard: card,
      sourcePlayerId: 'p1',
      chosenColor: 'green',
    });

    expect(harness.state.challenge?.penalty).toBe(6);
    expect(harness.state.challenge?.onlyWeijisifuAllowed).toBe(true);
    expect(harness.state.challenge?.lastCardSlug).toBe('weijisifu');
  });

  it('extends a duel and flips the duel responder', () => {
    const harness = createHarness({
      challenge: {
        active: true,
        kind: 'duel',
        penalty: 2,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jue_dou',
        onlyWeijisifuAllowed: false,
        duelParticipants: ['p1', 'p2'],
        duelResponderId: 'p1',
      },
    });
    const card = createCardInstance('weijisifu_wild');

    resolveTrick(harness, wild('weijisifu'), {
      trickSlug: 'weijisifu',
      trickCard: card,
      sourcePlayerId: 'p1',
      chosenColor: 'blue',
    });

    expect(harness.state.challenge?.kind).toBe('duel');
    expect(harness.state.challenge?.penalty).toBe(6);
    expect(harness.state.challenge?.onlyWeijisifuAllowed).toBe(true);
    expect(harness.state.challenge?.duelResponderId).toBe('p2');
  });
});

// ---------------------------------------------------------------------------
// 闪电
// ---------------------------------------------------------------------------

describe('闪电', () => {
  it('places the lightning on the player without touching the base card', () => {
    const harness = createHarness();
    const card = createCardInstance('shandian_wild');

    playCard(harness, wild('shandian'), { cards: [card], asSlug: 'shandian' });

    expect(harness.getPlayer('p1').hasLightning).toBe(true);
    expect(harness.baseCalls).toEqual([]);
    expect(harness.events).toEqual([]);
  });

  it('judges a 雷杀: clears lightning, resolves and draws 5', () => {
    const thunderSha = createCardInstance('thunder_sha_red');
    const harness = createHarness({ deck: [thunderSha, createCardInstance('tao_red')] });
    harness.getPlayer('p1').hasLightning = true;

    const judgeEvent: LightningJudgeEvent = {
      id: 'judge-1',
      type: 'LIGHTNING_JUDGE',
      playerId: 'p1',
    };
    const frame = harness.nextFrame(judgeEvent);

    expect(runHook(harness, LIGHTNING_JUDGE_HOOK, frame)).toBe(true);
    expect(harness.getPlayer('p1').hasLightning).toBe(false);
    // 判定牌与真实【闪电】都会进入弃牌堆（没有牌被吞掉）。
    expect(harness.discarded.map((card) => card.slug)).toEqual(['thunder_sha', 'shandian']);
    expect(harness.state.discardPile.map((card) => card.slug)).toContain('shandian');
    expect(harness.state.deck).toHaveLength(1);
    // RESOLVE_TRICK 携带的是被判定掉的【闪电】本身（不是判定牌）。
    expect(harness.events).toHaveLength(1);
    expect(harness.events[0]).toMatchObject({
      type: 'RESOLVE_TRICK',
      trickSlug: 'shandian',
      trickCard: { slug: 'shandian' },
      sourcePlayerId: 'p1',
      targetId: 'p1',
    });

    resolveTrick(harness, wild('shandian'), {
      trickSlug: 'shandian',
      trickCard: thunderSha,
      sourcePlayerId: 'p1',
      targetId: 'p1',
    });

    expect(harness.events[1]).toEqual({
      type: 'DRAW_CARDS',
      playerId: 'p1',
      count: 5,
      cause: 'lightning',
      sourcePlayerId: 'p1',
      sourceCardSlug: 'shandian',
      sourceCard: thunderSha,
    });
  });

  it('passes a non-雷杀 lightning on to the next seat', () => {
    const revealed = createCardInstance('tao_red');
    const harness = createHarness({ deck: [revealed] });
    harness.getPlayer('p1').hasLightning = true;

    const frame = harness.nextFrame({
      id: 'judge-2',
      type: 'LIGHTNING_JUDGE',
      playerId: 'p1',
    } as LightningJudgeEvent);

    expect(runHook(harness, LIGHTNING_JUDGE_HOOK, frame)).toBe(true);
    expect(harness.getPlayer('p1').hasLightning).toBe(false);
    expect(harness.getPlayer('p2').hasLightning).toBe(true);
    expect(harness.events).toEqual([]);
    expect(harness.discarded).toEqual([revealed]);
  });

  it('does nothing when nobody has a lightning in front of them', () => {
    const harness = createHarness({ deck: [createCardInstance('tao_red')] });
    const frame = harness.nextFrame({
      id: 'judge-3',
      type: 'LIGHTNING_JUDGE',
      playerId: 'p1',
    } as LightningJudgeEvent);

    expect(runHook(harness, LIGHTNING_JUDGE_HOOK, frame)).toBe(false);
    expect(harness.state.deck).toHaveLength(1);
    expect(harness.events).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 无懈可击
// ---------------------------------------------------------------------------

describe('无懈可击', () => {
  it('is never playable as a turn action', () => {
    const harness = createHarness();
    const card = createCardInstance('wuxiekeji_wild');
    const plugin = wild('wuxiekeji');
    expect(plugin.canPlay?.(harness.state, 'p1', toView(card), harness.helpers)).toBe(false);
  });

  it('offers the affected player a RESPOND_WUXIE prompt', () => {
    const wuxie = createCardInstance('wuxiekeji_wild');
    const harness = createHarness({ hands: { p2: [wuxie] } });
    const trick = createCardInstance('nanmanruqin_wild');
    const frame = trickFrame(harness, {
      trickCard: trick,
      trickSlug: 'nanmanruqin',
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });

    expect(runHook(harness, WUXIE_RESPONSE_HOOK, frame)).toBe(true);
    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:wuxie:respond');
    const prompt = lastPrompt(harness) as RespondWuxiePrompt;
    expect(prompt.kind).toBe('RESPOND_WUXIE');
    expect(prompt.playerId).toBe('p2');
    expect(prompt.targetTrickName).toBe('南蛮入侵');
    expect(prompt.targetPlayerId).toBe('p2');
    expect(prompt.isCurrentlyCanceled).toBe(false);
    expect(prompt.wuxieCardUids).toEqual([wuxie.uid]);
  });

  it('cancels on an odd wuxie and allows a counter-wuxie chain', () => {
    const wuxieP2 = createCardInstance('wuxiekeji_wild', 'wuxie-p2');
    const wuxieP1 = createCardInstance('wuxiekeji_wild', 'wuxie-p1');
    const harness = createHarness({ hands: { p1: [wuxieP1], p2: [wuxieP2] } });
    const trick = createCardInstance('nanmanruqin_wild');
    const frame = trickFrame(harness, {
      trickCard: trick,
      trickSlug: 'nanmanruqin',
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });

    runHook(harness, WUXIE_RESPONSE_HOOK, frame);
    respondCards(harness, wild('wuxiekeji'), [wuxieP2.uid], 'p2');

    expect(harness.discarded).toEqual([wuxieP2]);
    expect(frame.canceled).toBe(true);
    expect(frame.cancelReason).toBe('wuxiekeji');
    expect((frame.event as ResolveTrickEvent).wuxieCount).toBe(1);

    expect(harness.prompts).toHaveLength(2);
    const counterPrompt = lastPrompt(harness) as RespondWuxiePrompt;
    expect(counterPrompt.playerId).toBe('p1');
    expect(counterPrompt.isCurrentlyCanceled).toBe(true);
    expect(counterPrompt.wuxieCardUids).toEqual([wuxieP1.uid]);

    respondCards(harness, wild('wuxiekeji'), [wuxieP1.uid], 'p1');

    expect(harness.discarded).toEqual([wuxieP2, wuxieP1]);
    expect(frame.canceled).toBe(false);
    expect(frame.cancelReason).toBeUndefined();
    expect((frame.event as ResolveTrickEvent).wuxieCount).toBe(2);
    expect(harness.prompts).toHaveLength(2);
  });

  it('does not allow a counter-wuxie when the policy forbids it', () => {
    const wuxieP2 = createCardInstance('wuxiekeji_wild', 'wuxie-p2');
    const wuxieP1 = createCardInstance('wuxiekeji_wild', 'wuxie-p1');
    const harness = createHarness({
      hands: { p1: [wuxieP1], p2: [wuxieP2] },
      policy: { wuxieCanCounterWuxie: false },
    });
    const trick = createCardInstance('nanmanruqin_wild');
    const frame = trickFrame(harness, {
      trickCard: trick,
      trickSlug: 'nanmanruqin',
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });

    runHook(harness, WUXIE_RESPONSE_HOOK, frame);
    respondCards(harness, wild('wuxiekeji'), [wuxieP2.uid], 'p2');

    expect(frame.canceled).toBe(true);
    expect(harness.prompts).toHaveLength(1);
  });

  it('leaves the trick untouched when the player passes', () => {
    const wuxie = createCardInstance('wuxiekeji_wild');
    const harness = createHarness({ hands: { p2: [wuxie] } });
    const trick = createCardInstance('nanmanruqin_wild');
    const frame = trickFrame(harness, {
      trickCard: trick,
      trickSlug: 'nanmanruqin',
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });

    runHook(harness, WUXIE_RESPONSE_HOOK, frame);
    passPrompt(harness, wild('wuxiekeji'));

    expect(frame.canceled).toBe(false);
    expect(harness.discarded).toEqual([]);
    expect(harness.prompts).toHaveLength(1);
  });

  it('respects wuxieScope when choosing who may respond', () => {
    const wuxieP3 = createCardInstance('wuxiekeji_wild');
    const trick = createCardInstance('nanmanruqin_wild');

    const selfOnly = createHarness({
      hands: { p3: [wuxieP3] },
      policy: { wuxieScope: 'trick_affecting_self' },
    });
    const selfFrame = trickFrame(selfOnly, {
      trickCard: trick,
      trickSlug: 'nanmanruqin',
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });
    expect(runHook(selfOnly, WUXIE_RESPONSE_HOOK, selfFrame)).toBe(false);
    expect(selfOnly.prompts).toEqual([]);

    const anyTrick = createHarness({
      hands: { p3: [wuxieP3] },
      policy: { wuxieScope: 'any_trick_cast' },
    });
    const anyFrame = trickFrame(anyTrick, {
      trickCard: trick,
      trickSlug: 'nanmanruqin',
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });
    expect(runHook(anyTrick, WUXIE_RESPONSE_HOOK, anyFrame)).toBe(true);
    expect((lastPrompt(anyTrick) as RespondWuxiePrompt).playerId).toBe('p3');
  });
});

// ---------------------------------------------------------------------------
// 偷梁换柱
// ---------------------------------------------------------------------------

describe('偷梁换柱', () => {
  it('is playable only when another player is within a 6-card hand difference', () => {
    const card = createCardInstance('toulianghuanzhu_wild');

    // 出牌后手牌数 -1：8 张出牌后剩 7，与 1 张相差 6（可发动）。
    const okHarness = createHarness({
      hands: { p1: makeHand('a', 8), p2: makeHand('b', 1), p3: makeHand('c', 9) },
    });
    expect(wild('toulianghuanzhu').canPlay?.(okHarness.state, 'p1', toView(card), okHarness.helpers)).toBe(true);

    // 1 张出牌后剩 0，与 7 张相差 7（超出 6，不可发动）。
    const blocked = createHarness({
      hands: { p1: makeHand('a', 1), p2: makeHand('b', 7) },
    });
    blocked.getPlayer('p3').hasLeftGame = true;
    expect(wild('toulianghuanzhu').canPlay?.(blocked.state, 'p1', toView(card), blocked.helpers)).toBe(false);

    const noOthers = createHarness({ hands: { p1: makeHand('a', 1) } });
    noOthers.getPlayer('p2').hasLeftGame = true;
    noOthers.getPlayer('p3').hasLeftGame = true;
    expect(wild('toulianghuanzhu').canPlay?.(noOthers.state, 'p1', toView(card), noOthers.helpers)).toBe(false);
  });

  it('offers only eligible targets and resolves a hand swap', () => {
    const card = createCardInstance('toulianghuanzhu_wild');
    const p1Hand = makeHand('a', 2);
    const p2Hand = makeHand('b', 8);
    const p3Hand = makeHand('c', 9);
    const harness = createHarness({ hands: { p1: p1Hand, p2: p2Hand, p3: p3Hand } });

    playCard(harness, wild('toulianghuanzhu'), { cards: [card], asSlug: 'toulianghuanzhu' });

    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:touliang:target');
    const prompt = lastPrompt(harness) as ChooseTargetPrompt;
    expect(prompt.kind).toBe('CHOOSE_TARGET');
    expect(prompt.eligiblePlayerIds).toEqual(['p2']);
    expect(prompt.minCount).toBe(1);
    expect(prompt.maxCount).toBe(1);

    respondTargets(harness, wild('toulianghuanzhu'), ['p2']);

    expect(harness.events).toHaveLength(1);
    expect((harness.events[0] as ResolveTrickEvent).targetId).toBe('p2');

    resolveTrick(harness, wild('toulianghuanzhu'), {
      trickSlug: 'toulianghuanzhu',
      trickCard: card,
      sourcePlayerId: 'p1',
      targetId: 'p2',
    });

    expect(harness.events.slice(1)).toEqual([
      {
        type: 'TRANSFER_CARDS',
        fromPlayerId: 'p1',
        toPlayerId: 'p2',
        cardUids: p1Hand.map((held) => held.uid),
        cause: 'swap',
        sourcePlayerId: 'p1',
      },
      {
        type: 'TRANSFER_CARDS',
        fromPlayerId: 'p2',
        toPlayerId: 'p1',
        cardUids: p2Hand.map((held) => held.uid),
        cause: 'swap',
        sourcePlayerId: 'p1',
      },
    ]);
  });

  it('ignores targets that are not eligible', () => {
    const card = createCardInstance('toulianghuanzhu_wild');
    const harness = createHarness({
      hands: { p1: makeHand('a', 2), p2: makeHand('b', 8), p3: makeHand('c', 9) },
    });

    playCard(harness, wild('toulianghuanzhu'), { cards: [card], asSlug: 'toulianghuanzhu' });
    respondTargets(harness, wild('toulianghuanzhu'), ['p3']);

    expect(harness.events).toEqual([]);
  });

  it('does not prompt when no target is eligible', () => {
    const card = createCardInstance('toulianghuanzhu_wild');
    const harness = createHarness({
      hands: { p1: [], p2: makeHand('b', 7), p3: makeHand('c', 8) },
    });

    playCard(harness, wild('toulianghuanzhu'), { cards: [card], asSlug: 'toulianghuanzhu' });

    expect(harness.prompts).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 南蛮入侵
// ---------------------------------------------------------------------------

describe('南蛮入侵', () => {
  it('asks for a colour, sets it as the base colour and queues every other player in reverse', () => {
    const card = createCardInstance('nanmanruqin_wild');
    const harness = createHarness();
    harness.getPlayer('p3').hasLeftGame = true;

    playCard(harness, wild('nanmanruqin'), { cards: [card], asSlug: 'nanmanruqin' });
    expect(harness.prompts[0]?.handlerKey).toBe('card:nanman:color');
    respondColor(harness, wild('nanmanruqin'), 'red');

    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'red', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.events).toEqual([
      {
        type: 'RESOLVE_TRICK',
        trickSlug: 'nanmanruqin',
        trickCard: card,
        effectiveTags: card.baseTags,
        baseTags: card.baseTags,
        sourcePlayerId: 'p1',
        targetId: 'p2',
        chosenColor: 'red',
      },
    ]);
  });

  it('pushes targets in reverse turn order so the next seat resolves first', () => {
    const card = createCardInstance('nanmanruqin_wild');
    const harness = createHarness();

    playCard(harness, wild('nanmanruqin'), {
      cards: [card],
      asSlug: 'nanmanruqin',
      chosenColor: 'blue',
    });

    expect(harness.events.map((event) => (event as ResolveTrickEvent).targetId)).toEqual([
      'p3',
      'p2',
    ]);
    expect(harness.baseCalls).toEqual([
      { card, effectiveColor: 'blue', matchContent: true, sourcePlayerId: 'p1' },
    ]);
  });

  it('offers only same-colour 杀 responses', () => {
    const redSha = createCardInstance('wind_sha_red');
    const blueSha = createCardInstance('wind_sha_blue');
    const redTao = createCardInstance('tao_red');
    const harness = createHarness({ hands: { p2: [redSha, blueSha, redTao] } });
    const card = createCardInstance('nanmanruqin_wild');

    resolveTrick(harness, wild('nanmanruqin'), {
      trickSlug: 'nanmanruqin',
      trickCard: card,
      sourcePlayerId: 'p1',
      targetId: 'p2',
      chosenColor: 'red',
    });

    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:nanman:respond');
    const prompt = lastPrompt(harness) as RespondNanmanPrompt;
    expect(prompt.kind).toBe('RESPOND_NANMAN');
    expect(prompt.requiredColor).toBe('red');
    expect(prompt.playableShaUids).toEqual([redSha.uid]);
    // 持有同色【杀】时响应是强制的，不能 PASS。
    expect(prompt.canPass).toBe(false);
  });

  it('discards a matching 杀 and otherwise draws 1 with cause nanman', () => {
    const redSha = createCardInstance('wind_sha_red');
    const blueSha = createCardInstance('wind_sha_blue');
    const card = createCardInstance('nanmanruqin_wild');

    const answered = createHarness({ hands: { p2: [redSha, blueSha] } });
    resolveTrick(answered, wild('nanmanruqin'), {
      trickSlug: 'nanmanruqin',
      trickCard: card,
      sourcePlayerId: 'p1',
      targetId: 'p2',
      chosenColor: 'red',
    });
    respondCards(answered, wild('nanmanruqin'), [redSha.uid], 'p2');
    expect(answered.discarded).toEqual([redSha]);
    expect(answered.events).toEqual([]);

    const wrongColor = createHarness({ hands: { p2: [blueSha] } });
    resolveTrick(wrongColor, wild('nanmanruqin'), {
      trickSlug: 'nanmanruqin',
      trickCard: card,
      sourcePlayerId: 'p1',
      targetId: 'p2',
      chosenColor: 'red',
    });
    respondCards(wrongColor, wild('nanmanruqin'), [blueSha.uid], 'p2');
    expect(wrongColor.discarded).toEqual([]);
    expect(wrongColor.events).toEqual([]);

    // 没有同色【杀】时才可 PASS，改为摸 1 张。
    const passed = createHarness({ hands: { p2: [blueSha] } });
    resolveTrick(passed, wild('nanmanruqin'), {
      trickSlug: 'nanmanruqin',
      trickCard: card,
      sourcePlayerId: 'p1',
      targetId: 'p2',
      chosenColor: 'red',
    });
    passPrompt(passed, wild('nanmanruqin'));
    expect(passed.events).toEqual([
      {
        type: 'DRAW_CARDS',
        playerId: 'p2',
        count: 1,
        cause: 'nanman',
        sourcePlayerId: 'p1',
        sourceCardSlug: 'nanmanruqin',
      },
    ]);
  });

  it('ignores left-game players when queueing targets', () => {
    const card = createCardInstance('nanmanruqin_wild');
    const harness = createHarness();
    harness.getPlayer('p3').hasLeftGame = true;

    playCard(harness, wild('nanmanruqin'), {
      cards: [card],
      asSlug: 'nanmanruqin',
      chosenColor: 'green',
    });

    expect(harness.events).toHaveLength(1);
    expect((harness.events[0] as ResolveTrickEvent).targetId).toBe('p2');
  });
});
