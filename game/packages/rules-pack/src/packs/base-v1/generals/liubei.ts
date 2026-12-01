import type {
  CardInstance,
  ClientAction,
  PlayerId,
  RespondSubstitutePrompt,
} from '@u3k/protocol';

import type {
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  GeneralPlugin,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const LIUBEI_SLUG = 'liubei';

const RENDE_SKILL_ID = 'liubei.rende';
const RENDE_TARGET_HANDLER_KEY = 'skill:liubei.rende:target';
const RENDE_MIN_HAND = 4;
const RENDE_GIFT_COUNT = 2;

const JIJIANG_SKILL_ID = 'liubei.jijiang';
const JIJIANG_RULE_ID = 'interact:liubei.jijiang:shu_substitute_sha';
const JIJIANG_RESPOND_HANDLER_KEY = 'skill:liubei.jijiang:respond';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

/** Every other player still in the match, in seat order. */
function otherActivePlayerIds(state: EngineState, playerId: PlayerId): PlayerId[] {
  return state.players
    .filter((player) => player.id !== playerId && !player.hasLeftGame)
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((player) => player.id);
}

// ---------------------------------------------------------------------------
// 仁德
// ---------------------------------------------------------------------------

/** Draws `count` distinct uids out of the owner's hand via the deterministic RNG. */
function pickRandomCardUids(helpers: EngineHelpers, ownerId: PlayerId, count: number): string[] {
  const pool = helpers.getPlayer(ownerId).hand.map((card) => card.uid);
  const picked: string[] = [];
  const take = Math.min(count, pool.length);
  for (let index = 0; index < take; index += 1) {
    const [uid] = pool.splice(helpers.randomInt(pool.length), 1);
    if (uid !== undefined) picked.push(uid);
  }
  return picked;
}

/** Hands two random cards from 刘备 to `targetId` through a TRANSFER_CARDS event. */
function resolveRende(
  state: EngineState,
  helpers: EngineHelpers,
  liubeiId: PlayerId,
  targetId: PlayerId,
): void {
  const cardUids = pickRandomCardUids(helpers, liubeiId, RENDE_GIFT_COUNT);
  if (cardUids.length === 0) return;

  const target = findPlayer(state, targetId);
  helpers.addLog({
    type: 'skill',
    actorId: liubeiId,
    targetIds: [targetId],
    text: `刘备【仁德】将 ${cardUids.length} 张手牌交给 ${target?.name ?? targetId}。`,
    effectSource: RENDE_SKILL_ID,
  });

  helpers.pushEvent({
    type: 'TRANSFER_CARDS',
    fromPlayerId: liubeiId,
    toPlayerId: targetId,
    cardUids,
    cause: 'skill',
    sourcePlayerId: liubeiId,
    sourceEffectId: RENDE_SKILL_ID,
  });
}

const RENDE_TARGET_CONTINUATION: ContinuationHandler = {
  key: RENDE_TARGET_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const liubeiId = typeof meta.playerId === 'string' ? meta.playerId : action.playerId;
    const eligible = Array.isArray(meta.eligiblePlayerIds)
      ? meta.eligiblePlayerIds.filter(isString)
      : [];
    const targetId = action.targetIds.find((id) => eligible.includes(id));
    if (targetId === undefined) return;

    resolveRende(state, helpers, liubeiId, targetId);
  },
};

