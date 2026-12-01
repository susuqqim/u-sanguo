import { describe, expect, it } from 'vitest';

import type {
  CardColor,
  CardInstance,
  CardTag,
  EffectiveCardView,
  GeneralInfo,
  PlayerId,
  RulePolicy,
  ShaElement,
} from '@u3k/protocol';

import type {
  CardPlugin,
  CardViewModifier,
  EngineRegistry,
  EngineState,
  InteractionRule,
  PlayRuleModifier,
  PlayerState,
} from '../types.js';
import {
  getRulePriority,
  isRuleEnabled,
  queryCanPlayAfterDraw,
  queryCanPlayCard,
  queryCardView,
  queryExtraPlayAllowance,
  queryInteraction,
  queryMatchesBaseCard,
  queryMaxHandSize,
  queryPlayableCombos,
  queryStartingHandSize,
  queryWushuangThreshold,
} from '../query.js';

const ASSETS = { webp1x: '', webp2x: '', png2x: '' };
const GENERAL_ASSETS = { ...ASSETS, portraitWebp: '', artWebp: '' };

let cardSeq = 0;

function makeCard(overrides: Partial<CardInstance> = {}): CardInstance {
  cardSeq += 1;
  const slug = overrides.slug ?? 'sha';
  return {
    uid: `c${cardSeq}`,
    defId: slug,
    slug,
    nameCn: slug,
    baseColor: 'red',
    kind: 'basic',
    baseTags: ['basic'],
    assetPaths: { ...ASSETS },
    ...overrides,
  };
}

function makePolicy(overrides: Partial<RulePolicy> = {}): RulePolicy {
  return {
    presetName: 'official_balanced',
    initialBaseCardPolicy: 'redraw_until_normal_mono',
    nonColorWildBasePolicy: 'keep_previous_base',
    wuxieCanCounterWuxie: true,
    wuxieScope: 'trick_affecting_self',
    duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
    xueyiOverflowPolicy: 'discard_to_cap_immediately',
    jijiuTiming: 'own_turn_action',
    yijiOddSplitPolicy: 'balanced_diff_at_most_1',
    jinjiuAppliesInDuel: false,
    unoPreventWinWindow: 'reactive_chain_only',
    wuxieBouncesLastTrick: false,
    weimuMatchMode: 'effective',
    ...overrides,
  };
}

function makeGeneral(skillIds: string[] = []): GeneralInfo {
  return {
    id: 'g1',
    slug: 'guanyu',
    serial: '001',
    nameCn: '关羽',
    titleCn: '',
    faction: 'shu',
    factionCn: '蜀',
    gender: 'M',
    isLord: false,
    skills: skillIds.map((id) => ({ id, name: id, type: 'normal', desc: '' })),
    assetPaths: { ...GENERAL_ASSETS },
  };
}

function makePlayer(id: PlayerId, seatIndex: number, overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: id,
    seatIndex,
    isBot: false,
    connected: true,
    general: null,
    hand: [],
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
    ...overrides,
  };
}

function makeState(overrides: Partial<EngineState> = {}): EngineState {
  return {
    matchId: 'm1',
    seed: 1,
    rngState: 1,
    mode: 'uno',
    policy: makePolicy(),
    phase: 'playing',
    turnNumber: 1,
    direction: 'cw',
    currentPlayerId: 'p1',
    turnPhase: 'ACTION',
    deck: [],
    discardPile: [],
    baseCard: { card: null, effectiveColor: null, matchContent: false },
    challenge: null,
    players: [makePlayer('p1', 0), makePlayer('p2', 1)],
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
    nextEventSeq: 0,
    nextPromptSeq: 0,
    nextLogSeq: 0,
    ...overrides,
  };
}

function makeRegistry(overrides: Partial<EngineRegistry> = {}): EngineRegistry {
  return {
    packIds: [],
    policy: makePolicy(),
    cards: new Map(),
    generals: new Map(),
    skills: new Map(),
    modes: new Map(),
    interactions: new Map(),
    cardModifiers: [],
    ruleModifiers: [],
    hooks: [],
    continuations: new Map(),
    buildDeck: () => [],
    ...overrides,
  };
}

