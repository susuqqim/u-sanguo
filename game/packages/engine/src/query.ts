import type {
  CardInstance,
  EffectiveCardView,
  MonoColor,
  PlayerId,
  SkillId,
} from '@u3k/protocol';

import type {
  CardPlugin,
  CardViewModifier,
  EffectMatcher,
  EngineHelpers,
  EngineRegistry,
  EngineState,
  InteractionRelation,
  InteractionRule,
  PlayMatchContext,
  PlayRuleModifier,
} from './types.js';

export interface PlayableCombo {
  comboId: string;
  label: string;
  cardUids: string[];
  asSlug: string;
}

/** Skill ids may be stored either fully-qualified (`general.skill`) or as the bare skill id. */
function lostSkillMatches(playerSkillIds: SkillId[], skillId: SkillId): boolean {
  const short = skillId.includes('.') ? skillId.slice(skillId.lastIndexOf('.') + 1) : skillId;
  return playerSkillIds.some((id) => id === skillId || id === short);
}

export function playerHasActiveSkill(state: EngineState, playerId: PlayerId, skillId: SkillId): boolean {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return false;
  if (lostSkillMatches(player.lostSkills, skillId)) return false;
  if (!player.general) return false;
  const short = skillId.includes('.') ? skillId.slice(skillId.lastIndexOf('.') + 1) : skillId;
  return player.general.skills.some((s) => s.id === skillId || s.id === short);
}

function dedupe<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

function sortedCardModifiers(registry: EngineRegistry, layer: CardViewModifier['layer']): CardViewModifier[] {
  return registry.cardModifiers
    .filter((m) => m.layer === layer)
    .sort((a, b) => a.priority - b.priority);
}

function applyCardModifierLayer(
  state: EngineState,
  registry: EngineRegistry,
  ownerId: PlayerId,
  view: EffectiveCardView,
  layer: CardViewModifier['layer'],
): EffectiveCardView {
  let current = view;
  for (const modifier of sortedCardModifiers(registry, layer)) {
    if (modifier.interactionRuleId && !isRuleEnabled(state, registry, modifier.interactionRuleId)) {
      continue;
    }
    if (!modifier.appliesTo(state, ownerId, current)) continue;
    const next = modifier.transform(state, ownerId, current);
    current = {
      ...next,
      appliedModifiers: [...next.appliedModifiers, modifier.id],
    };
  }
  return current;
}

/**
 * Build the effective card view for a card owned by `ownerId`.
 * L1 (color/tags) modifiers run first, then L2 (as-card) modifiers, each layer in
 * ascending priority order. Tags and as-slugs are de-duplicated in place.
 */
export function queryCardView(
  state: EngineState,
  registry: EngineRegistry,
  ownerId: PlayerId,
  card: CardInstance,
): EffectiveCardView {
  const initial: EffectiveCardView = {
    uid: card.uid,
    base: card,
    color: card.baseColor,
    slug: card.slug,
    asSlugs: [],
    kind: card.kind,
    element: card.element,
    tags: [...card.baseTags],
    appliedModifiers: [],
  };

  let view = applyCardModifierLayer(state, registry, ownerId, initial, 'L1_COLOR_AND_TAGS');
  view = applyCardModifierLayer(state, registry, ownerId, view, 'L2_AS_CARD');

  return {
    ...view,
    tags: dedupe(view.tags),
    asSlugs: dedupe(view.asSlugs),
  };
}

function viewHasSlug(view: EffectiveCardView, slug: string): boolean {
  return view.slug === slug || view.asSlugs.includes(slug);
}

/** Whether an effective view matches the current base card (color / content rules). */
export function queryMatchesBaseCard(state: EngineState, view: EffectiveCardView): boolean {
  const base = state.baseCard;
  if (base.card === null) return true;
  if (view.color === 'wild') return true;
  if (base.effectiveColor && view.color === base.effectiveColor) return true;
  if (base.matchContent) {
    if (view.slug === base.card.slug) return true;
    if (view.asSlugs.includes(base.card.slug)) return true;
    // 高顺【禁酒】把 酒/酒杀 视同普通【杀】：基准牌为通用【杀】时，任何普通【杀】均可响应。
    if (base.card.slug === 'sha' && !viewHasSlug(view, 'jiu_sha') && view.tags.includes('sha')) {
      return true;
    }
  }
  return false;
}

