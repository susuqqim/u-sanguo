import type { PlayerId } from '@u3k/protocol';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const PANGDE_SLUG = 'pangde';
const MENGJIN_SKILL_ID = 'pangde.mengjin';
const MENGJIN_RULE_ID = 'interact:pangde.mengjin:extra_draw_on_jiusha';
const MENGJIN_HOOK_ID = 'hook:pangde.mengjin:extra_draw_on_jiusha';
const JIU_SHA_SLUG = 'jiu_sha';

const MENGJIN_LOG_TEXT = '庞德【猛进】触发，额外摸 1 张牌。';

/**
 * The pangde seat behind a given player id, if that player is 庞德 and still in
 * the match. 猛进 belongs to 庞德, so the draw must be caused by him.
 */
function findPangdeId(state: EngineState, sourcePlayerId: PlayerId | undefined): PlayerId | undefined {
  if (sourcePlayerId === undefined) return undefined;
  const source = state.players.find((player) => player.id === sourcePlayerId);
  if (!source || source.hasLeftGame) return undefined;
  return source.general?.slug === PANGDE_SLUG ? source.id : undefined;
}

/**
 * 【猛进】: "当其他角色因你的【酒杀】摸牌时，该角色额外摸 1 张牌。"
 *
 * `BEFORE(DRAW_CARDS)` so the extra card is part of the same draw: the APPLY
 * phase draws `event.count` and the `AFTER` 铁索连环 hook then sees the raised
 * count (2 -> 3 > 2 conducts to the other chained players).
 *
 * The sandbox matrix entry `interact:pangde.mengjin:extra_draw_on_jiusha` gates
 * the trigger, so toggling it off in `/sandbox` restores the plain 2-card draw.
 * `frame.locals.mengjinApplied` keeps a single frame from boosting twice if a
 * future re-entry path ever revisits the hook.
 */
const MENGJIN_HOOK: EventHook = {
  id: MENGJIN_HOOK_ID,
  sourceId: MENGJIN_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['DRAW_CARDS'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (!helpers.isRuleEnabled(MENGJIN_RULE_ID)) return false;

    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return false;
    if (event.replaced === true) return false;

    const pangdeId = findPangdeId(state, event.sourcePlayerId);
    if (pangdeId === undefined || event.sourcePlayerId !== pangdeId) return false;
    if (event.playerId === pangdeId) return false;
    if (event.sourceCardSlug !== JIU_SHA_SLUG) return false;

    return frame.locals.mengjinApplied !== true;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'DRAW_CARDS') return;

    frame.locals.mengjinApplied = true;
    frame.event.count += 1;

    helpers.addLog({
      type: 'skill',
      actorId: frame.event.sourcePlayerId,
      targetIds: [frame.event.playerId],
      text: MENGJIN_LOG_TEXT,
      effectSource: MENGJIN_SKILL_ID,
    });
  },
};

const MENGJIN_SKILL: SkillPlugin = {
  id: MENGJIN_SKILL_ID,
  generalSlug: PANGDE_SLUG,
  name: '猛进',
  type: 'normal',
  desc: '当角色因你的【酒杀】摸牌时，需要额外再摸一张牌。',
  hooks: [MENGJIN_HOOK],
};

export const PANGDE_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[PANGDE_SLUG]!,
  skills: [MENGJIN_SKILL],
};
