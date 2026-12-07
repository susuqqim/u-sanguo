import type { CardTag } from '@u3k/protocol';
import { playerHasActiveSkill } from '@u3k/engine';
import type {
  CardViewModifier,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const GAOSHUN_SLUG = 'gaoshun';
const JINJIU_SKILL_ID = 'gaoshun.jinjiu';
const XIANZHEN_SKILL_ID = 'gaoshun.xianzhen';
const JINJIU_HOOK_ID = 'hook:gaoshun.jinjiu:play_jiu_as_sha';
const JINJIU_RULE_ID = 'interact:gaoshun.jinjiu:jiu_as_sha';

const JIU_LIKE_SLUGS = new Set(['jiu', 'jiu_sha']);
const STRIMMED_TAGS = new Set<string>(['jiu', 'jiu_sha', 'starts_challenge']);

/**
 * Whether 【禁酒】 is currently converting this player's 酒/酒杀 into ordinary 杀.
 * In a running 决战/决斗 the conversion follows `policy.jinjiuAppliesInDuel`.
 */
function isJinjiuActive(state: EngineState, playerId: string): boolean {
  if (!playerHasActiveSkill(state, playerId, JINJIU_SKILL_ID)) return false;
  if (state.challenge?.active === true && state.policy.jinjiuAppliesInDuel !== true) return false;
  return true;
}

/**
 * L2 【禁酒】: 高顺's 【酒】 and 【酒杀】 are viewed as an ordinary 【杀】.
 *
 * The transform strips the 酒-specific tags (including `starts_challenge`, so
 * the card no longer opens a 决战) and exposes a plain `wind_sha` view with the
 * `sha`/`basic` tags. `jinjiuAppliesInDuel` turns the conversion off while a
 * 决战/决斗 is running, restoring the normal 酒杀 response.
 */
const JINJIU_MODIFIER: CardViewModifier = {
  id: 'gaoshun.jinjiu:jiu_as_sha',
  sourceId: JINJIU_SKILL_ID,
  layer: 'L2_AS_CARD',
  priority: 25,
  interactionRuleId: JINJIU_RULE_ID,
  appliesTo(state, ownerId, view) {
    if (!JIU_LIKE_SLUGS.has(view.slug)) return false;
    return isJinjiuActive(state, ownerId);
  },
  transform(_state, _ownerId, view) {
    const tags: CardTag[] = view.tags.filter((tag) => !STRIMMED_TAGS.has(tag));
    if (!tags.includes('basic')) tags.push('basic');
    if (!tags.includes('sha')) tags.push('sha');

    return {
      ...view,
      slug: 'wind_sha',
      asSlugs: view.asSlugs.filter((slug) => !JIU_LIKE_SLUGS.has(slug)),
      kind: 'basic',
      tags,
    };
  },
};

/**
 * BEFORE PLAY_CARD: a single 酒/酒杀 from 高顺 resolves as a normal 杀.
 *
 * Only single-card plays are rewritten; the 2-card 【陷阵】 combo (two same-colour
 * 杀 played as `jiu_sha`) must keep its 决战 +2 behaviour, so `cardUids.length`
 * must be exactly 1.
 */
const JINJIU_HOOK: EventHook = {
  id: JINJIU_HOOK_ID,
  sourceId: JINJIU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['PLAY_CARD'],
  priority: 5,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (!helpers.isRuleEnabled(JINJIU_RULE_ID)) return false;
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return false;
    if (event.cardUids.length !== 1) return false;

    const played = event.cards[event.cards.length - 1];
    if (!played || !JIU_LIKE_SLUGS.has(played.slug)) return false;
    if (event.asSlug === 'wind_sha') return false;

    return isJinjiuActive(state, event.playerId);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;

    event.asSlug = 'wind_sha';

    helpers.addLog({
      type: 'skill',
      actorId: event.playerId,
      targetIds: [event.playerId],
      text: '高顺【禁酒】将【酒】/【酒杀】视为普通【杀】。',
      effectSource: JINJIU_SKILL_ID,
    });
  },
};

const JINJIU_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[GAOSHUN_SLUG]!.skills.find((skill) => skill.id === JINJIU_SKILL_ID);
  if (!meta) throw new Error('[gaoshun] missing skill meta for "gaoshun.jinjiu"');
  return {
    id: JINJIU_SKILL_ID,
    generalSlug: GAOSHUN_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    cardModifiers: [JINJIU_MODIFIER],
    hooks: [JINJIU_HOOK],
  };
})();

/**
 * 【陷阵】:
 * "你可以使用与基准牌颜色相同的两张【杀】响应【酒杀】。"
 *
 * The combo itself is produced by `queryPlayableCombos` in the engine query
 * layer (`gaoshun.xianzhen` active skill + a running 酒杀 challenge); the card
 * resolution of the 2-card combo is handled by the 酒杀 card plugin. This
 * plugin therefore only needs the skill registered so the query layer enables
 * the combo, and the 禁酒 hook above must not rewrite it.
 *
 * `queryPlayableCombos` collects 【杀】 by `viewHasSlug(view, 'sha')`, which only
 * looks at `slug` / `asSlugs` — elemental faces are stored as `wind_sha` etc.
 * The alias below exposes the `sha` view slug for any 杀-tagged face owned by an
 * active 高顺 so 陷阵 can see them (and 禁酒-converted 酒杀 counts too).
 */
const XIANZHEN_SHA_ALIAS: CardViewModifier = {
  id: 'gaoshun.xianzhen:sha_alias',
  sourceId: XIANZHEN_SKILL_ID,
  layer: 'L2_AS_CARD',
  priority: 26,
  appliesTo(state, ownerId, view) {
    if (view.slug === 'sha' || view.asSlugs.includes('sha')) return false;
    if (!view.tags.includes('sha')) return false;
    return playerHasActiveSkill(state, ownerId, XIANZHEN_SKILL_ID);
  },
  transform(_state, _ownerId, view) {
    return { ...view, asSlugs: [...view.asSlugs, 'sha'] };
  },
};

const XIANZHEN_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[GAOSHUN_SLUG]!.skills.find((skill) => skill.id === XIANZHEN_SKILL_ID);
  if (!meta) throw new Error('[gaoshun] missing skill meta for "gaoshun.xianzhen"');
  return {
    id: XIANZHEN_SKILL_ID,
    generalSlug: GAOSHUN_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    cardModifiers: [XIANZHEN_SHA_ALIAS],
  };
})();

/** 高顺【禁酒】【陷阵】. */
export const GAOSHUN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[GAOSHUN_SLUG]!,
  skills: [JINJIU_SKILL, XIANZHEN_SKILL],
};