/** 【仁德】限定技：手牌 ≥ 4 时随机把两张手牌交给另一名角色。 */
const RENDE_SKILL: SkillPlugin = {
  id: RENDE_SKILL_ID,
  generalSlug: LIUBEI_SLUG,
  name: '仁德',
  type: 'limited',
  desc: '限定技，若手牌数大于等于4，你可以随机将两张手牌给目标角色。',
  continuations: [RENDE_TARGET_CONTINUATION],
  activeSkill: {
    skillId: RENDE_SKILL_ID,
    name: '仁德',
    desc: '限定技，若手牌数大于等于4，你可以随机将两张手牌给目标角色。',
    isLimited: true,
    canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.usedLimitedSkills.includes(RENDE_SKILL_ID)) return false;
      if (player.hand.length < RENDE_MIN_HAND) return false;
      return otherActivePlayerIds(state, playerId).length > 0;
    },
    onActivate(
      state: EngineState,
      action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>,
      helpers: EngineHelpers,
    ): void {
      const playerId = action.playerId;
      helpers.markLimitedSkillUsed(playerId, RENDE_SKILL_ID);
      // 仁德不消耗出牌阶段：结算完给牌后回到刘备的行动窗口。
      state.turnState.extraPlaysAllowed += 1;

      const directTarget = action.targetIds?.[0];
      if (directTarget !== undefined && otherActivePlayerIds(state, playerId).includes(directTarget)) {
        resolveRende(state, helpers, playerId, directTarget);
        return;
      }

      const eligible = otherActivePlayerIds(state, playerId);
      if (eligible.length === 0) return;

      helpers.suspendForPrompt(
        {
          kind: 'CHOOSE_TARGET',
          playerId,
          title: '仁德：选择目标',
          description: '随机将两张手牌交给一名其他角色。',
          canPass: false,
          sourceEffectId: RENDE_SKILL_ID,
          eligiblePlayerIds: eligible,
          minCount: 1,
          maxCount: 1,
        },
        RENDE_TARGET_HANDLER_KEY,
        { playerId, eligiblePlayerIds: eligible },
      );
    },
  },
};

// ---------------------------------------------------------------------------
// 激将
// ---------------------------------------------------------------------------

/** Other living 蜀 generals in the current turn direction, starting after 刘备. */
function shuAllyIds(state: EngineState, helpers: EngineHelpers, liubeiId: PlayerId): PlayerId[] {
  const ordered: PlayerId[] = [];
  let cursor = helpers.getNextPlayerId(liubeiId);
  for (let step = 0; step < state.players.length; step += 1) {
    if (cursor === liubeiId) break;
    const player = findPlayer(state, cursor);
    if (!player) break;
    if (!player.hasLeftGame && player.general?.faction === 'shu') ordered.push(player.id);
    cursor = helpers.getNextPlayerId(cursor);
  }
  return ordered;
}

/** 杀 faces this 蜀 ally could legally play for 刘备 against the current base card. */
function playableShaUids(state: EngineState, helpers: EngineHelpers, playerId: PlayerId): string[] {
  const player = findPlayer(state, playerId);
  if (!player || player.hasLeftGame) return [];
  return player.hand
    .filter((card) => {
      const view = helpers.queryCardView(playerId, card);
      if (!view.tags.includes('sha')) return false;
      return helpers.canPlayCard(playerId, card);
    })
    .map((card) => card.uid);
}

/**
 * Asks the next 蜀 ally in flow order that can actually supply a 杀. Once the
 * queue is exhausted every ally declined (or had nothing legal), so 刘备 returns
 * to his own action window through the extra-play path.
 */
function askNextShu(
  state: EngineState,
  helpers: EngineHelpers,
  requesterId: PlayerId,
  queue: PlayerId[],
): void {
  const remaining = [...queue];
  while (remaining.length > 0) {
    const responderId = remaining.shift()!;
    const eligibleCardUids = playableShaUids(state, helpers, responderId);
    if (eligibleCardUids.length === 0) continue;

    const requiredColor = state.baseCard.effectiveColor ?? undefined;
    helpers.suspendForPrompt(
      {
        kind: 'RESPOND_SUBSTITUTE',
        playerId: responderId,
        title: '激将',
        description: '刘备请求你替他打出一张【杀】。',
        canPass: true,
        sourceEffectId: JIJIANG_SKILL_ID,
        requesterId,
        skillId: JIJIANG_SKILL_ID,
        requestedSlug: 'sha',
        requiredColor,
        eligibleCardUids,
      },
      JIJIANG_RESPOND_HANDLER_KEY,
      { requesterId, eligibleUids: eligibleCardUids, remainingQueue: remaining },
    );
    return;
  }

  // 全员拒绝：退回刘备继续自己回合。
  state.turnState.extraPlaysAllowed += 1;
}

