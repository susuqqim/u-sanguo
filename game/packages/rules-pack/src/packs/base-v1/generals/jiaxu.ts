import type { CardTag, PlayerId } from '@u3k/protocol';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const JIAXU_SLUG = 'jiaxu';
const WEIMU_SKILL_ID = 'jiaxu.weimu';
const WEIMU_RULE_ID = 'interact:jiaxu.weimu:immune_mono_trick';
const WEIMU_HOOK_ID = 'hook:jiaxu.weimu:immune_mono_trick';
const MONO_TRICK_TAG: CardTag = 'mono_trick';

/**
 * 【帷幕】: "单色锦囊牌对你无效。"
 *
 * The rule it implements lives in `BASE_INTERACTIONS` as
 * `interact:jiaxu.weimu:immune_mono_trick`, which also carries the
 * `matchMode` sandbox knob. The hook is only the execution site: it reads the
 * matcher from the interaction matrix first, then falls back to
 * `state.policy.weimuMatchMode` when the rule is absent or unset.
 *
 * `effective` mode judges the trick by its post-modifier tags (so 大乔【国色】
 * turning 乐不思蜀 multi-coloured makes it land), `base` mode judges the printed
 * face regardless of any conversion.
 */

const WEIMU_LOG_TEXT = '【帷幕】单色锦囊对贾诩无效。';

/** The seat currently playing 贾诩, if any. */
function findJiaxuId(state: EngineState): PlayerId | undefined {
  return state.players.find((player) => !player.hasLeftGame && player.general?.slug === JIAXU_SLUG)?.id;
}

/**
 * Resolve which tag set 帷幕 judges against: the interaction matrix wins over
 * the policy preset so `/sandbox` toggles take effect immediately.
 */
function resolveWeimuMatchMode(
  state: EngineState,
  helpers: EngineHelpers,
): 'effective' | 'base' {
  const rule = helpers.queryInteraction(
    { kind: 'skill', value: WEIMU_SKILL_ID },
    { kind: 'tag', value: MONO_TRICK_TAG },
    'immune',
  );
  return rule?.matchMode ?? state.policy.weimuMatchMode;
}

const WEIMU_HOOK: EventHook = {
  id: WEIMU_HOOK_ID,
  sourceId: WEIMU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['RESOLVE_TRICK'],
  priority: 5,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (!helpers.isRuleEnabled(WEIMU_RULE_ID)) return false;
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK') return false;

    const jiaxuId = findJiaxuId(state);
    if (jiaxuId === undefined || event.targetId !== jiaxuId) return false;
    if (!helpers.hasActiveSkill(jiaxuId, WEIMU_SKILL_ID)) return false;

    const tags = resolveWeimuMatchMode(state, helpers) === 'base' ? event.baseTags : event.effectiveTags;
    return tags.includes(MONO_TRICK_TAG);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'RESOLVE_TRICK') return;

    frame.canceled = true;
    frame.cancelReason = WEIMU_SKILL_ID;
    frame.locals.weimuCanceledTrickSlug = frame.event.trickSlug;
    frame.locals.weimuMatchMode = resolveWeimuMatchMode(state, helpers);

    const jiaxuId = findJiaxuId(state);
    helpers.addLog({
      type: 'skill',
      actorId: jiaxuId,
      targetIds: jiaxuId === undefined ? [] : [jiaxuId],
      text: WEIMU_LOG_TEXT,
      effectSource: WEIMU_SKILL_ID,
    });
  },
};

const WEIMU_SKILL: SkillPlugin = {
  id: WEIMU_SKILL_ID,
  generalSlug: JIAXU_SLUG,
  name: '帷幕',
  type: 'normal',
  desc: '单色锦囊牌对你无效。',
  hooks: [WEIMU_HOOK],
};

export const JIAXU_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[JIAXU_SLUG]!,
  skills: [WEIMU_SKILL],
};