function viewOf(overrides: Partial<EffectiveCardView> = {}): EffectiveCardView {
  const card = makeCard();
  return {
    uid: card.uid,
    base: card,
    color: 'red',
    slug: 'sha',
    asSlugs: [],
    kind: 'basic',
    tags: ['basic'],
    appliedModifiers: [],
    ...overrides,
  };
}

function cardModifier(overrides: Partial<CardViewModifier> & Pick<CardViewModifier, 'id' | 'layer'>): CardViewModifier {
  return {
    sourceId: 'test',
    priority: 0,
    appliesTo: () => true,
    transform: (_state, _ownerId, view) => view,
    ...overrides,
  };
}

function limitModifier(
  overrides: Partial<PlayRuleModifier> & Pick<PlayRuleModifier, 'id'>,
): PlayRuleModifier {
  return { sourceId: 'test', layer: 'L4_LIMITS', priority: 0, ...overrides };
}

function interaction(overrides: Partial<InteractionRule> & Pick<InteractionRule, 'id'>): InteractionRule {
  return {
    source: { kind: 'skill', value: 'a' },
    target: { kind: 'card', value: 'sha' },
    relation: 'cancel',
    priority: 0,
    enabled: true,
    note: '',
    ...overrides,
  };
}

function cardPlugin(overrides: Partial<CardPlugin> & Pick<CardPlugin, 'slug'>): CardPlugin {
  return {
    nameCn: overrides.slug,
    kind: 'basic',
    isWild: false,
    defaultTags: [],
    onPlay: () => {},
    ...overrides,
  };
}

describe('queryCardView', () => {
  it('builds the initial view from the card', () => {
    const card = makeCard({
      slug: 'sha',
      baseColor: 'blue',
      kind: 'basic',
      element: 'fire' as ShaElement,
      baseTags: ['basic', 'sha', 'element:fire'],
    });
    const state = makeState();
    const view = queryCardView(state, makeRegistry(), 'p1', card);

    expect(view.uid).toBe(card.uid);
    expect(view.base).toBe(card);
    expect(view.color).toBe('blue');
    expect(view.slug).toBe('sha');
    expect(view.kind).toBe('basic');
    expect(view.element).toBe('fire');
    expect(view.asSlugs).toEqual([]);
    expect(view.tags).toEqual(['basic', 'sha', 'element:fire']);
    expect(view.appliedModifiers).toEqual([]);
    // tags are a copy, not the card's array
    expect(view.tags).not.toBe(card.baseTags);
  });

  it('runs all L1 modifiers by ascending priority before any L2 modifier', () => {
    const card = makeCard();
    const order: string[] = [];
    const state = makeState();
    const registry = makeRegistry({
      cardModifiers: [
        cardModifier({
          id: 'l2-early',
          layer: 'L2_AS_CARD',
          priority: 0,
          transform: (_s, _o, view) => {
            order.push('l2');
            return { ...view, asSlugs: [...view.asSlugs, 'jiu_sha'] };
          },
        }),
        cardModifier({
          id: 'l1-late',
          layer: 'L1_COLOR_AND_TAGS',
          priority: 100,
          transform: (_s, _o, view) => {
            order.push('l1-late');
            return { ...view, color: 'green' };
          },
        }),
        cardModifier({
          id: 'l1-first',
          layer: 'L1_COLOR_AND_TAGS',
          priority: 1,
          transform: (_s, _o, view) => {
            order.push('l1-first');
            return { ...view, color: 'red' };
          },
        }),
      ],
    });

    const view = queryCardView(state, registry, 'p1', card);

    expect(order).toEqual(['l1-first', 'l1-late', 'l2']);
    expect(view.color).toBe('green');
    expect(view.asSlugs).toEqual(['jiu_sha']);
    expect(view.appliedModifiers).toEqual(['l1-first', 'l1-late', 'l2-early']);
  });

  it('skips modifiers whose appliesTo returns false and de-duplicates tags/asSlugs', () => {
    const card = makeCard({ baseTags: ['basic', 'sha'] });
    const state = makeState();
    const registry = makeRegistry({
      cardModifiers: [
        cardModifier({
          id: 'skip',
          layer: 'L1_COLOR_AND_TAGS',
          appliesTo: () => false,
          transform: (_s, _o, view) => ({ ...view, color: 'yellow' }),
        }),
        cardModifier({
          id: 'dupes',
          layer: 'L1_COLOR_AND_TAGS',
          transform: (_s, _o, view) => ({
            ...view,
            tags: [...view.tags, 'sha', 'custom', 'custom'],
            asSlugs: [...view.asSlugs, 'jiu_sha', 'jiu_sha'],
          }),
        }),
      ],
    });

    const view = queryCardView(state, registry, 'p1', card);

    expect(view.color).toBe('red');
    expect(view.tags).toEqual(['basic', 'sha', 'custom']);
    expect(view.asSlugs).toEqual(['jiu_sha']);
    expect(view.appliedModifiers).toEqual(['dupes']);
  });
});