const JIJIANG_RESPOND_CONTINUATION: ContinuationHandler = {
  key: JIJIANG_RESPOND_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    const meta = continuation.meta ?? {};
    const requesterId = typeof meta.requesterId === 'string' ? meta.requesterId : action.playerId;
    const remaining = Array.isArray(meta.remainingQueue) ? meta.remainingQueue.filter(isString) : [];
    const eligible = Array.isArray(meta.eligibleUids) ? meta.eligibleUids.filter(isString) : [];

    if (action.type === 'PASS') {
      askNextShu(state, helpers, requesterId, remaining);
      return;
    }

    const responderId = action.playerId;
    const uid =
      action.type === 'RESPOND_CARDS'
        ? action.cardUids[0]
        : action.type === 'PLAY_CARD'
          ? action.cardUid
          : undefined;
    const responder = findPlayer(state, responderId);
    const card: CardInstance | undefined =
      responder && uid !== undefined && eligible.includes(uid)
        ? responder.hand.find((held) => held.uid === uid)
        : undefined;

    if (!responder || !card) {
      // 无效选择：重新询问当前蜀将（仍可拒绝）。
      askNextShu(state, helpers, requesterId, [responderId, ...remaining]);
      return;
    }

    // The ally's 杀 leaves their hand into the discard pile, then 刘备 plays it virtually.
    responder.hand = responder.hand.filter((held) => held.uid !== card.uid);
    helpers.discardCard(card);

    helpers.addLog({
      type: 'skill',
      actorId: requesterId,
      targetIds: [responderId],
      text: `刘备【激将】由 ${responder.name} 代出【${card.nameCn}】。`,
      effectSource: JIJIANG_SKILL_ID,
    });

    helpers.pushEvent({
      type: 'PLAY_CARD',
      playerId: requesterId,
      cardUids: [card.uid],
      cards: [card],
      asSlug: card.slug,
      isVirtual: true,
      isSubstituteFor: requesterId,
      countTowardsTurnPlay: true,
      sourceEffectId: JIJIANG_SKILL_ID,
    });
  },
};

/** 【激将】：普通回合首张牌前，请求蜀势力武将替自己打出【杀】。 */
const JIJIANG_SKILL: SkillPlugin = {
  id: JIJIANG_SKILL_ID,
  generalSlug: LIUBEI_SLUG,
  name: '激将',
  type: 'normal',
  desc: '你可以让蜀势力武将为你出【杀】。',
  continuations: [JIJIANG_RESPOND_CONTINUATION],
  activeSkill: {
    skillId: JIJIANG_SKILL_ID,
    name: '激将',
    desc: '你可以让蜀势力武将为你出【杀】。',
    canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
      if (state.phase !== 'playing') return false;
      if (!helpers.isRuleEnabled(JIJIANG_RULE_ID)) return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;
      if (state.turnState.playedCardCount !== 0) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      return shuAllyIds(state, helpers, playerId).length > 0;
    },
    onActivate(
      state: EngineState,
      action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>,
      helpers: EngineHelpers,
    ): void {
      const requesterId = action.playerId;
      helpers.addLog({
        type: 'skill',
        actorId: requesterId,
        text: '刘备【激将】请求蜀势力武将代出【杀】。',
        effectSource: JIJIANG_SKILL_ID,
      });
      askNextShu(state, helpers, requesterId, shuAllyIds(state, helpers, requesterId));
    },
  },
};

export const LIUBEI_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[LIUBEI_SLUG]!,
  skills: [RENDE_SKILL, JIJIANG_SKILL],
};
