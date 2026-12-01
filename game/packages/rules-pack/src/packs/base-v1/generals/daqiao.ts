import type { CardTag, PlayerId } from '@u3k/protocol';
import { playerHasActiveSkill } from '@u3k/engine';

import type {
  CardViewModifier,
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  GeneralPlugin,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const DAQIAO_SLUG = 'daqiao';
const GUOSE_SKILL_ID = 'daqiao.guose';
const LIULI_SKILL_ID = 'daqiao.liuli';
const LIULI_TARGET_HANDLER_KEY = 'skill:daqiao.liuli:target';

const LE_BU_SI_SHU_SLUG = 'le_bu_si_shu';
const MONO_TAGS: ReadonlySet<CardTag> = new Set<CardTag>(['mono', 'mono_trick']);
const WILD_TAGS: CardTag[] = ['wild', 'wild_trick'];

// ---------------------------------------------------------------------------
// 国色 (L1): 大乔的【乐不思蜀】视为多色
// ---------------------------------------------------------------------------

/**
 * 【国色】: "你的【乐不思蜀】为多色。"
 *
 * Only the effective view is rewritten — `view.base.baseTags` stays untouched.
 * That keeps 贾诩【帷幕】working: `weimuMatchMode='effective'` sees the wild tags
 * (the trick lands), while `'base'` still sees the printed `mono_trick` (immune).
 */
const GUOSE_MODIFIER: CardViewModifier = {
  id: 'skill:daqiao.guose:le_bu_si_shu_wild',
  sourceId: GUOSE_SKILL_ID,
  layer: 'L1_COLOR_AND_TAGS',
  priority: 10,
  appliesTo(state: EngineState, ownerId: PlayerId, view): boolean {
    if (view.slug !== LE_BU_SI_SHU_SLUG) return false;
    return playerHasActiveSkill(state, ownerId, GUOSE_SKILL_ID);
  },
  transform(_state: EngineState, _ownerId: PlayerId, view) {
    const tags = view.tags.filter((tag) => !MONO_TAGS.has(tag));
    return {
      ...view,
      color: 'wild',
      tags: [...tags, ...WILD_TAGS],
    };
  },
};

const GUOSE_SKILL: SkillPlugin = {
  id: GUOSE_SKILL_ID,
  generalSlug: DAQIAO_SLUG,
  name: '国色',
  type: 'normal',
  desc: '你的【乐不思蜀】为多色。',
  cardModifiers: [GUOSE_MODIFIER],
};

// ---------------------------------------------------------------------------
// 流离 (限定技): 出牌前摸两张，然后指定目标角色出牌
// ---------------------------------------------------------------------------

function otherActivePlayerIds(state: EngineState, playerId: PlayerId): PlayerId[] {
  return state.players
    .filter((player) => player.id !== playerId && !player.hasLeftGame)
    .map((player) => player.id);
}

const LIULI_TARGET_CONTINUATION: ContinuationHandler = {
  key: LIULI_TARGET_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const sourcePlayerId =
      typeof meta.sourcePlayerId === 'string' ? meta.sourcePlayerId : action.playerId;
    const eligibleIds = Array.isArray(meta.eligibleIds)
      ? meta.eligibleIds.filter((id): id is PlayerId => typeof id === 'string')
      : [];

    const targetId = action.targetIds[0];
    if (!targetId || !eligibleIds.includes(targetId)) return;

    const target = helpers.getPlayer(targetId);
    if (target.hasLeftGame) return;

    state.turnState.forcedNextPlayerId = targetId;

    // Push TURN_END first and DRAW_CARDS second: the stack is LIFO, so Daqiao
    // draws her two cards and then her turn ends into the chosen target's turn.
    helpers.pushEvent({ type: 'TURN_END', playerId: sourcePlayerId });
    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: sourcePlayerId,
      count: 2,
      cause: 'skill',
      sourceEffectId: LIULI_SKILL_ID,
    });
  },
};

const LIULI_SKILL: SkillPlugin = {
  id: LIULI_SKILL_ID,
  generalSlug: DAQIAO_SLUG,
  name: '流离',
  type: 'limited',
  desc: '限定技，在你出牌前你可以摸两张牌，然后选择目标角色出牌。',
  activeSkill: {
    skillId: LIULI_SKILL_ID,
    name: '流离',
    desc: '限定技。摸两张牌，然后指定一名其他角色开始出牌。',
    isLimited: true,
    canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active) return false;
      if (state.turnState.playedCardCount !== 0 || state.turnState.drewCardCount !== 0) return false;
      if (helpers.getPlayer(playerId).usedLimitedSkills.includes(LIULI_SKILL_ID)) return false;
      return otherActivePlayerIds(state, playerId).length > 0;
    },
    onActivate(state: EngineState, action, helpers: EngineHelpers): void {
      const playerId = action.playerId;
      helpers.markLimitedSkillUsed(playerId, LIULI_SKILL_ID);

      const eligibleIds = otherActivePlayerIds(state, playerId);
      if (eligibleIds.length === 0) return;

      helpers.suspendForPrompt(
        {
          kind: 'CHOOSE_TARGET',
          playerId,
          title: '流离',
          description: '选择一名其他角色，摸两张牌后由该角色开始出牌。',
          canPass: false,
          sourceEffectId: LIULI_SKILL_ID,
          eligiblePlayerIds: eligibleIds,
          minCount: 1,
          maxCount: 1,
        },
        LIULI_TARGET_HANDLER_KEY,
        { sourcePlayerId: playerId, eligibleIds },
      );
    },
  },
  continuations: [LIULI_TARGET_CONTINUATION],
};

export const DAQIAO_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[DAQIAO_SLUG]!,
  skills: [GUOSE_SKILL, LIULI_SKILL],
};