describe('queryMatchesBaseCard', () => {
  it('matches everything when there is no base card', () => {
    const state = makeState({ baseCard: { card: null, effectiveColor: null, matchContent: false } });
    expect(queryMatchesBaseCard(state, viewOf({ color: 'blue' }))).toBe(true);
  });

  it('always matches wild cards', () => {
    const state = makeState({
      baseCard: { card: makeCard(), effectiveColor: 'red', matchContent: false },
    });
    expect(queryMatchesBaseCard(state, viewOf({ color: 'wild' }))).toBe(true);
  });

  it('matches by effective color', () => {
    const state = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'blue', matchContent: false },
    });
    expect(queryMatchesBaseCard(state, viewOf({ color: 'blue' }))).toBe(true);
    expect(queryMatchesBaseCard(state, viewOf({ color: 'red' }))).toBe(false);
  });

  it('matches content by slug or asSlug when matchContent is true', () => {
    const baseCard = makeCard({ slug: 'sha' });
    const state = makeState({
      baseCard: { card: baseCard, effectiveColor: 'red', matchContent: true },
    });
    expect(queryMatchesBaseCard(state, viewOf({ color: 'green', slug: 'sha' }))).toBe(true);
    expect(
      queryMatchesBaseCard(state, viewOf({ color: 'green', slug: 'other', asSlugs: ['sha'] })),
    ).toBe(true);
    expect(queryMatchesBaseCard(state, viewOf({ color: 'green', slug: 'other' }))).toBe(false);
  });

  it('does not match content when matchContent is false', () => {
    const baseCard = makeCard({ slug: 'sha' });
    const state = makeState({
      baseCard: { card: baseCard, effectiveColor: 'red', matchContent: false },
    });
    expect(queryMatchesBaseCard(state, viewOf({ color: 'green', slug: 'sha' }))).toBe(false);
  });
});

