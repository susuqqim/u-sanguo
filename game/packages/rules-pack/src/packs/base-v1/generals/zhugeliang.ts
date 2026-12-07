import type {
  CardInstance,
  PlayerId,
  ReorderCardsPrompt,
  RespondYesNoPrompt,
} from '@u3k/protocol';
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
import { playerHasActiveSkill } from '@u3k/engine';

export const ZHUGELIANG_SKILL_GUANXING = 'zhugeliang.guanxing';
export const ZHUGELIANG_SKILL_KONGCHENG = 'zhugeliang.kongcheng';

const GUANXING_SOURCE_ID = ZHUGELIANG_SKILL_GUANXING;
const KONGCHENG_SOURCE_ID = ZHUGELIANG_SKILL_KONGCHENG;

const KONGCHENG_RULE_ID = 'interact:zhugeliang.kongcheng:immune_hand_interference';

const GUANXING_REORDER_HANDLER_KEY = 'skill:zhugeliang.guanxing:reorder';
const KONGCHENG_CONFIRM_HANDLER_KEY = 'skill:zhugeliang.kongcheng:confirm';

const GUANXING_PEEK_COUNT = 5;

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function readPlayerId(value: unknown, fallback: PlayerId): PlayerId {
  return isString(value) ? value : fallback;
}

/**
 * Read the top `count` deck cards without removing them. `drawRawCards` uses
 * `deck.shift()`, so index 0 is the top of the deck. If the engine ever exposes
 * a `peekTopDeck` helper it is preferred, keeping the same orientation.
 */
type PeekCapableHelpers = EngineHelpers & { peekTopDeck?: (count: number) => CardInstance[] };

function peekTopDeck(
  state: EngineState,
  helpers: EngineHelpers,
  count: number,
): CardInstance[] {
  const extended = helpers as PeekCapableHelpers;
  if (typeof extended.peekTopDeck === 'function') {
    return extended.peekTopDeck(count).slice(0, count);
  }
  return state.deck.slice(0, count);
}

// ---------------------------------------------------------------------------
// 观星
// ---------------------------------------------------------------------------

/**
 * 观星 AFTER 钩子：展示的牌已因 `keepInHand` 进入手牌。能打出则立刻当作手牌打出，
 * 打不出则移回弃牌堆，避免白赚一张手牌。
 */
const guanxingRevealHook: EventHook = {
  id: 'zhugeliang.guanxing:after-reveal',
  sourceId: GUANXING_SOURCE_ID,
  phase: 'AFTER',
  eventTypes: ['REVEAL_TOP_DECK'],
  priority: 45,
  when(state, frame) {
    if (frame.event.type !== 'REVEAL_TOP_DECK') return false;
    if (frame.event.purpose !== 'guanxing') return false;
    if (frame.event.sourceEffectId !== GUANXING_SOURCE_ID) return false;
    return playerHasActiveSkill(state, frame.event.playerId, GUANXING_SOURCE_ID);
  },
  run(state, frame, helpers) {
    const event = frame.event;
    if (event.type !== 'REVEAL_TOP_DECK') return;

    const playerId = event.playerId;
    const revealedCard = event.revealedCards?.[0];
    if (!revealedCard) return;

    const player = helpers.getPlayer(playerId);
    if (!player.hand.some((card) => card.uid === revealedCard.uid)) return;

    if (helpers.canPlayCard(playerId, revealedCard)) {
      helpers.pushEvent({
        type: 'PLAY_CARD',
        playerId,
        cardUids: [revealedCard.uid],
        cards: [revealedCard],
        asSlug: revealedCard.slug,
        isVirtual: false,
        countTowardsTurnPlay: true,
        sourceEffectId: GUANXING_SOURCE_ID,
      });
      return;
    }

    // 无法打出：不弃置，而是原样放回牌堆顶（同时从手牌撤回，避免复制一张）。
    player.hand = player.hand.filter((card) => card.uid !== revealedCard.uid);
    state.deck.unshift(revealedCard);
    if (!state.challenge?.active) {
      state.turnState.extraPlaysAllowed = Math.max(state.turnState.extraPlaysAllowed, 1);
    }
    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId,
      count: 0,
      cause: 'skill',
      sourceEffectId: GUANXING_SOURCE_ID,
    });
    helpers.addLog({
      type: 'skill',
      actorId: playerId,
      text: `【观星】展示的【${revealedCard.nameCn}】此时无法打出，放回牌堆顶`,
      effectSource: GUANXING_SOURCE_ID,
    });
  },
};