function createQueryHelpers(state: EngineState, registry: EngineRegistry): EngineHelpers {
  const getPlayer = (playerId: PlayerId) => {
    const player = state.players.find((p) => p.id === playerId);
    if (!player) throw new Error(`Player not found: ${playerId}`);
    return player;
  };

  const notAvailable = (name: string) => (): never => {
    throw new Error(`${name} is not available during rules queries`);
  };

  return {
    nextRandom: () => Math.random(),
    randomInt: (maxExclusive: number) => Math.floor(Math.random() * Math.max(1, maxExclusive)),
    shuffle: <T,>(items: T[]): T[] => [...items].sort(() => Math.random() - 0.5),
    getPlayer,
    getActivePlayers: () => state.players.filter((p) => !p.hasLeftGame),
    getNextPlayerId: (fromPlayerId: PlayerId, steps = 1) => {
      const active = state.players
        .filter((p) => !p.hasLeftGame)
        .sort((a, b) => a.seatIndex - b.seatIndex);
      if (active.length === 0) return fromPlayerId;
      const dir = state.direction === 'ccw' ? 1 : -1;
      const found = active.findIndex((p) => p.id === fromPlayerId);
      let pos = found < 0 ? 0 : found;
      for (let i = 0; i < steps; i += 1) {
        pos = ((pos + dir) % active.length + active.length) % active.length;
      }
      return active[pos]!.id;
    },
    queryCardView: (playerId, card) => queryCardView(state, registry, playerId, card),
    canPlayCard: (playerId, card) => queryCanPlayCard(state, registry, playerId, card),
    queryInteraction: (source, target, relation) =>
      queryInteraction(state, registry, source, target, relation),
    isRuleEnabled: (ruleId) => isRuleEnabled(state, registry, ruleId),
    getRulePriority: (ruleId, fallback) => getRulePriority(state, registry, ruleId, fallback),
    pushEvent: notAvailable('pushEvent'),
    suspendForPrompt: notAvailable('suspendForPrompt'),
    addLog: notAvailable('addLog'),
    drawRawCards: notAvailable('drawRawCards'),
    discardCard: notAvailable('discardCard'),
    setBaseCard: notAvailable('setBaseCard'),
    hasActiveSkill: (playerId, skillId) => playerHasActiveSkill(state, playerId, skillId),
    markLimitedSkillUsed: notAvailable('markLimitedSkillUsed'),
    getWushuangThreshold: (playerId) => queryWushuangThreshold(state, registry, playerId),
  };
}

function findCanPlayPlugin(
  registry: EngineRegistry,
  view: EffectiveCardView,
  card: CardInstance,
): { canPlay: NonNullable<CardPlugin['canPlay']> } | null {
  const candidates = dedupe([view.slug, ...view.asSlugs, card.slug]);
  for (const slug of candidates) {
    const plugin = registry.cards.get(slug);
    if (plugin?.canPlay) return { canPlay: plugin.canPlay };
  }
  return null;
}

/**
 * Determine whether `playerId` may play `card` in the current context.
 * Default authoring rules are applied first, then card-plugin legality, then all
 * L3 play-matching rule modifiers in ascending priority order.
 */