describe('queryCanPlayCard', () => {
  it('allows a matching card on a normal turn and rejects a non-matching one', () => {
    const state = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red', matchContent: false },
    });
    const registry = makeRegistry();

    expect(queryCanPlayCard(state, registry, 'p1', makeCard({ baseColor: 'red' }))).toBe(true);
    expect(queryCanPlayCard(state, registry, 'p1', makeCard({ baseColor: 'blue' }))).toBe(false);
  });

  it('only allows 闪 on a normal turn when the base card asks for 杀', () => {
    const shan = makeCard({ slug: 'shan', baseColor: 'red', baseTags: ['basic', 'shan'] });
    const registry = makeRegistry();

    const shaBase = makeState({
      baseCard: {
        card: makeCard({ slug: 'sha', baseTags: ['basic', 'sha'] as CardTag[] }),
        effectiveColor: null,
        matchContent: false,
      },
    });
    expect(queryCanPlayCard(shaBase, registry, 'p1', shan)).toBe(true);

    const taoBase = makeState({
      baseCard: {
        card: makeCard({ slug: 'tao', baseTags: ['basic', 'tao'] as CardTag[] }),
        effectiveColor: null,
        matchContent: false,
      },
    });
    expect(queryCanPlayCard(taoBase, registry, 'p1', shan)).toBe(false);

    const shanBase = makeState({
      baseCard: {
        card: makeCard({ slug: 'shan', baseTags: ['basic', 'shan'] as CardTag[] }),
        effectiveColor: null,
        matchContent: false,
      },
    });
    expect(queryCanPlayCard(shanBase, registry, 'p1', shan)).toBe(false);
  });

  it('blocks 无懈可击 on a normal turn unless a modifier allows it', () => {
    const wx = makeCard({ slug: 'wuxiekeji', baseTags: ['trick', 'wuxiekeji'] as CardTag[] });
    const state = makeState();
    expect(queryCanPlayCard(state, makeRegistry(), 'p1', wx)).toBe(false);

    const registry = makeRegistry({
      ruleModifiers: [
        {
          id: 'allow-wx',
          sourceId: 'test',
          layer: 'L3_PLAY_MATCHING',
          priority: 1,
          canPlayCard: (_state, ctx, current) => (ctx.view.slug === 'wuxiekeji' ? true : current),
        },
      ],
    });
    expect(queryCanPlayCard(state, registry, 'p1', wx)).toBe(true);
  });

  it('enforces duel response policy', () => {
    const jiuSha = makeCard({ slug: 'jiu_sha', baseColor: 'wild' });
    const shan = makeCard({ slug: 'shan', baseColor: 'red' });
    const duel = (policy: RulePolicy) =>
      makeState({
        policy,
        challenge: {
          active: true,
          kind: 'duel',
          penalty: 1,
          sourcePlayerId: 'p2',
          lastCardSlug: '',
          onlyWeijisifuAllowed: false,
        },
      });

    const onlyJiusha = duel(makePolicy({ duelAllowedResponses: 'jiusha_only' }));
    expect(queryCanPlayCard(onlyJiusha, makeRegistry(), 'p1', jiuSha)).toBe(true);
    expect(queryCanPlayCard(onlyJiusha, makeRegistry(), 'p1', shan)).toBe(false);

    const either = duel(makePolicy({ duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan' }));
    expect(queryCanPlayCard(either, makeRegistry(), 'p1', jiuSha)).toBe(true);
    expect(queryCanPlayCard(either, makeRegistry(), 'p1', shan)).toBe(true);
  });

  it('enforces jiusha_chain response policy', () => {
    const jiuSha = makeCard({ slug: 'jiu_sha', baseColor: 'wild' });
    const weijisifu = makeCard({ slug: 'weijisifu', baseColor: 'wild' });
    const shan = makeCard({ slug: 'shan', baseColor: 'red' });
    const chain = (onlyWeijisifu: boolean) =>
      makeState({
        challenge: {
          active: true,
          kind: 'jiusha_chain',
          penalty: 1,
          sourcePlayerId: 'p2',
          lastCardSlug: 'jiu_sha',
          onlyWeijisifuAllowed: onlyWeijisifu,
        },
      });

    const locked = chain(true);
    expect(queryCanPlayCard(locked, makeRegistry(), 'p1', jiuSha)).toBe(false);
    expect(queryCanPlayCard(locked, makeRegistry(), 'p1', weijisifu)).toBe(true);
    expect(queryCanPlayCard(locked, makeRegistry(), 'p1', shan)).toBe(false);

    const open = chain(false);
    expect(queryCanPlayCard(open, makeRegistry(), 'p1', jiuSha)).toBe(true);
    expect(queryCanPlayCard(open, makeRegistry(), 'p1', weijisifu)).toBe(true);
    expect(queryCanPlayCard(open, makeRegistry(), 'p1', shan)).toBe(true);
  });

  it('also honors a card plugin canPlay check', () => {
    const card = makeCard({ slug: 'sha' });
    const state = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red', matchContent: false },
    });

    const deny = makeRegistry({
      cards: new Map([['sha', cardPlugin({ slug: 'sha', canPlay: () => false })]]),
    });
    expect(queryCanPlayCard(state, deny, 'p1', card)).toBe(false);

    const allow = makeRegistry({
      cards: new Map([['sha', cardPlugin({ slug: 'sha', canPlay: () => true })]]),
    });
    expect(queryCanPlayCard(state, allow, 'p1', card)).toBe(true);
  });

  it('applies L3 modifiers in ascending priority order, threading the current result', () => {
    const state = makeState();
    const calls: string[] = [];
    const registry = makeRegistry({
      ruleModifiers: [
        {
          id: 'p2',
          sourceId: 'test',
          layer: 'L3_PLAY_MATCHING',
          priority: 2,
          canPlayCard: (_s, _c, current) => {
            calls.push('p2');
            return current;
          },
        },
        {
          id: 'p1',
          sourceId: 'test',
          layer: 'L3_PLAY_MATCHING',
          priority: 1,
          canPlayCard: (_s, _c, current) => {
            calls.push('p1');
            return !current;
          },
        },
      ],
    });

    // base is empty so the default answer is true; p1 flips to false, p2 keeps it
    expect(queryCanPlayCard(state, registry, 'p1', makeCard())).toBe(false);
    expect(calls).toEqual(['p1', 'p2']);
  });
});

