import type { PlayerId } from '@u3k/protocol';
import type { GeneralPlugin, EventHook, PlayRuleModifier, SkillPlugin } from '@u3k/engine';
import { playerHasActiveSkill } from '@u3k/engine';

import type { EngineHelpers, EngineState, ResolutionFrame } from '../../../types.js';
import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const LIANYING_SKILL_ID = 'luxun.lianying';
const QIANXUN_SKILL_ID = 'luxun.qianxun';

/** Interaction id authored in `interactions.ts`; toggling it in the sandbox disables the immunity. */
const QIANXUN_IMMUNE_RULE_ID = 'interact:luxun.qianxun:immune_lebusishu';
const LE_BU_SI_SHU_SLUG = 'le_bu_si_shu';

type ResolveTrickEvent = Extract<ResolutionFrame['event'], { type: 'RESOLVE_TRICK' }>;

// ---------------------------------------------------------------------------
// 连营：你可以在摸牌后出牌
// ---------------------------------------------------------------------------

/**
 * L4 limit override: after drawing during your own turn the engine normally
 * closes the action window (a draw that is not played simply ends the turn).
 * Luxun may keep acting once he has drawn, so the {@link queryCanPlayAfterDraw}
 * aggregate returns true for him.
 */
const LIANYING_AFTER_DRAW_MODIFIER: PlayRuleModifier = {
  id: 'skill:luxun.lianying:play_after_draw',
  sourceId: LIANYING_SKILL_ID,
  layer: 'L4_LIMITS',
  priority: 10,
  canPlayAfterDraw(state: EngineState, playerId: PlayerId, current: boolean): boolean {
    if (current) return true;
    return playerHasActiveSkill(state, playerId, LIANYING_SKILL_ID);
  },
};

const LIANYING_SKILL: SkillPlugin = {
  id: LIANYING_SKILL_ID,
  generalSlug: 'luxun',
  name: '连营',
  type: 'normal',
  desc: '你可以在摸牌后出牌。',
  ruleModifiers: [LIANYING_AFTER_DRAW_MODIFIER],
};

// ---------------------------------------------------------------------------
// 谦逊：你不受【乐不思蜀】影响
// ---------------------------------------------------------------------------

function resolveTrickEvent(frame: ResolutionFrame): ResolveTrickEvent | null {
  return frame.event.type === 'RESOLVE_TRICK' ? frame.event : null;
}

function qianxunApplies(
  state: EngineState,
  event: ResolveTrickEvent,
  helpers: EngineHelpers,
): boolean {
  if (event.trickSlug !== LE_BU_SI_SHU_SLUG) return false;
  const targetId = event.targetId;
  if (!targetId) return false;
  if (!helpers.isRuleEnabled(QIANXUN_IMMUNE_RULE_ID)) return false;
  return playerHasActiveSkill(state, targetId, QIANXUN_SKILL_ID);
}

/**
 * BEFORE hook: cancels the resolving 【乐不思蜀】 before its APPLY phase can
 * raise the turn-skip counter, so the target keeps a normal action window.
 */
const QIANXUN_CANCEL_HOOK: EventHook = {
  id: 'skill:luxun.qianxun:cancel_lebusishu',
  sourceId: QIANXUN_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['RESOLVE_TRICK'],
  priority: 5,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = resolveTrickEvent(frame);
    return event !== null && qianxunApplies(state, event, helpers);
  },
  run(_state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = resolveTrickEvent(frame);
    if (!event?.targetId) return;

    frame.canceled = true;
    frame.cancelReason = QIANXUN_SKILL_ID;

    const target = helpers.getPlayer(event.targetId);
    helpers.addLog({
      type: 'skill',
      actorId: event.targetId,
      targetIds: [event.targetId],
      text: `${target.name}【谦逊】不受【${event.trickCard.nameCn}】影响`,
      effectSource: QIANXUN_SKILL_ID,
    });
  },
};

const QIANXUN_SKILL: SkillPlugin = {
  id: QIANXUN_SKILL_ID,
  generalSlug: 'luxun',
  name: '谦逊',
  type: 'normal',
  desc: '你不受【乐不思蜀】影响。',
  hooks: [QIANXUN_CANCEL_HOOK],
};

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const LUXUN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['luxun']!,
  skills: [LIANYING_SKILL, QIANXUN_SKILL],
};
