import type { MonoColor, PlayerId } from '@u3k/protocol';
import type {
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '@u3k/engine';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const HUANGYUEYING_SLUG = 'huangyueying';
const JIZHI_SKILL_ID = 'huangyueying.jizhi';
const QICAI_SKILL_ID = 'huangyueying.qicai';

const JIZHI_COLOR_HANDLER_KEY = 'skill:huangyueying.jizhi:color';
const QICAI_TARGET_HANDLER_KEY = 'skill:huangyueying.qicai:target';

const MONO_TRICK_TAG = 'mono_trick';
const WILD_TRICK_TAG = 'wild_trick';

const ALL_COLORS: MonoColor[] = ['red', 'yellow', 'blue', 'green'];
const COLOR_CN: Record<MonoColor, string> = {
  red: '红',
  yellow: '黄',
  blue: '蓝',
  green: '绿',
};

type PlayCardEvent = Extract<ResolutionFrame['event'], { type: 'PLAY_CARD' }>;

/**
 * Does the played card carry `tag`? The effective view reflects conversions
 * (大乔【国色】 turning 乐不思蜀 multi-coloured), the printed face is the
 * fallback for events that carry no view.
 */
function playHasTag(event: PlayCardEvent, tag: string): boolean {
  if (event.effectiveView?.tags.includes(tag) === true) return true;
  return event.cards[0]?.baseTags.includes(tag) === true;
}

function playCardEvent(frame: ResolutionFrame): PlayCardEvent | null {
  return frame.event.type === 'PLAY_CARD' ? frame.event : null;
}

function logSkill(helpers: EngineHelpers, playerId: PlayerId, text: string, skillId: string): void {
  helpers.addLog({ type: 'skill', actorId: playerId, text, effectSource: skillId });
}

// ---------------------------------------------------------------------------
// 集智：使用单色锦囊后指定基准牌颜色
// ---------------------------------------------------------------------------

const JIZHI_COLOR_CONTINUATION: ContinuationHandler = {
  key: JIZHI_COLOR_HANDLER_KEY,
  handle(state, action, _continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_COLOR') return;
    if (!ALL_COLORS.includes(action.color)) return;

    state.baseCard.effectiveColor = action.color;
    const player = helpers.getPlayer(action.playerId);
    logSkill(
      helpers,
      action.playerId,
      `${player.name}【集智】将基准牌颜色改为${COLOR_CN[action.color]}色`,
      JIZHI_SKILL_ID,
    );
  },
};

/**
 * AFTER PLAY_CARD: the mono trick has already resolved (and became the base
 * card), so this prompt repaints the running base colour for the next play.
 */
const JIZHI_HOOK: EventHook = {
  id: 'skill:huangyueying.jizhi:choose_color',
  sourceId: JIZHI_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 55,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = playCardEvent(frame);
    if (event === null) return false;
    // 被【无懈可击】完全抵消的锦囊不触发集智。
    if (frame.canceled || frame.locals.lastTrickCanceled === true) return false;
    if (!helpers.hasActiveSkill(event.playerId, JIZHI_SKILL_ID)) return false;
    return playHasTag(event, MONO_TRICK_TAG);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = playCardEvent(frame);
    if (event === null) return;

    helpers.suspendForPrompt(
      {
        kind: 'CHOOSE_COLOR',
        playerId: event.playerId,
        title: '集智：指定基准牌颜色',
        description: '你可以指定一种颜色作为新的基准牌颜色。',
        canPass: true,
        sourceEventId: event.id,
        allowedColors: [...ALL_COLORS],
      },
      JIZHI_COLOR_HANDLER_KEY,
      { sourcePlayerId: event.playerId },
    );
  },
  // Note: `run` only raises the prompt; the continuation performs the change.
};

const JIZHI_SKILL: SkillPlugin = {
  id: JIZHI_SKILL_ID,
  generalSlug: HUANGYUEYING_SLUG,
  name: '集智',
  type: 'normal',
  desc: '当你使用单色锦囊牌后，你可以指定基准牌的颜色。',
  hooks: [JIZHI_HOOK],
  continuations: [JIZHI_COLOR_CONTINUATION],
};

// ---------------------------------------------------------------------------
// 奇才：使用多色锦囊后指定下一位出牌者
// ---------------------------------------------------------------------------

const QICAI_TARGET_CONTINUATION: ContinuationHandler = {
  key: QICAI_TARGET_HANDLER_KEY,
  handle(state, action, _continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;

    const targetId = action.targetIds[0];
    if (!targetId) return;
    const target = state.players.find((player) => player.id === targetId && !player.hasLeftGame);
    if (!target) return;

    state.turnState.forcedNextPlayerId = targetId;
    const player = helpers.getPlayer(action.playerId);
    logSkill(
      helpers,
      action.playerId,
      `${player.name}【奇才】指定下回合由${target.name}出牌`,
      QICAI_SKILL_ID,
    );
  },
};

/**
 * AFTER PLAY_CARD: a wild trick resolved. 奇才 rewrites who takes the next turn
 * through `turnState.forcedNextPlayerId`, which `computeNextTurnPlayerId`
 * consumes when this turn ends.
 */
const QICAI_HOOK: EventHook = {
  id: 'skill:huangyueying.qicai:choose_target',
  sourceId: QICAI_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 60,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = playCardEvent(frame);
    if (event === null) return false;
    // 被【无懈可击】完全抵消的锦囊不触发奇才的目标重定向。
    if (frame.canceled || frame.locals.lastTrickCanceled === true) return false;
    if (!helpers.hasActiveSkill(event.playerId, QICAI_SKILL_ID)) return false;
    return playHasTag(event, WILD_TRICK_TAG);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = playCardEvent(frame);
    if (event === null) return;

    const eligible = state.players
      .filter((player) => !player.hasLeftGame)
      .slice()
      .sort((a, b) => a.seatIndex - b.seatIndex)
      .map((player) => player.id);
    if (eligible.length === 0) return;

    helpers.suspendForPrompt(
      {
        kind: 'CHOOSE_TARGET',
        playerId: event.playerId,
        title: '奇才：指定下一位出牌者',
        description: '你可以指定一名角色成为下一位出牌者。',
        canPass: true,
        sourceEventId: event.id,
        eligiblePlayerIds: eligible,
        minCount: 0,
        maxCount: 1,
      },
      QICAI_TARGET_HANDLER_KEY,
      { sourcePlayerId: event.playerId },
    );
  },
};

const QICAI_SKILL: SkillPlugin = {
  id: QICAI_SKILL_ID,
  generalSlug: HUANGYUEYING_SLUG,
  name: '奇才',
  type: 'normal',
  desc: '当你使用多色锦囊牌后，你可以指定下一位出牌者。',
  hooks: [QICAI_HOOK],
  continuations: [QICAI_TARGET_CONTINUATION],
};

export const HUANGYUEYING_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[HUANGYUEYING_SLUG]!,
  skills: [JIZHI_SKILL, QICAI_SKILL],
};