describe('queryPlayableCombos', () => {
  it('produces 酒+同色杀 combos only when 酒 is playable', () => {
    const jiu = makeCard({ slug: 'jiu', baseColor: 'red', baseTags: ['basic', 'jiu'] });
    const redSha = makeCard({ slug: 'sha', baseColor: 'red', baseTags: ['basic', 'sha'] });
    const blueSha = makeCard({ slug: 'sha', baseColor: 'blue', baseTags: ['basic', 'sha'] });
    const wildSha = makeCard({ slug: 'sha', baseColor: 'wild', baseTags: ['basic', 'sha'] });

    const state = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red', matchContent: false },
      players: [makePlayer('p1', 0, { hand: [jiu, redSha, blueSha, wildSha] }), makePlayer('p2', 1)],
    });

    const combos = queryPlayableCombos(state, makeRegistry(), 'p1');
    const shaCombos = combos.filter((c) => c.asSlug === 'jiu_sha');

    expect(shaCombos).toHaveLength(2);
    expect(shaCombos.map((c) => c.cardUids)).toEqual(
      expect.arrayContaining([
        [jiu.uid, redSha.uid],
        [jiu.uid, wildSha.uid],
      ]),
    );
    expect(shaCombos.every((c) => c.comboId.startsWith('jiu_sha:'))).toBe(true);
  });

  it('produces no combo when 酒 itself is not playable and not in challenge', () => {
    const jiu = makeCard({ slug: 'jiu', baseColor: 'blue', baseTags: ['basic', 'jiu'] });
    const redSha = makeCard({ slug: 'sha', baseColor: 'red', baseTags: ['basic', 'sha'] });
    const state = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red', matchContent: false },
      players: [makePlayer('p1', 0, { hand: [jiu, redSha] }), makePlayer('p2', 1)],
    });

    expect(queryPlayableCombos(state, makeRegistry(), 'p1')).toEqual([]);
  });

  it('allows 酒+任意色杀 with the wusheng skill or turn flag', () => {
    const jiu = makeCard({ slug: 'jiu', baseColor: 'red', baseTags: ['basic', 'jiu'] });
    const blueSha = makeCard({ slug: 'sha', baseColor: 'blue', baseTags: ['basic', 'sha'] });
    const base = {
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red' as const, matchContent: false },
      players: [
        makePlayer('p1', 0, { hand: [jiu, blueSha], general: makeGeneral(['wusheng']) }),
        makePlayer('p2', 1),
      ],
    };

    const withSkill = queryPlayableCombos(makeState(base), makeRegistry(), 'p1');
    expect(withSkill.some((c) => c.cardUids.includes(blueSha.uid))).toBe(true);

    const noSkill = makeState({
      ...base,
      players: [makePlayer('p1', 0, { hand: [jiu, blueSha] }), makePlayer('p2', 1)],
    });
    expect(queryPlayableCombos(noSkill, makeRegistry(), 'p1')).toEqual([]);

    const withFlag = makeState({
      ...base,
      players: [
        makePlayer('p1', 0, { hand: [jiu, blueSha], turnFlags: { wushengAnyColor: true } }),
        makePlayer('p2', 1),
      ],
    });
    expect(queryPlayableCombos(withFlag, makeRegistry(), 'p1')).toHaveLength(1);
  });

  it('produces no 酒杀 combos in restricted challenge windows', () => {
    const jiu = makeCard({ slug: 'jiu', baseColor: 'red', baseTags: ['basic', 'jiu'] });
    const redSha = makeCard({ slug: 'sha', baseColor: 'red', baseTags: ['basic', 'sha'] });
    const players = [makePlayer('p1', 0, { hand: [jiu, redSha] }), makePlayer('p2', 1)];

    const duelOnly = makeState({
      policy: makePolicy({ duelAllowedResponses: 'jiusha_only' }),
      challenge: {
        active: true,
        kind: 'duel',
        penalty: 1,
        sourcePlayerId: 'p2',
        lastCardSlug: '',
        onlyWeijisifuAllowed: false,
      },
      players,
    });
    expect(queryPlayableCombos(duelOnly, makeRegistry(), 'p1')).toEqual([]);

    const chainOnly = makeState({
      challenge: {
        active: true,
        kind: 'jiusha_chain',
        penalty: 1,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jiu_sha',
        onlyWeijisifuAllowed: true,
      },
      players,
    });
    expect(queryPlayableCombos(chainOnly, makeRegistry(), 'p1')).toEqual([]);
  });

  it('produces the Gaoshun 陷阵 combo for two same-color 杀', () => {
    const sha1 = makeCard({ slug: 'sha', baseColor: 'red', baseTags: ['basic', 'sha'] });
    const sha2 = makeCard({ slug: 'sha', baseColor: 'red', baseTags: ['basic', 'sha'] });
    const sha3 = makeCard({ slug: 'sha', baseColor: 'blue', baseTags: ['basic', 'sha'] });

    const state = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red', matchContent: false },
      challenge: {
        active: true,
        kind: 'jiusha_chain',
        penalty: 1,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jiu_sha',
        onlyWeijisifuAllowed: false,
      },
      players: [
        makePlayer('p1', 0, { hand: [sha1, sha2, sha3], general: makeGeneral(['gaoshun.xianzhen']) }),
        makePlayer('p2', 1),
      ],
    });

    const combo = queryPlayableCombos(state, makeRegistry(), 'p1').find((c) =>
      c.comboId.startsWith('xianzhen:'),
    );
    expect(combo).toBeDefined();
    expect(combo?.asSlug).toBe('jiu_sha');
    expect(combo?.label).toContain('陷阵');
    expect(combo?.cardUids).toEqual([sha1.uid, sha2.uid]);
  });

  it('does not produce 陷阵 without the skill or with fewer than two matching 杀', () => {
    const sha1 = makeCard({ slug: 'sha', baseColor: 'red', baseTags: ['basic', 'sha'] });
    const sha2 = makeCard({ slug: 'sha', baseColor: 'red', baseTags: ['basic', 'sha'] });
    const challenge = {
      active: true,
      kind: 'jiusha_chain' as const,
      penalty: 1,
      sourcePlayerId: 'p2',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    };

    const noSkill = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red', matchContent: false },
      challenge,
      players: [makePlayer('p1', 0, { hand: [sha1, sha2] }), makePlayer('p2', 1)],
    });
    expect(
      queryPlayableCombos(noSkill, makeRegistry(), 'p1').some((c) =>
        c.comboId.startsWith('xianzhen:'),
      ),
    ).toBe(false);

    const oneSha = makeState({
      baseCard: { card: makeCard({ baseColor: 'red' }), effectiveColor: 'red', matchContent: false },
      challenge,
      players: [
        makePlayer('p1', 0, { hand: [sha1], general: makeGeneral(['gaoshun.xianzhen']) }),
        makePlayer('p2', 1),
      ],
    });
    expect(
      queryPlayableCombos(oneSha, makeRegistry(), 'p1').some((c) =>
        c.comboId.startsWith('xianzhen:'),
      ),
    ).toBe(false);
  });
});

