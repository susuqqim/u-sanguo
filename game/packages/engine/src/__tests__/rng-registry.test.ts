import { describe, expect, it } from 'vitest';

import type { RulePolicy } from '@u3k/protocol';

import type {
  CardPlugin,
  CardViewModifier,
  ContinuationHandler,
  EngineRegistry,
  EventHook,
  GeneralPlugin,
  InteractionRule,
  ModePlugin,
  PlayRuleModifier,
  RulePack,
  SkillPlugin,
} from '../types.js';
import { initRngState, nextRandom, randomInt, shuffleInPlace } from '../rng.js';
import { composeRulePacks, validateRegistry } from '../registry.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TEST_POLICY: RulePolicy = {
  presetName: 'official_balanced',
  initialBaseCardPolicy: 'redraw_until_normal_mono',
  nonColorWildBasePolicy: 'keep_previous_base',
  wuxieCanCounterWuxie: true,
  wuxieScope: 'trick_affecting_self',
  duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
  xueyiOverflowPolicy: 'discard_to_cap_immediately',
  jijiuTiming: 'own_turn_action',
  yijiOddSplitPolicy: 'balanced_diff_at_most_1',
  jinjiuAppliesInDuel: true,
  unoPreventWinWindow: 'reactive_chain_only',
  wuxieBouncesLastTrick: false,
  weimuMatchMode: 'effective',
};

function makeCard(slug: string, overrides: Partial<CardPlugin> = {}): CardPlugin {
  return {
    slug,
    nameCn: slug,
    kind: 'basic',
    isWild: false,
    defaultTags: ['basic'],
    onPlay: () => undefined,
    ...overrides,
  };
}

function makeCardModifier(
  id: string,
  sourceId: string,
  layer: CardViewModifier['layer'],
  priority: number,
): CardViewModifier {
  return {
    id,
    sourceId,
    layer,
    priority,
    appliesTo: () => true,
    transform: (_state, _ownerId, view) => view,
  };
}

function makeRuleModifier(
  id: string,
  sourceId: string,
  layer: PlayRuleModifier['layer'],
  priority: number,
): PlayRuleModifier {
  return { id, sourceId, layer, priority };
}

function makeHook(
  id: string,
  sourceId: string,
  phase: EventHook['phase'],
  priority: number,
): EventHook {
  return {
    id,
    sourceId,
    phase,
    eventTypes: ['PLAY_CARD'],
    priority,
    when: () => true,
    run: () => undefined,
  };
}

function makeContinuation(key: string): ContinuationHandler {
  return { key, handle: () => undefined };
}

function makeSkill(id: string, generalSlug: string, overrides: Partial<SkillPlugin> = {}): SkillPlugin {
  return { id, generalSlug, name: id, type: 'normal', desc: id, ...overrides };
}

function makeGeneral(
  slug: string,
  skills: SkillPlugin[],
  interactions: InteractionRule[] = [],
): GeneralPlugin {
  return {
    info: {
      id: slug,
      slug,
      serial: '001',
      nameCn: slug,
      titleCn: slug,
      faction: 'shu',
      factionCn: '蜀',
      gender: 'M',
      isLord: false,
      skills: skills.map((s) => ({ id: s.id, name: s.name, type: s.type, desc: s.desc })),
      assetPaths: { webp1x: '', webp2x: '', png2x: '', portraitWebp: '', artWebp: '' },
    },
    skills,
    interactions,
  };
}

function makeMode(id: string, overrides: Partial<ModePlugin> = {}): ModePlugin {
  return {
    id,
    nameCn: id,
    description: id,
    minPlayers: 2,
    maxPlayers: 8,
    setupMatch: () => undefined,
    ...overrides,
  };
}

function makeInteraction(id: string, overrides: Partial<InteractionRule> = {}): InteractionRule {
  return {
    id,
    source: { kind: 'skill', value: 'test.source' },
    target: { kind: 'tag', value: 'trick' },
    relation: 'cancel',
    priority: 10,
    enabled: true,
    note: '',
    ...overrides,
  };
}

function makePack(overrides: Partial<RulePack> = {}): RulePack {
  return {
    id: 'test-pack',
    version: '1.0.0',
    nameCn: '测试包',
    defaultPolicy: TEST_POLICY,
    cards: [],
    generals: [],
    modes: [makeMode('uno')],
    interactions: [],
    ...overrides,
  };
}

