import type { ChooseCardsPrompt, ClientAction, PlayerId, SkillId } from '@u3k/protocol';
import type {
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

export const HUANGGAI_SKILL_KUROU: SkillId = 'huanggai.kurou';

const KUROU_SOURCE_ID = HUANGGAI_SKILL_KUROU;
const KUROU_DRAW_COUNT = 5;
const KUROU_DISCARD_COUNT = 3;
const KUROU_DISCARD_HANDLER_KEY = 'skill:huanggai.kurou:discard';
const KUROU_DISCARD_PURPOSE = 'kurou_discard';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

/** Suspends the forced "discard N cards" prompt for 苦肉. */
function suspendKurouDiscard(
  helpers: EngineHelpers,
  playerId: PlayerId,
  eligibleUids: string[],
  count: number,
): void {
  const prompt: Omit<ChooseCardsPrompt, 'id'> = {
    kind: 'CHOOSE_CARDS',
    playerId,
    title: '苦肉：选择弃置的牌',
    description: `【苦肉】摸牌后必须弃置 ${count} 张手牌。`,
    canPass: false,
    eligibleCardUids: [...eligibleUids],
    minCount: count,
    maxCount: count,
    purpose: KUROU_DISCARD_PURPOSE,
    sourceEffectId: KUROU_SOURCE_ID,
  };
  helpers.suspendForPrompt(prompt, KUROU_DISCARD_HANDLER_KEY, {
    playerId,
    discardCount: count,
    eligibleUids: [...eligibleUids],
  });
}

/**
 * 苦肉 AFTER 钩子：摸牌结算完成后，按当前手牌数计算须弃置的张数
 * （最多 3 张）并强制挂起选牌提示。
 */
const kurouDrawHook: EventHook = {
  id: 'huanggai.kurou:after-draw',
  sourceId: KUROU_SOURCE_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 50,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    if (frame.event.type !== 'DRAW_CARDS') return false;
    if (frame.event.sourceEffectId !== KUROU_SOURCE_ID) return false;
    const player = findPlayer(state, frame.event.playerId);
    return player !== undefined && !player.hasLeftGame;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'DRAW_CARDS') return;
    const player = findPlayer(state, frame.event.playerId);
    if (!player) return;

    const count = Math.min(KUROU_DISCARD_COUNT, player.hand.length);
    if (count <= 0) return;

    suspendKurouDiscard(
      helpers,
      player.id,
      player.hand.map((card) => card.uid),
      count,
    );
  },
};

/** 苦肉弃牌结算：校验张数后推送 DISCARD_CARDS（cause: skill）。 */
const kurouDiscardContinuation: ContinuationHandler = {
  key: KUROU_DISCARD_HANDLER_KEY,
  handle(
    state: EngineState,
    action: ClientAction,
    continuation,
    _frame: ResolutionFrame | undefined,
    helpers: EngineHelpers,
  ): void {
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const playerId =
      typeof meta.playerId === 'string' ? meta.playerId : action.playerId;
    if (action.playerId !== playerId) return;

    const eligible = Array.isArray(meta.eligibleUids) ? meta.eligibleUids.filter(isString) : [];
    const required =
      typeof meta.discardCount === 'number' ? meta.discardCount : KUROU_DISCARD_COUNT;

    const eligibleSet = new Set(eligible);
    const cardUids = [...new Set(action.cardUids)]
      .filter((uid) => eligibleSet.has(uid))
      .slice(0, required);

    // 必须弃足规定张数，否则重新挂起提示。
    if (cardUids.length < required) {
      suspendKurouDiscard(helpers, playerId, eligible, required);
      return;
    }

    const player = findPlayer(state, playerId);
    if (player) {
      helpers.addLog({
        type: 'skill',
        actorId: playerId,
        text: `【苦肉】弃置 ${cardUids.length} 张手牌`,
        effectSource: KUROU_SOURCE_ID,
      });
    }

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId,
      cardUids,
      cause: 'skill',
      sourcePlayerId: playerId,
      sourceEffectId: KUROU_SOURCE_ID,
    });
  },
};

/** 苦肉：限定技，摸 5 张牌，然后弃置 3 张手牌。 */
const kurouSkill: SkillPlugin = {
  id: HUANGGAI_SKILL_KUROU,
  generalSlug: 'huanggai',
  name: '苦肉',
  type: 'limited',
  desc: '限定技，你摸5张牌，然后弃置3张手牌。',
  hooks: [kurouDrawHook],
  continuations: [kurouDiscardContinuation],
  activeSkill: {
    skillId: HUANGGAI_SKILL_KUROU,
    name: '苦肉',
    desc: '限定技，你摸5张牌，然后弃置3张手牌。',
    isLimited: true,
    canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      // 非决战：任何决战链中存在时不可发动。
      if (state.challenge?.active === true) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.usedLimitedSkills.includes(HUANGGAI_SKILL_KUROU)) return false;
      if (!helpers.hasActiveSkill(playerId, HUANGGAI_SKILL_KUROU)) return false;
      return true;
    },
    onActivate(
      state: EngineState,
      action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>,
      helpers: EngineHelpers,
    ): void {
      const playerId = action.playerId;
      helpers.markLimitedSkillUsed(playerId, HUANGGAI_SKILL_KUROU);

      // 主动技不结束出牌阶段：结算完弃牌后回到行动窗口。
      state.turnState.extraPlaysAllowed += 1;

      helpers.addLog({
        type: 'skill',
        actorId: playerId,
        text: `【苦肉】摸取 ${KUROU_DRAW_COUNT} 张牌`,
        effectSource: KUROU_SOURCE_ID,
      });

      helpers.pushEvent({
        type: 'DRAW_CARDS',
        playerId,
        count: KUROU_DRAW_COUNT,
        cause: 'skill',
        sourcePlayerId: playerId,
        sourceEffectId: KUROU_SOURCE_ID,
      });
    },
  },
};

export const HUANGGAI_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['huanggai']!,
  skills: [kurouSkill],
};
