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
const JIJIANG_TURN_FLAG = 'jijiangAttempted';
const JIJIANG_CHALLENGE_FLAG = 'jijiangChallengeAttempted';
const JIU_SHA_SLUG = 'jiu_sha';

type JijiangMode = 'turn' | 'challenge';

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

/** 杀 / 酒杀 faces this 蜀 ally could legally play for 刘备 right now. */
function playableShaUids(state: EngineState, helpers: EngineHelpers, playerId: PlayerId): string[] {
  const player = findPlayer(state, playerId);
  if (!player || player.hasLeftGame) return [];
  return player.hand
    .filter((card) => {
      const view = helpers.queryCardView(playerId, card);
      const isShaLike =
        view.tags.includes('sha') ||
        view.slug === JIU_SHA_SLUG ||
        view.asSlugs.includes(JIU_SHA_SLUG);
      if (!isShaLike) return false;
      return helpers.canPlayCard(playerId, card);
    })
    .map((card) => card.uid);
}

/** The player currently expected to respond to the open challenge, or null. */
function challengeResponderId(state: EngineState): PlayerId | null {
  const challenge = state.challenge;
  if (!challenge?.active) return null;
  if (challenge.onlyWeijisifuAllowed) return null;
  return challenge.kind === 'duel' ? challenge.duelResponderId ?? null : state.currentPlayerId;
}

/** Identifies the current challenge step so an attempt only blocks that one step. */
function jijiangChallengeKey(state: EngineState): string {
  const challenge = state.challenge;
  if (!challenge?.active) return '';
  return [
    challenge.kind,
    challenge.lastCardSlug,
    challenge.duelResponderId ?? '',
    state.baseCard.card?.uid ?? '',
  ].join(':');
}

/**
 * Asks the next 蜀 ally in flow order that can actually supply a 杀/酒杀. Once
 * the queue is exhausted every ally declined (or had nothing legal):
 * - turn mode: 刘备 returns to his action window (one bounded extra play);
 * - challenge mode: 刘备's own response window is reopened instead of ending.
 */
function askNextShu(
  state: EngineState,
  helpers: EngineHelpers,
  requesterId: PlayerId,
  queue: PlayerId[],
  mode: JijiangMode,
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
      { requesterId, eligibleUids: eligibleCardUids, remainingQueue: remaining, mode },
    );
    return;
  }

  if (mode === 'challenge') {
    // 全员拒绝：重新打开刘备的 CHALLENGE_STEP，而不是结束回合。
    helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: requesterId });
    return;
  }

  // 全员拒绝：退回刘备继续自己回合（有界，不会无限叠加上限）。
  state.turnState.extraPlaysAllowed = Math.max(state.turnState.extraPlaysAllowed, 1);
}

const JIJIANG_RESPOND_CONTINUATION: ContinuationHandler = {
  key: JIJIANG_RESPOND_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    const meta = continuation.meta ?? {};
    const requesterId = typeof meta.requesterId === 'string' ? meta.requesterId : action.playerId;
    const remaining = Array.isArray(meta.remainingQueue) ? meta.remainingQueue.filter(isString) : [];
    const eligible = Array.isArray(meta.eligibleUids) ? meta.eligibleUids.filter(isString) : [];
    const mode: JijiangMode = meta.mode === 'challenge' ? 'challenge' : 'turn';

    if (action.type === 'PASS') {
      askNextShu(state, helpers, requesterId, remaining, mode);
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
      askNextShu(state, helpers, requesterId, [responderId, ...remaining], mode);
      return;
    }

    // The ally's 杀 leaves their hand into the discard pile, then 刘备 plays it virtually.
    responder.hand = responder.hand.filter((held) => held.uid !== card.uid);
    helpers.discardCard(card);

    const view = helpers.queryCardView(responderId, card);
    const asSlug =
      mode === 'challenge' || view.slug === JIU_SHA_SLUG || view.asSlugs.includes(JIU_SHA_SLUG)
        ? JIU_SHA_SLUG
        : card.slug;

    const challenge = state.challenge;
    if (challenge?.active) {
      challenge.lastCardSlug = asSlug;
      if (challenge.kind === 'duel' && challenge.duelParticipants) {
        const [first, second] = challenge.duelParticipants;
        const other = requesterId === first ? second : requesterId === second ? first : undefined;
        if (other !== undefined && other !== requesterId) challenge.duelResponderId = other;
      }
    }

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
      asSlug,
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
  desc: '你可以让蜀势力武将为你出【杀】（自己的出牌阶段或响应决战时）。',
  continuations: [JIJIANG_RESPOND_CONTINUATION],
  activeSkill: {
    skillId: JIJIANG_SKILL_ID,
    name: '激将',
    desc: '你可以让蜀势力武将为你出【杀】（自己的出牌阶段或响应决战时）。',
    canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
      if (state.phase !== 'playing') return false;
      if (!helpers.isRuleEnabled(JIJIANG_RULE_ID)) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (shuAllyIds(state, helpers, playerId).length === 0) return false;

      const challenge = state.challenge;
      if (challenge?.active === true) {
        if (challengeResponderId(state) !== playerId) return false;
        // 同一响应步骤只允许尝试一次，避免蜀将全部拒绝后无限重开。
        if (player.turnFlags[JIJIANG_CHALLENGE_FLAG] === jijiangChallengeKey(state)) return false;
        return true;
      }

      if (state.currentPlayerId !== playerId) return false;
      if (state.turnState.playedCardCount !== 0) return false;
      // 同一回合只允许尝试一次（turnFlags 在回合开始时重置）。
      if (player.turnFlags[JIJIANG_TURN_FLAG] === true) return false;
      return true;
    },
    onActivate(
      state: EngineState,
      action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>,
      helpers: EngineHelpers,
    ): void {
      const requesterId = action.playerId;
      const mode: JijiangMode = state.challenge?.active === true ? 'challenge' : 'turn';
      const player = findPlayer(state, requesterId);
      if (player) {
        if (mode === 'challenge') {
          player.turnFlags[JIJIANG_CHALLENGE_FLAG] = jijiangChallengeKey(state);
        } else {
          player.turnFlags[JIJIANG_TURN_FLAG] = true;
        }
      }
      helpers.addLog({
        type: 'skill',
        actorId: requesterId,
        text: '刘备【激将】请求蜀势力武将代出【杀】。',
        effectSource: JIJIANG_SKILL_ID,
      });
      askNextShu(state, helpers, requesterId, shuAllyIds(state, helpers, requesterId), mode);
    },
  },
};

export const LIUBEI_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[LIUBEI_SLUG]!,
  skills: [RENDE_SKILL, JIJIANG_SKILL],
};