const guanxingReorderContinuation: ContinuationHandler = {
  key: GUANXING_REORDER_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_REORDER') return;

    const meta = continuation.meta ?? {};
    const playerId = readPlayerId(meta.playerId, state.currentPlayerId);
    const topUids = Array.isArray(meta.topUids) ? meta.topUids.filter(isString) : [];

    const peeked = state.deck.slice(0, topUids.length);
    const byUid = new Map(peeked.map((card) => [card.uid, card]));

    const ordered: CardInstance[] = [];
    for (const uid of action.orderedCardUids) {
      const card = byUid.get(uid);
      if (card && !ordered.includes(card)) ordered.push(card);
    }
    // 未给全（或给了非法 uid）时按原序补齐。
    for (const uid of topUids) {
      const card = byUid.get(uid);
      if (card && !ordered.includes(card)) ordered.push(card);
    }

    state.deck = [...ordered, ...state.deck.slice(topUids.length)];

    helpers.pushEvent({
      type: 'REVEAL_TOP_DECK',
      playerId,
      count: 1,
      purpose: 'guanxing',
      keepInHand: true,
      sourceEffectId: GUANXING_SOURCE_ID,
    });
  },
};

/** 观星：限定技，查看并重排牌堆顶 5 张，随后展示牌堆顶牌当作手牌打出。 */
const guanxingSkill: SkillPlugin = {
  id: GUANXING_SOURCE_ID,
  generalSlug: 'zhugeliang',
  name: '观星',
  type: 'limited',
  desc: '限定技，你可以查看牌堆顶5张牌，按任意顺序放回，然后展示牌堆顶牌，当做你的手牌打出。',
  hooks: [guanxingRevealHook],
  activeSkill: {
    skillId: GUANXING_SOURCE_ID,
    name: '观星',
    desc: '限定技，你可以查看牌堆顶5张牌，按任意顺序放回，然后展示牌堆顶牌，当做你的手牌打出。',
    isLimited: true,
    canActivate(state, playerId) {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;
      if (state.turnState.playedCardCount !== 0) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.usedLimitedSkills.includes(GUANXING_SOURCE_ID)) return false;

      return state.deck.length > 0 || state.discardPile.length > 0;
    },
    onActivate(state, action, helpers) {
      const playerId = action.playerId;
      helpers.markLimitedSkillUsed(playerId, GUANXING_SOURCE_ID);

      // 主动技不结束出牌阶段：展示牌成功打出时已计入出牌数（countTowardsTurnPlay），
      // 此处不再额外赠送出牌次数；仅当展示牌打不出时由 AFTER 钩子补一次行动。

      const topCards = peekTopDeck(state, helpers, GUANXING_PEEK_COUNT);
      if (topCards.length === 0) {
        helpers.pushEvent({
          type: 'REVEAL_TOP_DECK',
          playerId,
          count: 1,
          purpose: 'guanxing',
          keepInHand: true,
          sourceEffectId: GUANXING_SOURCE_ID,
        });
        return;
      }

      const prompt: Omit<ReorderCardsPrompt, 'id'> = {
        kind: 'REORDER_CARDS',
        playerId,
        title: '观星：调整牌堆顶顺序',
        description: '将牌堆顶的牌按任意顺序放回，随后展示牌堆顶牌。',
        canPass: false,
        cards: topCards.map((card) => ({
          uid: card.uid,
          nameCn: card.nameCn,
          baseColor: card.baseColor,
          assetWebp1x: card.assetPaths.webp1x,
        })),
        sourceEffectId: GUANXING_SOURCE_ID,
      };
      helpers.suspendForPrompt(prompt, GUANXING_REORDER_HANDLER_KEY, {
        playerId,
        topUids: topCards.map((card) => card.uid),
      });
    },
  },
  continuations: [guanxingReorderContinuation],
};

// ---------------------------------------------------------------------------
// 空城
// ---------------------------------------------------------------------------

function hasKongcheng(state: EngineState, playerId: PlayerId): boolean {
  return playerHasActiveSkill(state, playerId, KONGCHENG_SOURCE_ID);
}