function buildRichPack(): RulePack {
  const skillAlpha = makeSkill('hero.alpha', 'hero', {
    cardModifiers: [makeCardModifier('mod:skill:l1', 'hero.alpha', 'L1_COLOR_AND_TAGS', 1)],
    ruleModifiers: [makeRuleModifier('rule:skill:l3', 'hero.alpha', 'L3_PLAY_MATCHING', 5)],
    hooks: [makeHook('hook:skill', 'hero.alpha', 'APPLY', 3)],
    continuations: [makeContinuation('cont:skill')],
  });
  const skillBeta = makeSkill('hero.beta', 'hero');

  const cardAlpha = makeCard('alpha', {
    modifiers: [
      makeCardModifier('mod:card:l2', 'alpha', 'L2_AS_CARD', 5),
      makeCardModifier('mod:card:l1', 'alpha', 'L1_COLOR_AND_TAGS', 20),
    ],
    ruleModifiers: [
      makeRuleModifier('rule:card:l4', 'alpha', 'L4_LIMITS', 10),
      makeRuleModifier('rule:card:l3', 'alpha', 'L3_PLAY_MATCHING', 30),
    ],
    hooks: [
      makeHook('hook:card:after', 'alpha', 'AFTER', 100),
      makeHook('hook:card:before', 'alpha', 'BEFORE', 50),
    ],
    continuations: [makeContinuation('cont:card')],
  });

  return makePack({
    cards: [cardAlpha],
    generals: [
      makeGeneral('hero', [skillAlpha, skillBeta], [makeInteraction('interact:general', { priority: 20 })]),
    ],
    modes: [
      makeMode('uno', {
        hooks: [makeHook('hook:mode', 'uno', 'APPLY', 7)],
        continuations: [makeContinuation('cont:mode')],
      }),
    ],
    interactions: [
      makeInteraction('interact:matrix', { priority: 10 }),
      makeInteraction('interact:low', { priority: 5 }),
    ],
    globalHooks: [makeHook('hook:global', 'global', 'APPLY', 1)],
    globalContinuations: [makeContinuation('cont:global')],
    buildDeck: () => [],
  });
}

// ---------------------------------------------------------------------------
// rng.ts
// ---------------------------------------------------------------------------