describe('layer 4 queries', () => {
  it('uses documented defaults', () => {
    const state = makeState();
    const registry = makeRegistry();

    expect(queryStartingHandSize(state, registry, 'p1')).toBe(7);
    expect(queryMaxHandSize(state, registry, 'p1')).toBeNull();
    expect(queryCanPlayAfterDraw(state, registry, 'p1')).toBe(false);
    expect(queryExtraPlayAllowance(state, registry, 'p1')).toBe(0);
    expect(queryWushuangThreshold(state, registry, 'p1')).toBe(1);
  });

  it('chains L4 modifiers in ascending priority order', () => {
    const state = makeState();
    const registry = makeRegistry({
      ruleModifiers: [
        limitModifier({
          id: 'second',
          priority: 20,
          getStartingHandSize: (_s, _p, current) => current + 1,
        }),
        limitModifier({
          id: 'first',
          priority: 10,
          getStartingHandSize: (_s, _p, current) => current * 2,
        }),
        limitModifier({ id: 'max', getMaxHandSize: () => 5 }),
        limitModifier({ id: 'after-draw', canPlayAfterDraw: () => true }),
        limitModifier({ id: 'extra', getExtraPlayAllowance: (_s, _p, current) => current + 2 }),
        limitModifier({ id: 'wushuang', getWushuangThreshold: (_s, _p, current) => current + 1 }),
      ],
    });

    expect(queryStartingHandSize(state, registry, 'p1')).toBe(15);
    expect(queryMaxHandSize(state, registry, 'p1')).toBe(5);
    expect(queryCanPlayAfterDraw(state, registry, 'p1')).toBe(true);
    expect(queryExtraPlayAllowance(state, registry, 'p1')).toBe(2);
    expect(queryWushuangThreshold(state, registry, 'p1')).toBe(2);
  });

  it('allows per-player differences via callbacks', () => {
    const state = makeState();
    const registry = makeRegistry({
      ruleModifiers: [
        limitModifier({
          id: 'p2-only',
          getStartingHandSize: (_s, playerId, current) => (playerId === 'p2' ? current + 1 : current),
        }),
      ],
    });

    expect(queryStartingHandSize(state, registry, 'p1')).toBe(7);
    expect(queryStartingHandSize(state, registry, 'p2')).toBe(8);
  });
});

