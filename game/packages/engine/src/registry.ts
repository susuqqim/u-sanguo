import type { CardInstance, GameModeId, RulePolicy, SkillId } from '@u3k/protocol';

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
  ResolutionPhase,
  RulePack,
  RulePackOverlay,
  SkillPlugin,
} from './types.js';

export interface ComposeRulePacksOptions {
  policyOverrides?: Partial<RulePolicy>;
  overlay?: RulePackOverlay;
}

const CARD_MODIFIER_LAYER_RANK: Record<CardViewModifier['layer'], number> = {
  L1_COLOR_AND_TAGS: 0,
  L2_AS_CARD: 1,
};

const RULE_MODIFIER_LAYER_RANK: Record<PlayRuleModifier['layer'], number> = {
  L3_PLAY_MATCHING: 2,
  L4_LIMITS: 3,
};

const HOOK_PHASE_RANK: Record<ResolutionPhase, number> = {
  BEFORE: 0,
  RESPONSE: 1,
  APPLY: 2,
  AFTER: 3,
  CLEANUP: 4,
};

function mergePolicy(base: RulePolicy, overrides?: Partial<RulePolicy>): RulePolicy {
  if (!overrides) return { ...base };
  const merged: RulePolicy = { ...base, ...overrides };
  if (base.customFlags !== undefined || overrides.customFlags !== undefined) {
    merged.customFlags = { ...(base.customFlags ?? {}), ...(overrides.customFlags ?? {}) };
  }
  return merged;
}

/**
 * Merge rule packs into the single immutable registry the engine consumes.
 *
 * Packs are applied in order; a later pack overrides an earlier one for the same
 * card slug, general slug, skill id, mode id, interaction id, hook id,
 * continuation key or deck builder. Modifiers/hooks declared across cards,
 * generals, skills and modes are folded in after overlays are applied, then
 * stably sorted by layer and ascending priority.
 */
export function composeRulePacks(
  packs: RulePack[],
  options: ComposeRulePacksOptions = {},
): EngineRegistry {
  if (packs.length === 0) {
    throw new Error('composeRulePacks requires at least one rule pack');
  }

  const cards = new Map<string, CardPlugin>();
  const generals = new Map<string, GeneralPlugin>();
  const skills = new Map<SkillId, SkillPlugin>();
  const modes = new Map<GameModeId, ModePlugin>();
  const interactions = new Map<string, InteractionRule>();
  const hooks = new Map<string, EventHook>();
  const continuations = new Map<string, ContinuationHandler>();

  let buildDeck: (() => CardInstance[]) | undefined;
  let policy: RulePolicy = { ...packs[packs.length - 1]!.defaultPolicy };

  for (const pack of packs) {
    for (const card of pack.cards) cards.set(card.slug, card);

    for (const general of pack.generals) {
      generals.set(general.info.slug, general);
      for (const skill of general.skills) skills.set(skill.id, skill);
      for (const rule of general.interactions ?? []) interactions.set(rule.id, rule);
    }

    for (const mode of pack.modes) modes.set(mode.id, mode);
    for (const rule of pack.interactions) interactions.set(rule.id, rule);
    for (const hook of pack.globalHooks ?? []) hooks.set(hook.id, hook);
    for (const continuation of pack.globalContinuations ?? []) {
      continuations.set(continuation.key, continuation);
    }

    if (pack.buildDeck) buildDeck = pack.buildDeck;
  }

  if (options.policyOverrides) policy = mergePolicy(policy, options.policyOverrides);

  const overlay = options.overlay;
  const disabledSkillIds = new Set<SkillId>(overlay?.disabledSkillIds ?? []);

  if (overlay) {
    policy = mergePolicy(policy, overlay.policyOverrides);

    for (const patch of overlay.interactionOverrides ?? []) {
      const existing = interactions.get(patch.id);
      if (!existing) continue;
      const { id: _id, ...rest } = patch;
      interactions.set(patch.id, { ...existing, ...rest });
    }
    for (const rule of overlay.extraInteractions ?? []) interactions.set(rule.id, rule);

    for (const slug of overlay.disabledCardSlugs ?? []) cards.delete(slug);
  }

  for (const skillId of disabledSkillIds) skills.delete(skillId);

  const cardModifiers: CardViewModifier[] = [];
  const ruleModifiers: PlayRuleModifier[] = [];

  for (const card of cards.values()) {
    cardModifiers.push(...(card.modifiers ?? []));
    ruleModifiers.push(...(card.ruleModifiers ?? []));
    for (const hook of card.hooks ?? []) hooks.set(hook.id, hook);
    for (const continuation of card.continuations ?? []) {
      continuations.set(continuation.key, continuation);
    }
  }

  for (const skill of skills.values()) {
    cardModifiers.push(...(skill.cardModifiers ?? []));
    ruleModifiers.push(...(skill.ruleModifiers ?? []));
    for (const hook of skill.hooks ?? []) hooks.set(hook.id, hook);
    for (const continuation of skill.continuations ?? []) {
      continuations.set(continuation.key, continuation);
    }
  }

  for (const mode of modes.values()) {
    for (const hook of mode.hooks ?? []) hooks.set(hook.id, hook);
    for (const continuation of mode.continuations ?? []) {
      continuations.set(continuation.key, continuation);
    }
  }

  const keptCardModifiers = cardModifiers.filter((m) => !disabledSkillIds.has(m.sourceId));
  const keptRuleModifiers = ruleModifiers.filter((m) => !disabledSkillIds.has(m.sourceId));

  keptCardModifiers.sort(
    (a, b) => CARD_MODIFIER_LAYER_RANK[a.layer] - CARD_MODIFIER_LAYER_RANK[b.layer] || a.priority - b.priority,
  );
  keptRuleModifiers.sort(
    (a, b) => RULE_MODIFIER_LAYER_RANK[a.layer] - RULE_MODIFIER_LAYER_RANK[b.layer] || a.priority - b.priority,
  );

  const sortedHooks = Array.from(hooks.values())
    .filter((hook) => !disabledSkillIds.has(hook.sourceId))
    .sort((a, b) => HOOK_PHASE_RANK[a.phase] - HOOK_PHASE_RANK[b.phase] || a.priority - b.priority);

  return {
    packIds: packs.map((pack) => pack.id),
    policy,
    cards,
    generals,
    skills,
    modes,
    interactions,
    cardModifiers: keptCardModifiers,
    ruleModifiers: keptRuleModifiers,
    hooks: sortedHooks,
    continuations,
    buildDeck: buildDeck ?? (() => []),
  };
}