export function queryCanPlayCard(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  card: CardInstance,
  ctxOverrides?: Partial<PlayMatchContext>,
): boolean {
  const view = queryCardView(state, registry, playerId, card);
  const ctx: PlayMatchContext = {
    playerId,
    view,
    isChallenge: Boolean(state.challenge?.active),
    isNanman: false,
    ...ctxOverrides,
  };

  let allowed: boolean;

  if (viewHasSlug(view, 'wuxiekeji')) {
    // [无懈可击] may only be played on a normal turn if a modifier explicitly allows it.
    allowed = false;
  } else if (state.challenge?.active) {
    const challenge = state.challenge;
    if (challenge.onlyWeijisifuAllowed) {
      // 危机四伏之后只能出危机四伏
      allowed = viewHasSlug(view, 'weijisifu');
    } else if (
      challenge.kind === 'duel' &&
      state.policy.duelAllowedResponses === 'jiusha_only'
    ) {
      allowed = viewHasSlug(view, 'jiu_sha');
    } else {
      // 决斗与酒杀决战状态一致：只能出 酒杀 / 闪 / 危机四伏（含角色技能视同转化）
      allowed =
        viewHasSlug(view, 'jiu_sha') ||
        viewHasSlug(view, 'weijisifu') ||
        viewHasSlug(view, 'shan');
    }
  } else if (view.slug === 'shan') {
    // 闪 can only be actively played on a normal turn when the base card calls for 杀.
    allowed = Boolean(state.baseCard.card?.baseTags.includes('sha'));
  } else if (view.asSlugs.includes('shan')) {
    // 技能将其他牌视同【闪】（如甄姬【倾国】雷杀）：普通回合既可按【闪】出，也可按原牌同色/同内容出。
    allowed =
      Boolean(state.baseCard.card?.baseTags.includes('sha')) ||
      queryMatchesBaseCard(state, view);
  } else {
    allowed = queryMatchesBaseCard(state, view);
  }

  if (allowed) {
    const plugin = findCanPlayPlugin(registry, view, card);
    if (plugin) {
      const helpers = createQueryHelpers(state, registry);
      allowed = plugin.canPlay(state, playerId, view, helpers);
    }
  }

  const modifiers = registry.ruleModifiers
    .filter((m) => m.layer === 'L3_PLAY_MATCHING' && typeof m.canPlayCard === 'function')
    .filter((m) => !m.interactionRuleId || isRuleEnabled(state, registry, m.interactionRuleId))
    .sort((a, b) => a.priority - b.priority);

  for (const modifier of modifiers) {
    allowed = modifier.canPlayCard!(state, ctx, allowed);
  }

  return allowed;
}

function effectiveBaseColor(state: EngineState): MonoColor | null {
  if (state.baseCard.effectiveColor) return state.baseCard.effectiveColor;
  const card = state.baseCard.card;
  if (card && card.baseColor !== 'wild') return card.baseColor;
  return null;
}

/**
 * Enumerate virtual combos the player may play right now:
 * - [酒] + same-color [杀] as [酒杀]
 * - Gaoshun [Xianzhen]: two same-base-color [杀] as a response to an opponent's [酒杀]
 */
export function queryPlayableCombos(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
): PlayableCombo[] {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return [];

  const views = player.hand.map((card) => ({
    card,
    view: queryCardView(state, registry, playerId, card),
  }));

  const jiuCards = views.filter((entry) => viewHasSlug(entry.view, 'jiu'));
  const shaCards = views.filter(
    (entry) =>
      !viewHasSlug(entry.view, 'jiu_sha') &&
      (viewHasSlug(entry.view, 'sha') || entry.view.tags.includes('sha')),
  );

  const wushengAnyColor =
    Boolean(player.turnFlags['wushengAnyColor']) ||
    playerHasActiveSkill(state, playerId, 'guanyu.wusheng');

  let jiuShaAllowed: boolean;
  if (!state.challenge?.active) {
    jiuShaAllowed = jiuCards.some((entry) =>
      queryCanPlayCard(state, registry, playerId, entry.card),
    );
  } else if (state.challenge.onlyWeijisifuAllowed) {
    jiuShaAllowed = false;
  } else if (state.challenge.kind === 'duel') {
    jiuShaAllowed = state.policy.duelAllowedResponses !== 'jiusha_only';
  } else {
    jiuShaAllowed = true;
  }

  const combos: PlayableCombo[] = [];

  if (jiuShaAllowed) {
    for (const jiu of jiuCards) {
      for (const sha of shaCards) {
        if (jiu.card.uid === sha.card.uid) continue;
        const sameColor = jiu.view.color === sha.view.color;
        const wildMatch = jiu.view.color === 'wild' || sha.view.color === 'wild';
        if (!sameColor && !wildMatch && !wushengAnyColor) continue;
        combos.push({
          comboId: `jiu_sha:${jiu.card.uid}:${sha.card.uid}`,
          label: '酒杀（酒+同色杀）',
          cardUids: [jiu.card.uid, sha.card.uid],
          asSlug: 'jiu_sha',
        });
      }
    }
  }

  const baseColor = effectiveBaseColor(state);
  if (
    state.challenge?.active &&
    !state.challenge.onlyWeijisifuAllowed &&
    (state.challenge.kind === 'jiusha_chain' || state.challenge.lastCardSlug === 'jiu_sha') &&
    baseColor &&
    playerHasActiveSkill(state, playerId, 'gaoshun.xianzhen')
  ) {
    const sameColorSha = shaCards.filter((entry) => entry.view.color === baseColor);
    if (sameColorSha.length >= 2) {
      combos.push({
        comboId: `xianzhen:${sameColorSha[0]!.card.uid}:${sameColorSha[1]!.card.uid}`,
        label: '陷阵（两张同色杀响应酒杀）',
        cardUids: [sameColorSha[0]!.card.uid, sameColorSha[1]!.card.uid],
        asSlug: 'jiu_sha',
      });
    }
  }

  return combos;
}

