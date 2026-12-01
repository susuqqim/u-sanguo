import type { PlayerId } from '@u3k/protocol';
import type {
  CardViewModifier,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  PlayRuleModifier,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';
import { isShaView } from '../cards/basic-sha.js';

const WUSHENG_SKILL_ID = 'guanyu.wusheng';
const WUSHENG_SHORT_ID = 'wusheng';

/**
 * Turn-scoped latch read by `basic-jiu-tao.ts` (single 酒 follow-up) and
 * `queryPlayableCombos` (酒 + 杀 combo). 武圣 turns it on for the whole turn.
 */
const WUSHENG_FLAG = 'wushengAnyColor';

function playerHasWusheng(state: EngineState, playerId: PlayerId): boolean {
  const player = state.players.find((entry) => entry.id === playerId);
  if (!player || player.hasLeftGame) return false;
  if (player.lostSkills.includes(WUSHENG_SKILL_ID) || player.lostSkills.includes(WUSHENG_SHORT_ID)) {
    return false;
  }
  return (player.general?.skills ?? []).some(
    (skill) => skill.id === WUSHENG_SKILL_ID || skill.id === WUSHENG_SHORT_ID,
  );
}

/**
 * 【武圣】: the flag must be set *after* TURN_START's APPLY, because the engine
 * resets every `turnFlags` record while applying TURN_START.
 */
const WUSHENG_TURN_START_HOOK: EventHook = {
  id: 'guanyu.wusheng:flag_on_turn_start',
  sourceId: WUSHENG_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['TURN_START'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'TURN_START') return false;
    return helpers.hasActiveSkill(event.playerId, WUSHENG_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'TURN_START') return;
    helpers.getPlayer(event.playerId).turnFlags[WUSHENG_FLAG] = true;
  },
};

/** 【武圣】: playing a 酒 opens the “any-colour 杀” follow-up window immediately. */
const WUSHENG_JIU_HOOK: EventHook = {
  id: 'guanyu.wusheng:flag_after_jiu',
  sourceId: WUSHENG_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['PLAY_CARD'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return false;
    if (event.asSlug !== 'jiu') return false;
    return helpers.hasActiveSkill(event.playerId, WUSHENG_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    helpers.getPlayer(event.playerId).turnFlags[WUSHENG_FLAG] = true;
  },
};

/**
 * `queryPlayableCombos` recognises 【杀】 by the generic `sha` slug; real decks
 * use elemental slugs (`wind_sha`, `fire_sha`, …) that only carry the `sha`
 * *tag*. 武圣 registers the generic alias for its owner so the 酒+杀 combo
 * enumeration works with the real 108-card deck. It grants no new legality:
 * `L3` below still decides which colours may be played.
 */
const WUSHENG_SHA_ALIAS: CardViewModifier = {
  id: 'guanyu.wusheng:sha_alias',
  sourceId: WUSHENG_SKILL_ID,
  layer: 'L2_AS_CARD',
  priority: 30,
  appliesTo(state: EngineState, ownerId: PlayerId, view): boolean {
    if (view.asSlugs.includes('sha')) return false;
    if (!isShaView(view)) return false;
    return playerHasWusheng(state, ownerId);
  },
  transform(_state: EngineState, _ownerId: PlayerId, view) {
    return { ...view, asSlugs: [...view.asSlugs, 'sha'] };
  },
};

/**
 * L3 legality: while a 酒 is the active base card and the player just played it,
 * 武圣 lets a 【杀】 of any colour answer the follow-up window. Everyone else
 * still has to match the base colour.
 */
const WUSHENG_PLAY_MODIFIER: PlayRuleModifier = {
  id: 'guanyu.wusheng:any_color_sha_after_jiu',
  sourceId: WUSHENG_SKILL_ID,
  layer: 'L3_PLAY_MATCHING',
  priority: 45,
  canPlayCard(state: EngineState, ctx, allowed: boolean): boolean {
    if (allowed) return true;
    if (!isShaView(ctx.view)) return false;
    if (!playerHasWusheng(state, ctx.playerId)) return false;
    if (state.baseCard.card?.slug !== 'jiu') return false;
    if (state.turnState.lastPlayedCardSlug !== 'jiu') return false;
    return true;
  },
};

const WUSHENG_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP['guanyu']!.skills.find((skill) => skill.id === WUSHENG_SKILL_ID);
  if (!meta) throw new Error('[guanyu] missing skill meta for "guanyu.wusheng"');
  return {
    id: WUSHENG_SKILL_ID,
    generalSlug: 'guanyu',
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    hooks: [WUSHENG_TURN_START_HOOK, WUSHENG_JIU_HOOK],
    cardModifiers: [WUSHENG_SHA_ALIAS],
    ruleModifiers: [WUSHENG_PLAY_MODIFIER],
  };
})();

/** 关羽【武圣】: 打出【酒】后可追打任意颜色的【杀】。 */
export const GUANYU_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['guanyu']!,
  skills: [WUSHENG_SKILL],
};