/**
 * Structural sanity checks for a composed registry. Returns human-readable
 * error strings; an empty array means the registry is healthy.
 */
export function validateRegistry(registry: EngineRegistry): string[] {
  const errors: string[] = [];

  if (registry.modes.size === 0) {
    errors.push('registry.modes is empty: at least one game mode is required');
  }

  if (typeof registry.buildDeck !== 'function') {
    errors.push('registry.buildDeck must be a function');
  }

  const presetNames = ['official_balanced', 'strict_raw', 'party_chaos', 'custom'];
  if (!presetNames.includes(registry.policy?.presetName)) {
    errors.push(`registry.policy.presetName is invalid: ${String(registry.policy?.presetName)}`);
  }

  for (const [slug, card] of registry.cards) {
    if (slug !== card.slug) {
      errors.push(`card map key "${slug}" does not match card slug "${card.slug}"`);
    }
  }

  for (const [slug, general] of registry.generals) {
    if (slug !== general.info.slug) {
      errors.push(`general map key "${slug}" does not match general slug "${general.info.slug}"`);
    }
  }

  for (const [id, skill] of registry.skills) {
    if (id !== skill.id) {
      errors.push(`skill map key "${id}" does not match skill id "${skill.id}"`);
    }
    if (!registry.generals.has(skill.generalSlug)) {
      errors.push(`skill "${skill.id}" references missing general "${skill.generalSlug}"`);
    }
  }

  for (const [id, mode] of registry.modes) {
    if (id !== mode.id) {
      errors.push(`mode map key "${id}" does not match mode id "${mode.id}"`);
    }
    if (!Number.isInteger(mode.minPlayers) || !Number.isInteger(mode.maxPlayers)) {
      errors.push(`mode "${mode.id}" has non-integer player bounds`);
    } else if (mode.minPlayers < 1 || mode.maxPlayers < mode.minPlayers) {
      errors.push(`mode "${mode.id}" has invalid player bounds ${mode.minPlayers}..${mode.maxPlayers}`);
    }
  }

  for (const [id, rule] of registry.interactions) {
    if (id !== rule.id) {
      errors.push(`interaction map key "${id}" does not match rule id "${rule.id}"`);
    }
    if (!Number.isFinite(rule.priority)) {
      errors.push(`interaction "${rule.id}" has a non-finite priority`);
    }
  }

  const duplicateErrors = (items: ReadonlyArray<{ id: string }>, label: string): void => {
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.id)) errors.push(`duplicate ${label} id "${item.id}"`);
      else seen.add(item.id);
    }
  };

  duplicateErrors(registry.cardModifiers, 'card modifier');
  duplicateErrors(registry.ruleModifiers, 'rule modifier');
  duplicateErrors(registry.hooks, 'hook');

  return errors;
}