function sortedLimitModifiers(registry: EngineRegistry): PlayRuleModifier[] {
  return registry.ruleModifiers
    .filter((m) => m.layer === 'L4_LIMITS')
    .sort((a, b) => a.priority - b.priority);
}

export function queryStartingHandSize(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  base = 7,
): number {
  let current = base;
  for (const modifier of sortedLimitModifiers(registry)) {
    if (modifier.getStartingHandSize) {
      current = modifier.getStartingHandSize(state, playerId, current);
    }
  }
  return current;
}

export function queryMaxHandSize(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  base: number | null = null,
): number | null {
  let current = base;
  for (const modifier of sortedLimitModifiers(registry)) {
    if (modifier.getMaxHandSize) {
      current = modifier.getMaxHandSize(state, playerId, current);
    }
  }
  return current;
}

export function queryCanPlayAfterDraw(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  base = false,
): boolean {
  let current = base;
  for (const modifier of sortedLimitModifiers(registry)) {
    if (modifier.canPlayAfterDraw) {
      current = modifier.canPlayAfterDraw(state, playerId, current);
    }
  }
  return current;
}

export function queryExtraPlayAllowance(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  base = 0,
): number {
  let current = base;
  for (const modifier of sortedLimitModifiers(registry)) {
    if (modifier.getExtraPlayAllowance) {
      current = modifier.getExtraPlayAllowance(state, playerId, current);
    }
  }
  return current;
}

export function queryWushuangThreshold(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  base = 1,
): number {
  let current = base;
  for (const modifier of sortedLimitModifiers(registry)) {
    if (modifier.getWushuangThreshold) {
      current = modifier.getWushuangThreshold(state, playerId, current);
    }
  }
  return current;
}

function matcherMatches(ruleMatcher: EffectMatcher, query: EffectMatcher): boolean {
  if (ruleMatcher.kind !== 'any' && query.kind !== 'any' && ruleMatcher.kind !== query.kind) {
    return false;
  }
  if (ruleMatcher.kind === 'any' || query.kind === 'any') return true;
  return ruleMatcher.value === query.value || ruleMatcher.value === '*' || query.value === '*';
}

/** Find the highest-priority enabled interaction rule matching source/target/relation. */
export function queryInteraction(
  state: EngineState,
  registry: EngineRegistry,
  source: EffectMatcher,
  target: EffectMatcher,
  relation?: InteractionRelation,
): InteractionRule | null {
  const matches = Array.from(registry.interactions.values())
    .filter((rule) => isRuleEnabled(state, registry, rule.id))
    .filter((rule) => matcherMatches(rule.source, source) && matcherMatches(rule.target, target))
    .filter((rule) => (relation ? rule.relation === relation : true))
    .sort((a, b) => b.priority - a.priority);

  return matches[0] ?? null;
}

export function isRuleEnabled(state: EngineState, registry: EngineRegistry, ruleId: string): boolean {
  const rule = registry.interactions.get(ruleId);
  if (!rule || !rule.enabled) return false;
  if (rule.enabledByPolicy) {
    return Boolean(state.policy[rule.enabledByPolicy]);
  }
  return true;
}

export function getRulePriority(
  state: EngineState,
  registry: EngineRegistry,
  ruleId: string,
  fallback: number,
): number {
  const rule = registry.interactions.get(ruleId);
  if (!rule) return fallback;
  return rule.priority;
}

export interface AsSlugMaterializationSpec {
  nameCn: string;
  kind: CardInstance['kind'];
  baseTags: CardInstance['baseTags'];
  element?: CardInstance['element'];
}

