import type { CardTag, PlayerId } from '@u3k/protocol';
import type {
  CardViewModifier,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '@u3k/engine';
import { playerHasActiveSkill } from '@u3k/engine';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const ZHAOYUN_SLUG = 'zhaoyun';
const LONGDAN_SKILL_ID = 'zhaoyun.longdan';

const JIU_SHA_SLUG = 'jiu_sha';
const JUE_DOU_SLUG = 'jue_dou';

const LONGDAN_MODIFIER_ID = 'modifier:zhaoyun.longdan:jiusha_duel_swap';
const LONGDAN_RULE_ID = 'interact:zhaoyun.longdan:jiusha_duel_swap';
const LONGDAN_CONVERT_HOOK_ID = 'skill:zhaoyun.longdan:jue_dou_as_jiu_sha';

type PlayCardEvent = Extract<ResolutionFrame['event'], { type: 'PLAY_CARD' }>;

function playedCard(event: PlayCardEvent) {
  return event.cards[event.cards.length - 1];
}

function hasLongdan(state: EngineState, playerId: PlayerId): boolean {
  return playerHasActiveSkill(state, playerId, LONGDAN_SKILL_ID);
}

// ---------------------------------------------------------------------------
// 龙胆：视同转化（L2_AS_CARD）
// ---------------------------------------------------------------------------

/**
 * L2 view modifier: 赵云 sees his 【酒杀】 as also being a 【决斗】 and his
 * 【决斗】 as also being a 【酒杀】. The printed face is preserved (`slug`, base
 * tags), so the alias only widens what the card may be used as:
 *
 * - 酒杀 + `jue_dou`/`trick`/`mono_trick` → playable as a 决斗 (and it then
 *   resolves like one when `asSlug: 'jue_dou'` is passed).
 * - 决斗 + `jiu_sha`/`basic` → legal as a 酒杀 response inside 决战, which is
 *   what makes 龙胆's defensive half work (`queryCanPlayCard` matches on the
 *   view's slugs/tags while the challenge window is open).
 */
const LONGDAN_AS_CARD_MODIFIER: CardViewModifier = {
  id: LONGDAN_MODIFIER_ID,
  sourceId: LONGDAN_SKILL_ID,
  layer: 'L2_AS_CARD',
  priority: 20,
  interactionRuleId: LONGDAN_RULE_ID,
  appliesTo(state: EngineState, ownerId: PlayerId, view): boolean {
    if (view.slug !== JIU_SHA_SLUG && view.slug !== JUE_DOU_SLUG) return false;
    return hasLongdan(state, ownerId);
  },
  transform(state: EngineState, ownerId: PlayerId, view) {
    if (!hasLongdan(state, ownerId)) return view;

    if (view.slug === JIU_SHA_SLUG) {
      const tags: CardTag[] = [...view.tags, JUE_DOU_SLUG, 'trick', 'mono_trick'];
      return { ...view, asSlugs: [...view.asSlugs, JUE_DOU_SLUG], tags };
    }

    const tags: CardTag[] = [...view.tags, JIU_SHA_SLUG, 'basic'];
    return { ...view, asSlugs: [...view.asSlugs, JIU_SHA_SLUG], tags };
  },
};

// ---------------------------------------------------------------------------
// 龙胆：决斗状态的响应转化（BEFORE PLAY_CARD）
// ---------------------------------------------------------------------------

/**
 * Inside 决战/决斗 the only legal answers are 酒杀/闪, so a 决斗 played by 赵云
 * (whose L2 view already aliases it to `jiu_sha`) has to resolve as a 酒杀:
 * the engine picks the card plugin from `event.asSlug`, so the hook rewrites
 * `jue_dou` → `jiu_sha` before APPLY. An explicitly converted play in a normal
 * turn (`asSlug: 'jue_dou'` on a 酒杀) never reaches this branch because no
 * challenge is active.
 */
const LONGDAN_CONVERT_HOOK: EventHook = {
  id: LONGDAN_CONVERT_HOOK_ID,
  sourceId: LONGDAN_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['PLAY_CARD'],
  priority: 5,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (!helpers.isRuleEnabled(LONGDAN_RULE_ID)) return false;
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return false;
    const card = playedCard(event);
    if (!card) return false;
    if (card.slug !== JUE_DOU_SLUG && card.slug !== JIU_SHA_SLUG) return false;
    if (!hasLongdan(state, event.playerId)) return false;

    if (state.challenge?.active) {
      // Inside 决战/决斗, an unconverted 决斗 face is rewritten to 酒杀.
      return card.slug === JUE_DOU_SLUG && event.asSlug === JUE_DOU_SLUG;
    }

    // Normal turn, explicit conversion (e.g. from Longdan choice UI or API).
    if (
      (card.slug === JIU_SHA_SLUG && event.asSlug === JUE_DOU_SLUG) ||
      (card.slug === JUE_DOU_SLUG && event.asSlug === JIU_SHA_SLUG)
    ) {
      return true;
    }

    // Normal turn, unconverted play that only matches baseCard via its converted alias
    // (e.g. red 酒杀 played onto blue 决斗, or red 决斗 played onto blue 酒杀).
    const baseCard = state.baseCard.card;
    // Only ever auto-convert the untouched printed face: an explicit user/skill
    // choice (`asSlug: 'jue_dou'` / `'jiu_sha'`) is handled above and never clobbered.
    if (event.asSlug === card.slug && baseCard !== null) {
      const base = state.baseCard;
      const altSlug = card.slug === JIU_SHA_SLUG ? JUE_DOU_SLUG : JIU_SHA_SLUG;
      const baseHasColor = base.effectiveColor !== null;
      // Wild base card (effectiveColor === null) imposes no colour requirement, so
      // colour matching must not force a conversion there; content matching decides.
      const matchesPrinted =
        card.baseColor === 'wild' ||
        (baseHasColor && card.baseColor === base.effectiveColor) ||
        (base.matchContent && card.slug === baseCard.slug);
      const matchesAlias = base.matchContent && baseCard.slug === altSlug;
      return !matchesPrinted && matchesAlias;
    }

    return false;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = playedCard(event);
    if (!card) return;

    const altSlug = card.slug === JIU_SHA_SLUG ? JUE_DOU_SLUG : JIU_SHA_SLUG;
    if (state.challenge?.active && card.slug === JUE_DOU_SLUG) {
      event.asSlug = JIU_SHA_SLUG;
    } else if (event.asSlug === card.slug) {
      event.asSlug = altSlug;
    }

    const fromName = card.slug === JIU_SHA_SLUG ? '酒杀' : '决斗';
    const toName = event.asSlug === JIU_SHA_SLUG ? '酒杀' : '决斗';
    const player = helpers.getPlayer(event.playerId);
    helpers.addLog({
      type: 'skill',
      actorId: event.playerId,
      text: `${player.name}【龙胆】将【${fromName}】当【${toName}】打出`,
      effectSource: LONGDAN_SKILL_ID,
    });
  },
};

const LONGDAN_SKILL: SkillPlugin = {
  id: LONGDAN_SKILL_ID,
  generalSlug: ZHAOYUN_SLUG,
  name: '龙胆',
  type: 'normal',
  desc: '你可以将【酒杀】当【决斗】，【决斗】当【酒杀】。',
  cardModifiers: [LONGDAN_AS_CARD_MODIFIER],
  hooks: [LONGDAN_CONVERT_HOOK],
};

export const ZHAOYUN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[ZHAOYUN_SLUG]!,
  skills: [LONGDAN_SKILL],
};
