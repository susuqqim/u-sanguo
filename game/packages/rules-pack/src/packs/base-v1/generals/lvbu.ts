import type { PlayerId, SkillId } from '@u3k/protocol';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

export const LVBU_SKILL_WUSHUANG: SkillId = 'lvbu.wushuang';

const WUSHUANG_SOURCE_ID = LVBU_SKILL_WUSHUANG;

/** 无双生效：基准牌只保留颜色（不再匹配牌面内容），并记录战报。 */
function suppressBaseContent(
  state: EngineState,
  helpers: EngineHelpers,
  playerId: PlayerId,
): void {
  const wasMatching = state.baseCard.matchContent;
  state.baseCard.matchContent = false;
  if (!wasMatching) return;
  helpers.addLog({
    type: 'skill',
    actorId: playerId,
    text: '吕布【无双】生效，基准牌仅保留颜色',
    effectSource: WUSHUANG_SOURCE_ID,
  });
}

/** 普通出牌结算后：吕布打出的牌成为基准牌时只保留颜色。 */
const wushuangPlayCardHook: EventHook = {
  id: 'lvbu.wushuang:after-play',
  sourceId: WUSHUANG_SOURCE_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'PLAY_CARD') return false;
    if (state.baseCard.card === null) return false;
    if (state.baseCard.sourcePlayerId !== frame.event.playerId) return false;
    return helpers.hasActiveSkill(frame.event.playerId, WUSHUANG_SOURCE_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'PLAY_CARD') return;
    suppressBaseContent(state, helpers, frame.event.playerId);
  },
};

/**
 * 选色多色锦囊（无中生有/危机四伏/南蛮入侵等）在 RESOLVE_TRICK APPLY 阶段会
 * 重新用 setBaseCard(..., true) 覆盖基准牌，因此在锦囊结算后再清一次内容匹配。
 */
const wushuangResolveTrickHook: EventHook = {
  id: 'lvbu.wushuang:after-resolve-trick',
  sourceId: WUSHUANG_SOURCE_ID,
  phase: 'AFTER',
  eventTypes: ['RESOLVE_TRICK'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'RESOLVE_TRICK') return false;
    if (state.baseCard.card === null) return false;
    if (state.baseCard.sourcePlayerId !== frame.event.sourcePlayerId) return false;
    return helpers.hasActiveSkill(frame.event.sourcePlayerId, WUSHUANG_SOURCE_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'RESOLVE_TRICK') return;
    suppressBaseContent(state, helpers, frame.event.sourcePlayerId);
  },
};

/** 无双：锁定技，你出牌后，基准牌只保留颜色。 */
const wushuangSkill: SkillPlugin = {
  id: LVBU_SKILL_WUSHUANG,
  generalSlug: 'lvbu',
  name: '无双',
  type: 'locked',
  desc: '锁定技，你出牌后，基准牌只保留颜色。',
  hooks: [wushuangPlayCardHook, wushuangResolveTrickHook],
};

export const LVBU_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['lvbu']!,
  skills: [wushuangSkill],
};