describe('deterministic rng', () => {
  it('reproduces the exact same stream for the same seed', () => {
    const draw = (seed: number): number[] => {
      const state = { rngState: initRngState(seed) };
      return Array.from({ length: 64 }, () => nextRandom(state));
    };

    const first = draw(20261201);
    expect(draw(20261201)).toEqual(first);
    expect(draw(20261202)).not.toEqual(first);
    expect(draw(0)).not.toEqual(first);
  });

  it('emits values in [0, 1)', () => {
    const state = { rngState: initRngState(7) };
    for (let i = 0; i < 1000; i += 1) {
      const value = nextRandom(state);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('normalises the seed to an unsigned 32-bit state', () => {
    expect(initRngState(-1)).toBe(4294967295);
    expect(initRngState(42)).toBe(42);
    expect(initRngState(42.9)).toBe(42);
  });

  it('returns deterministic integers within the requested bound', () => {
    const first = { rngState: initRngState(99) };
    const second = { rngState: initRngState(99) };

    for (let i = 0; i < 500; i += 1) {
      const a = randomInt(first, 7);
      expect(Number.isInteger(a)).toBe(true);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThan(7);
      expect(randomInt(second, 7)).toBe(a);
    }
  });

  it('rejects invalid randomInt bounds', () => {
    const state = { rngState: initRngState(1) };
    expect(() => randomInt(state, 0)).toThrow(RangeError);
    expect(() => randomInt(state, -3)).toThrow(RangeError);
    expect(() => randomInt(state, 1.5)).toThrow(RangeError);
  });

  it('shuffles in place into a deterministic permutation', () => {
    const items = Array.from({ length: 20 }, (_, i) => i);

    const first = shuffleInPlace({ rngState: initRngState(5) }, [...items]);
    expect(first).not.toEqual(items);
    expect([...first].sort((a, b) => a - b)).toEqual(items);
    expect(shuffleInPlace({ rngState: initRngState(5) }, [...items])).toEqual(first);
    expect(shuffleInPlace({ rngState: initRngState(6) }, [...items])).not.toEqual(first);

    const original = [1, 2, 3];
    expect(shuffleInPlace({ rngState: initRngState(8) }, original)).toBe(original);
    expect([...original].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });
});

// ---------------------------------------------------------------------------
// registry.ts
// ---------------------------------------------------------------------------

describe('composeRulePacks', () => {
  it('collects maps, modifiers, hooks, continuations and the deck builder', () => {
    const pack = buildRichPack();
    const registry = composeRulePacks([pack]);

    expect(registry.packIds).toEqual(['test-pack']);
    expect(registry.policy).toEqual(TEST_POLICY);
    expect(registry.cards.get('alpha')).toBe(pack.cards[0]);
    expect(registry.generals.get('hero')).toBe(pack.generals[0]);
    expect([...registry.skills.keys()].sort()).toEqual(['hero.alpha', 'hero.beta']);
    expect(registry.modes.get('uno')).toBe(pack.modes[0]);
    expect([...registry.interactions.keys()].sort()).toEqual([
      'interact:general',
      'interact:low',
      'interact:matrix',
    ]);
    expect([...registry.continuations.keys()].sort()).toEqual([
      'cont:card',
      'cont:global',
      'cont:mode',
      'cont:skill',
    ]);
    expect(registry.buildDeck).toBe(pack.buildDeck);
    expect(registry.buildDeck()).toEqual([]);
  });

  it('stably sorts modifiers by layer then priority and hooks by phase then priority', () => {
    const registry = composeRulePacks([buildRichPack()]);

    expect(registry.cardModifiers.map((m) => m.id)).toEqual([
      'mod:skill:l1',
      'mod:card:l1',
      'mod:card:l2',
    ]);
    expect(registry.ruleModifiers.map((m) => m.id)).toEqual([
      'rule:skill:l3',
      'rule:card:l3',
      'rule:card:l4',
    ]);
    expect(registry.hooks.map((h) => h.id)).toEqual([
      'hook:card:before',
      'hook:global',
      'hook:skill',
      'hook:mode',
      'hook:card:after',
    ]);
  });

  it('lets later packs override cards, modes and deck builders', () => {
    const deckA = () => [];
    const deckB = () => [];
    const packA = makePack({
      id: 'pack-a',
      cards: [makeCard('alpha', { nameCn: 'A' })],
      modes: [makeMode('uno', { nameCn: 'A' })],
      buildDeck: deckA,
    });
    const packB = makePack({
      id: 'pack-b',
      cards: [makeCard('alpha', { nameCn: 'B' })],
      modes: [makeMode('uno', { nameCn: 'B' })],
      buildDeck: deckB,
    });

    const registry = composeRulePacks([packA, packB]);
    expect(registry.packIds).toEqual(['pack-a', 'pack-b']);
    expect(registry.cards.get('alpha')?.nameCn).toBe('B');
    expect(registry.modes.get('uno')?.nameCn).toBe('B');
    expect(registry.buildDeck).toBe(deckB);
  });

  it('applies policy/interaction overrides and disables skills and cards', () => {
    const pack = buildRichPack();
    const extra = makeInteraction('interact:extra', { priority: 99 });
    const registry = composeRulePacks([pack], {
      policyOverrides: { jinjiuAppliesInDuel: false },
      overlay: {
        overlayId: 'sandbox',
        nameCn: '沙盒',
        policyOverrides: { wuxieCanCounterWuxie: false, customFlags: { sandbox: true } },
        interactionOverrides: [
          { id: 'interact:matrix', enabled: false, priority: 1, matchMode: 'base' },
        ],
        extraInteractions: [extra],
        disabledSkillIds: ['hero.alpha'],
        disabledCardSlugs: ['alpha'],
      },
    });

    expect(registry.policy.jinjiuAppliesInDuel).toBe(false);
    expect(registry.policy.wuxieCanCounterWuxie).toBe(false);
    expect(registry.policy.customFlags).toEqual({ sandbox: true });
    expect(registry.policy.duelAllowedResponses).toBe(TEST_POLICY.duelAllowedResponses);

    const patched = registry.interactions.get('interact:matrix');
    expect(patched?.enabled).toBe(false);
    expect(patched?.priority).toBe(1);
    expect(patched?.matchMode).toBe('base');
    expect(patched?.relation).toBe('cancel');
    expect(patched?.note).toBe('');
    expect(registry.interactions.get('interact:extra')).toBe(extra);

    expect(registry.skills.has('hero.alpha')).toBe(false);
    expect(registry.skills.has('hero.beta')).toBe(true);
    expect(registry.cards.has('alpha')).toBe(false);
    expect(registry.cardModifiers.some((m) => m.sourceId === 'hero.alpha')).toBe(false);
    expect(registry.ruleModifiers.some((m) => m.sourceId === 'hero.alpha')).toBe(false);
    expect(registry.hooks.some((h) => h.sourceId === 'hero.alpha')).toBe(false);
    expect(registry.hooks.some((h) => h.id === 'hook:card:before')).toBe(false);
    expect(registry.hooks.some((h) => h.id === 'hook:global')).toBe(true);
  });
});

describe('validateRegistry', () => {
  it('returns no errors for a healthy composed registry', () => {
    expect(validateRegistry(composeRulePacks([buildRichPack()]))).toEqual([]);
  });

  it('reports an empty mode list', () => {
    const registry = composeRulePacks([makePack({ modes: [] })]);
    expect(validateRegistry(registry).some((e) => e.includes('modes'))).toBe(true);
  });

  it('reports duplicate modifier and hook ids', () => {
    const registry = composeRulePacks([buildRichPack()]);
    const broken: EngineRegistry = {
      ...registry,
      hooks: [...registry.hooks, registry.hooks[0]!],
      cardModifiers: [...registry.cardModifiers, registry.cardModifiers[0]!],
    };

    const errors = validateRegistry(broken);
    expect(errors.some((e) => e.includes('duplicate hook id'))).toBe(true);
    expect(errors.some((e) => e.includes('duplicate card modifier id'))).toBe(true);
  });

  it('reports a skill referencing a missing general', () => {
    const registry = composeRulePacks([buildRichPack()]);
    const skills = new Map(registry.skills);
    const skill = skills.get('hero.beta')!;
    skills.set(skill.id, { ...skill, generalSlug: 'ghost' });

    const errors = validateRegistry({ ...registry, skills });
    expect(errors.some((e) => e.includes('missing general "ghost"'))).toBe(true);
  });
});
