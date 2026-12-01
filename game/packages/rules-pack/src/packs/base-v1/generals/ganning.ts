import type { PlayerId } from '@u3k/protocol';
import type { GameEvent } from '@u3k/engine';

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

const QIXI_SKILL_ID = 'ganning.qixi';
const QIXI_TARGET_HANDLER_KEY = 'skill:ganning.qixi:target';
const QIXI_BLIND_CARD_HANDLER_KEY = 'skill:ganning.qixi:blind_card';

type PlayCardEvent = Extract<GameEvent, { type: 'PLAY_CARD' }>;

/**
 * 【奇袭】可选目标：其他未离场、未宣告“无双”且手牌非空的角色。
 * 弃置走 `cause: 'other_effect'`，方便诸葛亮【空城】等技能按常规效果拦截。
 */
function qixiTargetIds(
  state: EngineState,
  playerId: PlayerId,
): PlayerId[] {
  return state.players
    .filter(
      (player) =>
        player.id !== playerId &&
        !player.hasLeftGame &&
        !player.wushuangDeclared &&
        player.hand.length > 0,
    )
    .map((player) => player.id);
}

function isWildPlay(event: PlayCardEvent): boolean {
  return event.effectiveView?.color === 'wild' || event.cards[0]?.baseColor === 'wild';
}

const QIXI_HOOK: EventHook = {
  id: 'skill:ganning.qixi:trigger',
  sourceId: QIXI_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 50,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'PLAY_CARD') return false;
    const event = frame.event;
    if (!helpers.hasActiveSkill(event.playerId, QIXI_SKILL_ID)) return false;
    if (!isWildPlay(event)) return false;
    return qixiTargetIds(state, event.playerId).length > 0;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'PLAY_CARD') return;
    const event = frame.event;

    const eligibleIds = qixiTargetIds(state, event.playerId);
    if (eligibleIds.length === 0) return;

    helpers.suspendForPrompt(
      {
        kind: 'CHOOSE_TARGET',
        playerId: event.playerId,
        title: '奇袭',
        description: '你可以弃置一名未宣告【无双】角色的一张牌。',
        canPass: true,
        sourceEventId: event.id,
        sourceEffectId: QIXI_SKILL_ID,
        eligiblePlayerIds: eligibleIds,
        minCount: 0,
        maxCount: 1,
      },
      QIXI_TARGET_HANDLER_KEY,
      { sourcePlayerId: event.playerId, eligibleIds },
    );
  },
};

const QIXI_TARGET_CONTINUATION: ContinuationHandler = {
  key: QIXI_TARGET_HANDLER_KEY,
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
    if (target.hasLeftGame || target.wushuangDeclared || target.hand.length === 0) return;

    // Expose only opaque blind slot tokens (`blind:0` .. `blind:N-1`) so target's
    // hidden card identities are never leaked over the wire.
    const blindTokens = target.hand.map((_card, index) => `blind:${index}`);
    helpers.suspendForPrompt(
      {
        kind: 'CHOOSE_CARDS',
        playerId: sourcePlayerId,
        title: `奇袭：点选 ${target.name} 的暗牌`,
        description: `选择 ${target.name} 的 1 张暗置手牌将其弃置（共 ${target.hand.length} 张）。`,
        canPass: false,
        sourceEffectId: QIXI_SKILL_ID,
        eligibleCardUids: blindTokens,
        minCount: 1,
        maxCount: 1,
        purpose: 'qixi_blind_discard',
        blindTargetId: targetId,
      },
      QIXI_BLIND_CARD_HANDLER_KEY,
      { sourcePlayerId, targetId },
    );
  },
};

const QIXI_BLIND_CARD_CONTINUATION: ContinuationHandler = {
  key: QIXI_BLIND_CARD_HANDLER_KEY,
  handle(_state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS' || action.cardUids.length === 0) return;

    const meta = continuation.meta ?? {};
    const sourcePlayerId =
      typeof meta.sourcePlayerId === 'string' ? meta.sourcePlayerId : action.playerId;
    const targetId = typeof meta.targetId === 'string' ? meta.targetId : undefined;
    if (!targetId) return;

    const target = helpers.getPlayer(targetId);
    if (target.hasLeftGame || target.wushuangDeclared || target.hand.length === 0) return;

    const token = action.cardUids[0] ?? '';
    const match = /^blind:(\d+)$/.exec(token);
    const parsedIndex = match ? Number.parseInt(match[1]!, 10) : 0;
    const index =
      Number.isInteger(parsedIndex) && parsedIndex >= 0 && parsedIndex < target.hand.length
        ? parsedIndex
        : 0;
    const picked = target.hand[index];
    if (!picked) return;

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId: targetId,
      cardUids: [picked.uid],
      cause: 'other_effect',
      sourcePlayerId,
      sourceEffectId: QIXI_SKILL_ID,
    });

    const source = helpers.getPlayer(sourcePlayerId);
    helpers.addLog({
      type: 'skill',
      actorId: sourcePlayerId,
      targetIds: [targetId],
      text: `${source.name}【奇袭】弃置了 ${target.name} 的第 ${index + 1} 张暗牌（【${picked.nameCn}】）。`,
      effectSource: QIXI_SKILL_ID,
    });
  },
};

const QIXI_SKILL: SkillPlugin = {
  id: QIXI_SKILL_ID,
  generalSlug: 'ganning',
  name: '奇袭',
  type: 'normal',
  desc: '当你打出一张多色牌时，你可以弃置目标非“无双”角色一张牌。',
  hooks: [QIXI_HOOK],
  continuations: [QIXI_TARGET_CONTINUATION, QIXI_BLIND_CARD_CONTINUATION],
};

export const GANNING_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['ganning']!,
  skills: [QIXI_SKILL],
};