const AS_SLUG_MATERIALIZATIONS: Record<string, AsSlugMaterializationSpec> = {
  sha: { nameCn: '杀', kind: 'basic', baseTags: ['basic', 'sha'], element: undefined },
  wind_sha: { nameCn: '风杀', kind: 'basic', baseTags: ['basic', 'mono', 'sha'], element: 'wind' },
  earth_sha: { nameCn: '土杀', kind: 'basic', baseTags: ['basic', 'mono', 'sha'], element: 'earth' },
  fire_sha: { nameCn: '火杀', kind: 'basic', baseTags: ['basic', 'mono', 'sha'], element: 'fire' },
  water_sha: { nameCn: '水杀', kind: 'basic', baseTags: ['basic', 'mono', 'sha'], element: 'water' },
  ice_sha: { nameCn: '冰杀', kind: 'basic', baseTags: ['basic', 'mono', 'sha'], element: 'ice' },
  thunder_sha: { nameCn: '雷杀', kind: 'basic', baseTags: ['basic', 'mono', 'sha'], element: 'thunder' },
  jiu: { nameCn: '酒', kind: 'basic', baseTags: ['basic', 'mono', 'jiu'], element: undefined },
  jiu_sha: {
    nameCn: '酒杀',
    kind: 'basic',
    // 物料化的【酒杀】保留【杀】与同色标识，便于基准牌匹配（通用 sha 匹配处仍显式排除 jiu_sha）。
    baseTags: ['basic', 'mono', 'sha', 'jiu_sha', 'challenge'],
    element: undefined,
  },
  tao: { nameCn: '桃', kind: 'basic', baseTags: ['basic', 'mono', 'tao'], element: undefined },
  shan: { nameCn: '闪', kind: 'basic', baseTags: ['basic', 'wild', 'dodge'], element: undefined },
  jue_dou: {
    nameCn: '决斗',
    kind: 'trick',
    baseTags: ['trick', 'mono', 'mono_trick', 'duel', 'challenge'],
    element: undefined,
  },
  le_bu_si_shu: {
    nameCn: '乐不思蜀',
    kind: 'trick',
    baseTags: ['trick', 'mono', 'mono_trick'],
    element: undefined,
  },
  dou_zhuan_xing_yi: {
    nameCn: '斗转星移',
    kind: 'trick',
    baseTags: ['trick', 'mono', 'mono_trick'],
    element: undefined,
  },
  tie_suo_lian_huan: {
    nameCn: '铁索连环',
    kind: 'trick',
    baseTags: ['trick', 'mono', 'mono_trick'],
    element: undefined,
  },
  wuzhongshengyou: {
    nameCn: '无中生有',
    kind: 'trick',
    baseTags: ['trick', 'wild', 'wild_trick'],
    element: undefined,
  },
  weijisifu: {
    nameCn: '危机四伏',
    kind: 'trick',
    baseTags: ['trick', 'wild', 'wild_trick', 'challenge'],
    element: undefined,
  },
  shandian: {
    nameCn: '闪电',
    kind: 'trick',
    baseTags: ['trick', 'wild', 'wild_trick'],
    element: undefined,
  },
  wuxiekeji: {
    nameCn: '无懈可击',
    kind: 'trick',
    baseTags: ['trick', 'wild', 'wild_trick', 'wuxie'],
    element: undefined,
  },
  toulianghuanzhu: {
    nameCn: '偷梁换柱',
    kind: 'trick',
    baseTags: ['trick', 'wild', 'wild_trick', 'affects_hand'],
    element: undefined,
  },
  nanmanruqin: {
    nameCn: '南蛮入侵',
    kind: 'trick',
    baseTags: ['trick', 'wild', 'wild_trick'],
    element: undefined,
  },
};

/**
 * Build the base-card face for a converted play (e.g. 雷杀 → 酒杀) while keeping
 * the physical card identity (`uid`, `baseColor`, `assetPaths`). The effective
 * color of the play lives on `BaseCardState.effectiveColor`, not on the card.
 */
export function materializeAsSlugBaseCard(
  card: CardInstance,
  asSlug: string,
  effectiveColor?: MonoColor | null,
): CardInstance {
  void effectiveColor;
  if (!asSlug || asSlug === card.slug) return card;
  const spec = AS_SLUG_MATERIALIZATIONS[asSlug];
  if (!spec) return { ...card, slug: asSlug };
  return {
    ...card,
    slug: asSlug,
    nameCn: spec.nameCn,
    kind: spec.kind,
    baseTags: [...spec.baseTags],
    // 酒+元素杀保留原【杀】的元素（供 lastPlayedShaElement 使用）；
    // 印制的【酒杀】牌本身 element 为 undefined，因此仍保持 undefined。
    element: asSlug === 'jiu_sha' ? card.element : spec.element,
    baseColor: card.baseColor,
  };
}