/** The 诸葛亮 whose hand is being interfered with, or null. */
function kongchengVictim(state: EngineState, frame: ResolutionFrame): PlayerId | null {
  const event = frame.event;

  switch (event.type) {
    case 'TRANSFER_CARDS': {
      for (const candidate of [event.fromPlayerId, event.toPlayerId]) {
        if (candidate === event.sourcePlayerId) continue;
        if (hasKongcheng(state, candidate)) return candidate;
      }
      return null;
    }

    case 'DISCARD_CARDS': {
      if (event.sourcePlayerId === undefined) return null;
      if (event.sourcePlayerId === event.playerId) return null;
      return hasKongcheng(state, event.playerId) ? event.playerId : null;
    }

    case 'RESOLVE_TRICK': {
      const targetId = event.targetId ?? event.targetIds?.[0];
      if (!targetId) return null;
      if (targetId === event.sourcePlayerId) return null;
      const affectsHand =
        event.trickCard.slug === 'toulianghuanzhu' ||
        event.trickCard.baseTags.includes('affects_hand');
      if (!affectsHand) return null;
      return hasKongcheng(state, targetId) ? targetId : null;
    }

    case 'CUSTOM': {
      if (event.customType !== 'SHUFFLE_HANDS') return null;
      const targetIds = Array.isArray(event.payload.targetIds)
        ? event.payload.targetIds.filter(isString)
        : [];
      for (const candidate of targetIds) {
        if (candidate === event.actorId) continue;
        if (hasKongcheng(state, candidate)) return candidate;
      }
      return null;
    }

    default:
      return null;
  }
}

const kongchengHook: EventHook = {
  id: 'zhugeliang.kongcheng:intercept',
  sourceId: KONGCHENG_SOURCE_ID,
  phase: 'BEFORE',
  eventTypes: ['TRANSFER_CARDS', 'DISCARD_CARDS', 'RESOLVE_TRICK', 'CUSTOM'],
  priority: 6,
  when(state, frame, helpers) {
    if (!helpers.isRuleEnabled(KONGCHENG_RULE_ID)) return false;
    if (frame.canceled) return false;
    if (frame.locals.kongchengAsked === true) return false;
    return kongchengVictim(state, frame) !== null;
  },
  run(state, frame, helpers) {
    const victimId = kongchengVictim(state, frame);
    if (!victimId) return;
    frame.locals.kongchengAsked = true;

    const prompt: Omit<RespondYesNoPrompt, 'id'> = {
      kind: 'RESPOND_YES_NO',
      playerId: victimId,
      title: '空城',
      description: '是否发动【空城】，免疫此次对你手牌的干预？',
      canPass: false,
      yesLabel: '发动【空城】免疫',
      noLabel: '不发动，正常结算',
      sourceEventId: frame.event.id,
      contextData: { eventId: frame.event.id, eventType: frame.event.type },
    };
    helpers.suspendForPrompt(
      prompt,
      KONGCHENG_CONFIRM_HANDLER_KEY,
      { victimId },
      frame.frameId,
    );
  },
};

const kongchengContinuation: ContinuationHandler = {
  key: KONGCHENG_CONFIRM_HANDLER_KEY,
  handle(state, action, continuation, frame, helpers) {
    if (action.type !== 'RESPOND_YES_NO') return;
    if (action.choice !== true) return;

    const meta = continuation.meta ?? {};
    const victimId = readPlayerId(meta.victimId, action.playerId);
    const targetFrame =
      frame ??
      (continuation.frameId
        ? state.stack.find((candidate) => candidate.frameId === continuation.frameId)
        : state.stack[state.stack.length - 1]);
    if (!targetFrame) return;

    const targetEvent = targetFrame.event;
    if (targetEvent.type === 'CUSTOM' && targetEvent.customType === 'SHUFFLE_HANDS') {
      // 【离间】合池洗混：只豁免诸葛亮本人，其他目标照常结算。
      const list = Array.isArray(targetFrame.locals.immunePlayerIds)
        ? (targetFrame.locals.immunePlayerIds as unknown[]).filter(isString)
        : [];
      if (!list.includes(victimId)) list.push(victimId);
      targetFrame.locals.immunePlayerIds = list;
    } else {
      targetFrame.canceled = true;
      targetFrame.cancelReason = KONGCHENG_SOURCE_ID;
    }

    helpers.addLog({
      type: 'skill',
      actorId: victimId,
      text: '诸葛亮发动【空城】，免疫此次手牌干预',
      effectSource: KONGCHENG_SOURCE_ID,
    });
  },
};

/** 空城：当其他角色影响你的手牌时，你可以不受其影响。 */
const kongchengSkill: SkillPlugin = {
  id: KONGCHENG_SOURCE_ID,
  generalSlug: 'zhugeliang',
  name: '空城',
  type: 'normal',
  desc: '当其他角色影响你的手牌时，你可以不受其影响。',
  hooks: [kongchengHook],
  continuations: [kongchengContinuation],
};

export const ZHUGELIANG_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['zhugeliang']!,
  skills: [guanxingSkill, kongchengSkill],
};
