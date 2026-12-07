import { describe, expect, it } from 'vitest';

import type {
  CardInstance,
  ChallengeState,
  ChooseCardsPrompt,
  ClientAction,
  EffectiveCardView,
  PendingPrompt,
  PlayerId,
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
import { BASIC_SHA_CARDS, BASIC_SHA_SPECS } from '../basic-sha.js';
import { BASIC_JIU_TAO_CARDS } from '../basic-jiu-tao.js';

// ---------------------------------------------------------------------------
// Lightweight engine harness
// ---------------------------------------------------------------------------

interface HarnessOptions {
  hand?: CardInstance[];
  challenge?: ChallengeState | null;
  wushengSkill?: boolean;
  turnFlags?: Record<string, unknown>;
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

function makePlayer(id: PlayerId, hand: CardInstance[] = []): PlayerState {
  return {
    id,
    name: id,
    seatIndex: id === 'p1' ? 0 : 1,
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
  const player = makePlayer('p1', options.hand ?? []);
  if (options.turnFlags) Object.assign(player.turnFlags, options.turnFlags);
  const opponent = makePlayer('p2');

  const state: EngineState = {
    matchId: 'test-match',
    seed: 1,
    rngState: 1,
    mode: 'uno',
    policy: DEFAULT_RULE_POLICY,
    phase: 'playing',
    turnNumber: 1,
    direction: 'ccw',
    currentPlayerId: 'p1',
    turnPhase: 'ACTION',
    deck: [],
    discardPile: [],
    baseCard: { card: null, effectiveColor: null, matchContent: true },
    challenge: options.challenge ?? null,
    players: [player, opponent],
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
    shuffle: <T>(items: T[]) => [...items],
    getPlayer,
    getActivePlayers: () => state.players,
    getNextPlayerId: (from) => (from === 'p1' ? 'p2' : 'p1'),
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
    drawRawCards: () => [],
    discardCard: (card) => {
      discarded.push(card);
      state.discardPile.push(card);
      for (const candidate of state.players) {
        candidate.hand = candidate.hand.filter((held) => held.uid !== card.uid);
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
    hasActiveSkill: (_playerId, skillId) => options.wushengSkill === true && skillId === 'guanyu.wusheng',
    markLimitedSkillUsed: () => {},
  };

  return { state, helpers, baseCalls, prompts, events, discarded, getPlayer };
}

type Harness = ReturnType<typeof createHarness>;

function playCard(
  harness: Harness,
  plugin: CardPlugin,
  play: { cards: CardInstance[]; asSlug: string; cardUids?: string[]; playerId?: PlayerId },
): void {
  const playerId = play.playerId ?? 'p1';
  const event: Extract<GameEvent, { type: 'PLAY_CARD' }> = {
    id: 'event-1',
    type: 'PLAY_CARD',
    playerId,
    cardUids: play.cardUids ?? play.cards.map((card) => card.uid),
    cards: play.cards,
    asSlug: play.asSlug,
  };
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

function respond(harness: Harness, plugin: CardPlugin, action: ClientAction): void {
  const suspended = harness.prompts[harness.prompts.length - 1];
  if (!suspended) throw new Error('no suspended prompt to respond to');
  const handler = plugin.continuations?.find((candidate) => candidate.key === suspended.handlerKey);
  if (!handler) throw new Error(`no continuation for ${suspended.handlerKey}`);
  handler.handle(
    harness.state,
    action,
    { promptId: 'prompt-1', handlerKey: suspended.handlerKey, meta: suspended.meta },
    undefined,
    harness.helpers,
  );
}

function respondCards(harness: Harness, plugin: CardPlugin, cardUids: string[]): void {
  respond(harness, plugin, { type: 'RESPOND_CARDS', playerId: 'p1', promptId: 'prompt-1', cardUids });
}

function passPrompt(harness: Harness, plugin: CardPlugin): void {
  respond(harness, plugin, { type: 'PASS', playerId: 'p1', promptId: 'prompt-1' });
}

function jiuCard(): CardPlugin {
  const card = BASIC_JIU_TAO_CARDS.find((candidate) => candidate.slug === 'jiu');
  if (!card) throw new Error('jiu plugin missing');
  return card;
}

function jiuShaCard(): CardPlugin {
  const card = BASIC_JIU_TAO_CARDS.find((candidate) => candidate.slug === 'jiu_sha');
  if (!card) throw new Error('jiu_sha plugin missing');
  return card;
}

function taoCard(): CardPlugin {
  const card = BASIC_JIU_TAO_CARDS.find((candidate) => candidate.slug === 'tao');
  if (!card) throw new Error('tao plugin missing');
  return card;
}

function chosenPrompt(harness: Harness): ChooseCardsPrompt {
  const suspended = harness.prompts[0];
  if (!suspended) throw new Error('expected a suspended prompt');
  return suspended.prompt as ChooseCardsPrompt;
}

// ---------------------------------------------------------------------------
// 六属性杀
// ---------------------------------------------------------------------------

describe('BASIC_SHA_CARDS', () => {
  it('exports the six elemental sha in rules order', () => {
    expect(BASIC_SHA_CARDS.map((card) => card.slug)).toEqual([
      'wind_sha',
      'earth_sha',
      'fire_sha',
      'water_sha',
      'ice_sha',
      'thunder_sha',
    ]);
    expect(BASIC_SHA_CARDS.map((card) => card.kind)).toEqual(Array(6).fill('basic'));
    expect(BASIC_SHA_CARDS.map((card) => card.isWild)).toEqual(Array(6).fill(false));
  });

  it.each([
    ['wind', 'wind_sha', '风杀'],
    ['earth', 'earth_sha', '土杀'],
    ['fire', 'fire_sha', '火杀'],
    ['water', 'water_sha', '水杀'],
    ['ice', 'ice_sha', '冰杀'],
    ['thunder', 'thunder_sha', '雷杀'],
  ] as const)('%s sha carries element + slug tags', (element, slug, nameCn) => {
    const plugin = BASIC_SHA_CARDS.find((card) => card.slug === slug);
    expect(plugin).toBeDefined();
    expect(plugin?.nameCn).toBe(nameCn);
    expect(plugin?.defaultTags).toEqual(['basic', 'mono', 'sha', `element:${element}`, slug]);
  });

  it('sets the base card and records the played element/slug', () => {
    for (const spec of BASIC_SHA_SPECS) {
      const harness = createHarness();
      const card = createCardInstance(`${spec.element}_sha_red`);
      const plugin = BASIC_SHA_CARDS.find((candidate) => candidate.slug === spec.slug);
      playCard(harness, plugin as CardPlugin, { cards: [card], asSlug: spec.slug });

      expect(harness.baseCalls).toEqual([
        { card, effectiveColor: 'red', matchContent: true, sourcePlayerId: 'p1' },
      ]);
      expect(harness.state.baseCard.card).toBe(card);
      expect(harness.state.baseCard.effectiveColor).toBe('red');
      expect(harness.state.turnState.lastPlayedShaElement).toBe(spec.element);
      expect(harness.state.turnState.lastPlayedCardSlug).toBe(spec.slug);
    }
  });

  it('uses the chosen colour of a converted card as the effective base colour', () => {
    const harness = createHarness({ hand: [] });
    const card = createCardInstance('wind_sha_green');
    const plugin = BASIC_SHA_CARDS[0] as CardPlugin;
    const frame: ResolutionFrame = {
      frameId: 'frame-1',
      event: {
        id: 'event-1',
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUids: [card.uid],
        cards: [card],
        asSlug: 'wind_sha',
        chosenColor: 'blue',
        effectiveView: { ...toView(card), color: 'blue' },
      },
      phase: 'APPLY',
      canceled: false,
      cursor: 0,
      locals: {},
      resolvedTriggerIds: [],
    };
    plugin.onPlay(harness.state, frame, harness.helpers);
    expect(harness.state.baseCard.effectiveColor).toBe('blue');
  });
});

// ---------------------------------------------------------------------------
// 酒 / 酒杀 / 桃
// ---------------------------------------------------------------------------

describe('BASIC_JIU_TAO_CARDS', () => {
  it('exports 酒, 酒杀 and 桃', () => {
    expect(BASIC_JIU_TAO_CARDS.map((card) => card.slug)).toEqual(['jiu', 'jiu_sha', 'tao']);
  });
});

describe('酒 (single)', () => {
  it('sets the jiu as base card and offers a same-colour sha follow-up', () => {
    const jiu = createCardInstance('jiu_red');
    const redSha = createCardInstance('wind_sha_red');
    const blueSha = createCardInstance('wind_sha_blue');
    const redTao = createCardInstance('tao_red');
    const harness = createHarness({ hand: [redSha, blueSha, redTao] });

    playCard(harness, jiuCard(), { cards: [jiu], asSlug: 'jiu' });

    expect(harness.baseCalls).toEqual([
      { card: jiu, effectiveColor: 'red', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.state.turnState.lastPlayedCardSlug).toBe('jiu');
    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:jiu:followup');

    const prompt = chosenPrompt(harness);
    expect(prompt.kind).toBe('CHOOSE_CARDS');
    expect(prompt.purpose).toBe('jiu_followup_sha');
    expect(prompt.minCount).toBe(0);
    expect(prompt.maxCount).toBe(1);
    expect(prompt.eligibleCardUids).toEqual([redSha.uid]);
    expect(prompt.canPass).toBe(true);
  });

  it('turns the chosen follow-up sha into a 酒杀 resolution', () => {
    const jiu = createCardInstance('jiu_red');
    const redSha = createCardInstance('wind_sha_red');
    const harness = createHarness({ hand: [redSha] });

    playCard(harness, jiuCard(), { cards: [jiu], asSlug: 'jiu' });
    respondCards(harness, jiuCard(), [redSha.uid]);

    expect(harness.discarded).toEqual([redSha]);
    // 基准牌物料化为【酒杀】牌面，物理牌 uid 保持不变。
    expect(harness.state.baseCard.card).toMatchObject({ uid: redSha.uid, slug: 'jiu_sha' });
    expect(harness.state.baseCard.effectiveColor).toBe('red');
    // 【酒杀】基准牌是物料化牌面，不再携带元素（元素只属于原始【杀】）。
    expect(harness.state.turnState.lastPlayedShaElement).toBeUndefined();
    expect(harness.state.turnState.lastPlayedCardSlug).toBe('jiu_sha');
    expect(harness.state.challenge).toEqual({
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'p1',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    });
  });

  it('ends normally when the player passes or picks nothing', () => {
    const jiu = createCardInstance('jiu_red');
    const redSha = createCardInstance('wind_sha_red');

    for (const answer of ['PASS', 'EMPTY'] as const) {
      const harness = createHarness({ hand: [redSha] });
      playCard(harness, jiuCard(), { cards: [jiu], asSlug: 'jiu' });
      if (answer === 'PASS') passPrompt(harness, jiuCard());
      else respondCards(harness, jiuCard(), []);

      expect(harness.discarded).toEqual([]);
      expect(harness.state.challenge).toBeNull();
      expect(harness.state.baseCard.card).toBe(jiu);
    }
  });

  it('does not prompt when no sha can follow up', () => {
    const jiu = createCardInstance('jiu_red');
    const harness = createHarness({ hand: [createCardInstance('tao_red'), createCardInstance('wind_sha_blue')] });

    playCard(harness, jiuCard(), { cards: [jiu], asSlug: 'jiu' });

    expect(harness.prompts).toEqual([]);
    expect(harness.state.challenge).toBeNull();
    expect(harness.state.baseCard.effectiveColor).toBe('red');
  });

  it('allows any-colour sha with 武圣 or its turn flag', () => {
    const blueSha = createCardInstance('wind_sha_blue');

    const viaSkill = createHarness({ hand: [blueSha], wushengSkill: true });
    playCard(viaSkill, jiuCard(), { cards: [createCardInstance('jiu_red')], asSlug: 'jiu' });
    expect(chosenPrompt(viaSkill).eligibleCardUids).toEqual([blueSha.uid]);

    const viaFlag = createHarness({ hand: [blueSha], turnFlags: { wushengAnyColor: true } });
    playCard(viaFlag, jiuCard(), { cards: [createCardInstance('jiu_red')], asSlug: 'jiu' });
    expect(chosenPrompt(viaFlag).eligibleCardUids).toEqual([blueSha.uid]);
  });
});

describe('酒 + 杀 combo', () => {
  it('resolves as 酒杀 using the last card colour and never prompts', () => {
    const jiu = createCardInstance('jiu_red');
    const blueSha = createCardInstance('fire_sha_blue');
    const harness = createHarness({ hand: [createCardInstance('wind_sha_red')] });

    playCard(harness, jiuCard(), {
      cards: [jiu, blueSha],
      asSlug: 'jiu_sha',
      cardUids: [jiu.uid, blueSha.uid],
    });

    expect(harness.prompts).toEqual([]);
    expect(harness.baseCalls).toHaveLength(1);
    expect(harness.baseCalls[0]).toMatchObject({
      card: { uid: blueSha.uid, slug: 'jiu_sha' },
      effectiveColor: 'blue',
      matchContent: true,
      sourcePlayerId: 'p1',
    });
    expect(harness.state.turnState.lastPlayedShaElement).toBeUndefined();
    expect(harness.state.challenge?.kind).toBe('jiusha_chain');
    expect(harness.state.challenge?.penalty).toBe(2);
    expect(harness.state.challenge?.onlyWeijisifuAllowed).toBe(false);
    expect(harness.state.challenge?.lastCardSlug).toBe('jiu_sha');
  });

  it('extends an existing chain penalty by 2', () => {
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
    const jiu = createCardInstance('jiu_red');
    const sha = createCardInstance('earth_sha_red');

    playCard(harness, jiuCard(), { cards: [jiu, sha], asSlug: 'jiu_sha', cardUids: [jiu.uid, sha.uid] });

    expect(harness.state.challenge?.penalty).toBe(4);
    expect(harness.state.challenge?.sourcePlayerId).toBe('p1');
  });
});

describe('酒杀', () => {
  it('starts a 决战 chain with +2 penalty', () => {
    const card = createCardInstance('ice_sha_green');
    const harness = createHarness();

    playCard(harness, jiuShaCard(), { cards: [card], asSlug: 'jiu_sha' });

    expect(harness.baseCalls).toHaveLength(1);
    expect(harness.baseCalls[0]).toMatchObject({
      card: { uid: card.uid, slug: 'jiu_sha' },
      effectiveColor: 'green',
      matchContent: true,
      sourcePlayerId: 'p1',
    });
    expect(harness.state.turnState.lastPlayedShaElement).toBeUndefined();
    expect(harness.state.challenge).toEqual({
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'p1',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    });
  });

  it('raises a duel penalty by 2 and hands the response to the other participant', () => {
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
    const card = createCardInstance('thunder_sha_red');

    playCard(harness, jiuShaCard(), { cards: [card], asSlug: 'jiu_sha' });

    expect(harness.baseCalls).toHaveLength(1);
    expect(harness.baseCalls[0]).toMatchObject({
      card: { uid: card.uid, slug: 'jiu_sha' },
      effectiveColor: 'red',
      matchContent: true,
      sourcePlayerId: 'p1',
    });
    expect(harness.state.challenge?.kind).toBe('duel');
    expect(harness.state.challenge?.penalty).toBe(4);
    expect(harness.state.challenge?.duelResponderId).toBe('p2');
  });
});

describe('桃', () => {
  it('offers every same-colour hand card for an optional discard', () => {
    const tao = createCardInstance('tao_red');
    const redSha = createCardInstance('wind_sha_red');
    const redJiu = createCardInstance('jiu_red');
    const blueSha = createCardInstance('wind_sha_blue');
    const wildShan = createCardInstance('shan_wild');
    const harness = createHarness({ hand: [redSha, redJiu, blueSha, wildShan] });

    playCard(harness, taoCard(), { cards: [tao], asSlug: 'tao' });

    expect(harness.baseCalls).toEqual([
      { card: tao, effectiveColor: 'red', matchContent: true, sourcePlayerId: 'p1' },
    ]);
    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('card:tao:discard');

    const prompt = chosenPrompt(harness);
    expect(prompt.purpose).toBe('tao_discard');
    expect(prompt.minCount).toBe(0);
    expect(prompt.maxCount).toBe(2);
    expect(prompt.eligibleCardUids).toEqual([redSha.uid, redJiu.uid]);
  });

  it('pushes a DISCARD_CARDS event for the selected cards', () => {
    const tao = createCardInstance('tao_red');
    const redSha = createCardInstance('wind_sha_red');
    const redJiu = createCardInstance('jiu_red');
    const harness = createHarness({ hand: [redSha, redJiu] });

    playCard(harness, taoCard(), { cards: [tao], asSlug: 'tao' });
    respondCards(harness, taoCard(), [redSha.uid, redJiu.uid]);

    expect(harness.events).toEqual([
      {
        type: 'DISCARD_CARDS',
        playerId: 'p1',
        cardUids: [redSha.uid, redJiu.uid],
        cause: 'tao',
        sourcePlayerId: 'p1',
      },
    ]);
  });

  it('ignores cards outside the offered set and empty responses', () => {
    const tao = createCardInstance('tao_red');
    const redSha = createCardInstance('wind_sha_red');
    const blueSha = createCardInstance('wind_sha_blue');

    const ignoreOutside = createHarness({ hand: [redSha, blueSha] });
    playCard(ignoreOutside, taoCard(), { cards: [tao], asSlug: 'tao' });
    respondCards(ignoreOutside, taoCard(), [blueSha.uid]);
    expect(ignoreOutside.events).toEqual([]);

    const passEmpty = createHarness({ hand: [redSha] });
    playCard(passEmpty, taoCard(), { cards: [tao], asSlug: 'tao' });
    passPrompt(passEmpty, taoCard());
    expect(passEmpty.events).toEqual([]);
  });

  it('does not prompt when nothing shares the tao colour', () => {
    const harness = createHarness({ hand: [createCardInstance('wind_sha_blue')] });
    playCard(harness, taoCard(), { cards: [createCardInstance('tao_red')], asSlug: 'tao' });
    expect(harness.prompts).toEqual([]);
  });
});