describe('interaction queries', () => {
  it('returns the highest priority enabled matching rule', () => {
    const state = makeState();
    const registry = makeRegistry({
      interactions: new Map([
        ['low', interaction({ id: 'low', priority: 1 })],
        ['high', interaction({ id: 'high', priority: 10 })],
        ['other-relation', interaction({ id: 'other-relation', priority: 100, relation: 'immune' })],
      ]),
    });

    const found = queryInteraction(
      state,
      registry,
      { kind: 'skill', value: 'a' },
      { kind: 'card', value: 'sha' },
      'cancel',
    );
    expect(found?.id).toBe('high');
  });

  it('matches wildcard matchers and ignores disabled rules', () => {
    const state = makeState();
    const registry = makeRegistry({
      interactions: new Map([
        ['disabled', interaction({ id: 'disabled', priority: 100, enabled: false })],
        ['wild', interaction({ id: 'wild', priority: 1, source: { kind: 'any', value: '' } })],
      ]),
    });

    const found = queryInteraction(
      state,
      registry,
      { kind: 'skill', value: 'whatever' },
      { kind: 'card', value: 'sha' },
    );
    expect(found?.id).toBe('wild');
  });

  it('gates rules on policy flags', () => {
    const enabledState = makeState({ policy: makePolicy({ jinjiuAppliesInDuel: true }) });
    const disabledState = makeState({ policy: makePolicy({ jinjiuAppliesInDuel: false }) });
    const registry = makeRegistry({
      interactions: new Map([
        [
          'gated',
          interaction({
            id: 'gated',
            enabledByPolicy: 'jinjiuAppliesInDuel',
          }),
        ],
      ]),
    });

    expect(isRuleEnabled(enabledState, registry, 'gated')).toBe(true);
    expect(isRuleEnabled(disabledState, registry, 'gated')).toBe(false);
    expect(isRuleEnabled(enabledState, registry, 'missing')).toBe(false);
    expect(queryInteraction(enabledState, registry, { kind: 'skill', value: 'a' }, { kind: 'card', value: 'sha' })?.id).toBe('gated');
    expect(queryInteraction(disabledState, registry, { kind: 'skill', value: 'a' }, { kind: 'card', value: 'sha' })).toBeNull();
  });

  it('falls back when a rule id is missing', () => {
    const state = makeState();
    const registry = makeRegistry({
      interactions: new Map([['known', interaction({ id: 'known', priority: 42 })]]),
    });

    expect(getRulePriority(state, registry, 'known', 0)).toBe(42);
    expect(getRulePriority(state, registry, 'missing', 9)).toBe(9);
  });
});
