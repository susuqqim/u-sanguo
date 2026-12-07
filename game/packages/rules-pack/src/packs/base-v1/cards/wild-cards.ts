import type {
  CardInstance,
  CardTag,
  CardUid,
  ChallengeState,
  MonoColor,
  PlayerId,
} from '@u3k/protocol';
import type { GameEvent } from '@u3k/engine';
import type {
  CardPlugin,
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  EventHook,
  ResolutionFrame,
} from '../../../types.js';

import { isShaView, pickPlayedCard, settleResponseHandAfterPlay } from './basic-sha.js';

type PlayCardEvent = Extract<GameEvent, { type: 'PLAY_CARD' }>;
type ResolveTrickEvent = Extract<GameEvent, { type: 'RESOLVE_TRICK' }>;
type LightningJudgeEvent = Extract<GameEvent, { type: 'LIGHTNING_JUDGE' }>;

const ALL_COLORS: MonoColor[] = ['red', 'yellow', 'blue', 'green'];

const COLOR_CN: Record<MonoColor, string> = {
  red: '红',
  yellow: '黄',
  blue: '蓝',
  green: '绿',
};

const WUZHONG_COLOR_HANDLER_KEY = 'card:wuzhong:color';
const WEIJISIFU_COLOR_HANDLER_KEY = 'card:weijisifu:color';
const NANMAN_COLOR_HANDLER_KEY = 'card:nanman:color';
const TOULIANG_TARGET_HANDLER_KEY = 'card:touliang:target';
const WUXIE_RESPONSE_HANDLER_KEY = 'card:wuxie:respond';
const NANMAN_RESPONSE_HANDLER_KEY = 'card:nanman:respond';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function cardTags(card: CardInstance): CardTag[] {
  return [...card.baseTags];
}

function pushResolveTrick(
  helpers: EngineHelpers,
  options: {
    trickSlug: string;
    trickCard: CardInstance;
    sourcePlayerId: PlayerId;
    targetId?: PlayerId;
    chosenColor?: MonoColor;
  },
): void {
  helpers.pushEvent({
    type: 'RESOLVE_TRICK',
    trickSlug: options.trickSlug,
    trickCard: options.trickCard,
    effectiveTags: cardTags(options.trickCard),
    baseTags: cardTags(options.trickCard),
    sourcePlayerId: options.sourcePlayerId,
    targetId: options.targetId,
    chosenColor: options.chosenColor,
  });
}

function viewColor(helpers: EngineHelpers, playerId: PlayerId, card: CardInstance): MonoColor | null {
  const color = helpers.queryCardView(playerId, card).color;
  return color === 'wild' ? null : color;
}

function isWuxieView(helpers: EngineHelpers, playerId: PlayerId, card: CardInstance): boolean {
  const view = helpers.queryCardView(playerId, card);
  return view.slug === 'wuxiekeji' || view.asSlugs.includes('wuxiekeji');
}

function findWuxieUids(helpers: EngineHelpers, playerId: PlayerId): CardUid[] {
  return helpers
    .getPlayer(playerId)
    .hand.filter((card) => isWuxieView(helpers, playerId, card))
    .map((card) => card.uid);
}

function isThunderCard(card: CardInstance): boolean {
  return card.element === 'thunder' || card.baseTags.includes('element:thunder');
}

/** Every active player in turn order, starting from the next seat after `playerId`. */
function playersInTurnOrderFrom(
  state: EngineState,
  helpers: EngineHelpers,
  playerId: PlayerId,
): PlayerId[] {
  const ordered: PlayerId[] = [];
  const seen = new Set<PlayerId>([playerId]);
  let next = helpers.getNextPlayerId(playerId);
  for (let i = 0; i < state.players.length + 1; i += 1) {
    if (seen.has(next)) break;
    seen.add(next);
    if (!helpers.getPlayer(next).hasLeftGame) ordered.push(next);
    next = helpers.getNextPlayerId(next);
  }
  return ordered;
}

function activeColorOfBase(state: EngineState): MonoColor | null {
  if (state.baseCard.effectiveColor) return state.baseCard.effectiveColor;
  const card = state.baseCard.card;
  if (card && card.baseColor !== 'wild') return card.baseColor;
  return null;
}

// ---------------------------------------------------------------------------
// 闪 (wild basic): dodge / skip self; 决战 continues to the next responder
// ---------------------------------------------------------------------------

/**
 * Non-colour wild cards never choose a colour. How the printed face interacts
 * with the current base card is policy driven; the default
 * (`keep_previous_base`) keeps the previous base card and colour untouched.
 */
function applyNonColorWildBasePolicy(
  state: EngineState,
  card: CardInstance,
  playerId: PlayerId,
  helpers: EngineHelpers,
): void {
  switch (state.policy.nonColorWildBasePolicy) {
    case 'keep_previous_base':
      return;
    case 'wild_clears_content_keeps_color':
      helpers.setBaseCard(card, activeColorOfBase(state), false, playerId);
      return;
    case 'overwrite_base':
      helpers.setBaseCard(card, null, true, playerId);
      return;
    default:
      return;
  }
}

function continueChallengeAfterShan(
  state: EngineState,
  helpers: EngineHelpers,
  playerId: PlayerId,
): void {
  const challenge = state.challenge;
  if (!challenge?.active) return;

  if (challenge.kind === 'duel' && challenge.duelParticipants) {
    const [first, second] = challenge.duelParticipants;
    const other = playerId === first ? second : first;
    challenge.duelResponderId = other;
    helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: other });
    return;
  }

  challenge.active = true;
  helpers.pushEvent({
    type: 'CHALLENGE_STEP',
    responderId: helpers.getNextPlayerId(playerId),
  });
}

const SHAN_CARD: CardPlugin = {
  slug: 'shan',
  nameCn: '闪',
  kind: 'basic',
  isWild: true,
  defaultTags: ['basic', 'wild', 'shan'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;

    applyNonColorWildBasePolicy(state, card, event.playerId, helpers);
    continueChallengeAfterShan(state, helpers, event.playerId);
  },
};

// ---------------------------------------------------------------------------
// Colour-picking wild tricks
// ---------------------------------------------------------------------------

function resolveWeijisifuTargetId(
  state: EngineState,
  helpers: EngineHelpers,
  sourcePlayerId: PlayerId,
): PlayerId | undefined {
  const challenge = state.challenge;
  if (challenge?.active && challenge.kind === 'duel' && challenge.duelParticipants) {
    const [first, second] = challenge.duelParticipants;
    return sourcePlayerId === first ? second : first;
  }
  const nextId = helpers.getNextPlayerId(sourcePlayerId);
  return nextId && nextId !== sourcePlayerId ? nextId : undefined;
}

/** Pushes a RESOLVE_TRICK for a colour-picked wild trick, or asks for a colour. */
function playColorPickingTrick(
  state: EngineState,
  event: PlayCardEvent,
  card: CardInstance,
  helpers: EngineHelpers,
  options: { slug: string; handlerKey: string; title: string; description: string },
): void {
  if (event.chosenColor) {
    const targetId =
      options.slug === 'weijisifu'
        ? resolveWeijisifuTargetId(state, helpers, event.playerId)
        : undefined;
    pushResolveTrick(helpers, {
      trickSlug: options.slug,
      trickCard: card,
      sourcePlayerId: event.playerId,
      targetId,
      chosenColor: event.chosenColor,
    });
    return;
  }

  helpers.suspendForPrompt(
    {
      kind: 'CHOOSE_COLOR',
      playerId: event.playerId,
      title: options.title,
      description: options.description,
      canPass: false,
      sourceEventId: event.id,
      allowedColors: [...ALL_COLORS],
    },
    options.handlerKey,
    { card, sourcePlayerId: event.playerId },
  );
}

/** Continuation that turns a RESPOND_COLOR into a RESOLVE_TRICK. */
function makeColorContinuation(slug: string, handlerKey: string): ContinuationHandler {
  return {
    key: handlerKey,
    handle(state, action, continuation, _frame, helpers) {
      if (action.type !== 'RESPOND_COLOR') return;
      const meta = continuation.meta ?? {};
      const card = meta.card as CardInstance | undefined;
      const sourcePlayerId =
        typeof meta.sourcePlayerId === 'string' ? meta.sourcePlayerId : action.playerId;
      if (!card) return;
      const targetId =
        slug === 'weijisifu' ? resolveWeijisifuTargetId(state, helpers, sourcePlayerId) : undefined;
      pushResolveTrick(helpers, {
        trickSlug: slug,
        trickCard: card,
        sourcePlayerId,
        targetId,
        chosenColor: action.color,
      });
    },
  };
}

const WUZHONG_COLOR_CONTINUATION = makeColorContinuation('wuzhongshengyou', WUZHONG_COLOR_HANDLER_KEY);

const WUZHONG_CARD: CardPlugin = {
  slug: 'wuzhongshengyou',
  nameCn: '无中生有',
  kind: 'trick',
  isWild: true,
  defaultTags: ['trick', 'wild', 'wild_trick', 'wuzhongshengyou', 'picks_color'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;
    playColorPickingTrick(state, event, card, helpers, {
      slug: 'wuzhongshengyou',
      handlerKey: WUZHONG_COLOR_HANDLER_KEY,
      title: '无中生有：选择基准色',
      description: '选择一种颜色，作为新的基准牌颜色。',
    });
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK' || event.trickSlug !== 'wuzhongshengyou') return;
    if (!event.chosenColor) return;
    helpers.setBaseCard(event.trickCard, event.chosenColor, true, event.sourcePlayerId);
  },
  continuations: [WUZHONG_COLOR_CONTINUATION],
};

/** Enters or extends the 决战 chain from 【危机四伏】 (+4, only 危机四伏 may follow). */
function enterOrExtendWeijisifu(
  state: EngineState,
  playerId: PlayerId,
  lastCardSlug: string,
): void {
  const challenge = state.challenge;
  if (challenge?.active) {
    challenge.penalty += 4;
    challenge.lastCardSlug = lastCardSlug;
    challenge.onlyWeijisifuAllowed = true;
    if (challenge.kind === 'duel' && challenge.duelParticipants) {
      const [first, second] = challenge.duelParticipants;
      challenge.duelResponderId = playerId === first ? second : first;
    }
    return;
  }

  state.challenge = {
    active: true,
    kind: 'jiusha_chain',
    penalty: 4,
    sourcePlayerId: playerId,
    lastCardSlug,
    onlyWeijisifuAllowed: true,
  } satisfies ChallengeState;
}

const WEIJISIFU_CANCELED_HOOK: EventHook = {
  id: 'card:weijisifu:canceled_in_challenge',
  sourceId: 'weijisifu',
  phase: 'AFTER',
  eventTypes: ['RESOLVE_TRICK'],
  priority: 5,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    if (!frame.canceled) return false;
    if (frame.event.type !== 'RESOLVE_TRICK') return false;
    if (frame.event.trickSlug !== 'weijisifu') return false;
    return state.challenge?.active === true;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'RESOLVE_TRICK') return;
    const challenge = state.challenge;
    if (!challenge?.active) return;

    const responderId = frame.event.sourcePlayerId;
    if (challenge.kind === 'duel') {
      challenge.duelResponderId = responderId;
    }
    helpers.addLog({
      type: 'trick',
      actorId: responderId,
      text: '【危机四伏】被【无懈可击】抵消，等同未打出，决战状态继续。',
      effectSource: 'weijisifu',
    });
    helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId });
  },
};

const WEIJISIFU_COLOR_CONTINUATION = makeColorContinuation(
  'weijisifu',
  WEIJISIFU_COLOR_HANDLER_KEY,
);

const WEIJISIFU_CARD: CardPlugin = {
  slug: 'weijisifu',
  nameCn: '危机四伏',
  kind: 'trick',
  isWild: true,
  defaultTags: [
    'trick',
    'wild',
    'wild_trick',
    'weijisifu',
    'starts_challenge',
    'picks_color',
  ] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;
    playColorPickingTrick(state, event, card, helpers, {
      slug: 'weijisifu',
      handlerKey: WEIJISIFU_COLOR_HANDLER_KEY,
      title: '危机四伏：选择基准色',
      description: '选择一种颜色作为基准色，并进入决战（惩罚 +4）。',
    });
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK' || event.trickSlug !== 'weijisifu') return;
    if (!event.chosenColor) return;
    helpers.setBaseCard(event.trickCard, event.chosenColor, true, event.sourcePlayerId);
    enterOrExtendWeijisifu(state, event.sourcePlayerId, 'weijisifu');
  },
  hooks: [WEIJISIFU_CANCELED_HOOK],
  continuations: [WEIJISIFU_COLOR_CONTINUATION],
};

// ---------------------------------------------------------------------------
// 闪电 (wild trick): judged at LIGHTNING_JUDGE; 雷杀 => draw 5, else pass on
// ---------------------------------------------------------------------------

const SHANDIAN_JUDGE_PRIORITY = 20;

/** Fallback face for a `hasLightning` flag set without an attached card (legacy/tests). */
function syntheticLightningCard(playerId: PlayerId): CardInstance {
  return {
    uid: `shandian:${playerId}`,
    defId: 'shandian',
    slug: 'shandian',
    nameCn: '闪电',
    baseColor: 'wild',
    kind: 'trick',
    baseTags: ['trick', 'wild', 'wild_trick', 'shandian'],
    assetPaths: { webp1x: '', webp2x: '', png2x: '' },
  };
}

const SHANDIAN_CARD: CardPlugin = {
  slug: 'shandian',
  nameCn: '闪电',
  kind: 'trick',
  isWild: true,
  defaultTags: ['trick', 'wild', 'wild_trick', 'shandian'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;
    const player = helpers.getPlayer(event.playerId);
    (player.lightningCards ??= []).push(card);
    player.hasLightning = true;
    applyNonColorWildBasePolicy(state, card, event.playerId, helpers);
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK' || event.trickSlug !== 'shandian') return;
    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: event.targetId ?? event.sourcePlayerId,
      count: 5,
      cause: 'lightning',
      sourcePlayerId: event.sourcePlayerId,
      sourceCardSlug: 'shandian',
      sourceCard: event.trickCard,
    });
  },
};

export const LIGHTNING_JUDGE_HOOK: EventHook = {
  id: 'card:shandian:judge',
  sourceId: 'shandian',
  phase: 'APPLY',
  eventTypes: ['LIGHTNING_JUDGE'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'LIGHTNING_JUDGE') return false;
    const event = frame.event as LightningJudgeEvent;
    const player = helpers.getPlayer(event.playerId);
    const attached = (player.lightningCards?.length ?? 0) > 0;
    return (player.hasLightning || attached) && !player.hasLeftGame;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'LIGHTNING_JUDGE') return;
    const event = frame.event as LightningJudgeEvent;
    const player = helpers.getPlayer(event.playerId);

    // Draw the judgment card BEFORE detaching 闪电 from the player. When the deck
    // and the discard pile are both empty there is nothing to judge with: keep
    // the 闪电 attached instead of silently losing the card.
    const [revealed] = helpers.drawRawCards(1);
    if (!revealed) {
      player.hasLightning = (player.lightningCards?.length ?? 0) > 0;
      helpers.addLog({
        type: 'system',
        actorId: player.id,
        text: `牌堆已空，无法判定【闪电】，【闪电】保留在 ${player.name} 的判定区。`,
      });
      return;
    }

    // Multiple 闪电 may sit on the same player; judge them one at a time.
    const lightningCard =
      player.lightningCards && player.lightningCards.length > 0
        ? player.lightningCards.shift()
        : undefined;
    const judgedCard = lightningCard ?? syntheticLightningCard(player.id);
    player.hasLightning = (player.lightningCards?.length ?? 0) > 0;

    // 供郭嘉【天妒】等监听展示牌堆顶的技能读取闪电判定牌
    frame.locals.revealedCard = revealed;
    helpers.discardCard(revealed);

    if (isThunderCard(revealed)) {
      // Push the next 闪电 judgment FIRST: the stack is LIFO, so this 闪电's
      // RESOLVE_TRICK (draw 5 + 无懈可击/奸雄) resolves before the 2nd judgment.
      if ((player.lightningCards?.length ?? 0) > 0) {
        helpers.pushEvent({ type: 'LIGHTNING_JUDGE', playerId: player.id });
      }
      helpers.discardCard(judgedCard);
      pushResolveTrick(helpers, {
        trickSlug: 'shandian',
        trickCard: judgedCard,
        sourcePlayerId: player.id,
        targetId: player.id,
      });
      return;
    }

    const nextId = helpers.getNextPlayerId(player.id, 1);
    if (nextId === player.id) {
      // Only one active player left: keep the 闪电 attached and do NOT re-queue
      // the judgment, otherwise the turn would recurse forever.
      (player.lightningCards ??= []).push(judgedCard);
      player.hasLightning = true;
      helpers.addLog({
        type: 'system',
        actorId: player.id,
        text: `仅剩 ${player.name} 一名在场角色，【闪电】保留在其判定区。`,
      });
      return;
    }

    const nextPlayer = helpers.getPlayer(nextId);
    (nextPlayer.lightningCards ??= []).push(judgedCard);
    nextPlayer.hasLightning = true;

    // A second 闪电 on this player judges right after the first one.
    if ((player.lightningCards?.length ?? 0) > 0) {
      helpers.pushEvent({ type: 'LIGHTNING_JUDGE', playerId: player.id });
    }
  },
};

// ---------------------------------------------------------------------------
// 无懈可击 (wild trick): only playable as a response to a resolving trick
// ---------------------------------------------------------------------------

function initialWuxieCandidates(
  state: EngineState,
  event: ResolveTrickEvent,
  helpers: EngineHelpers,
): PlayerId[] {
  const affected = event.targetId ?? event.sourcePlayerId;
  if (state.policy.wuxieScope === 'trick_affecting_self') return [affected];

  const ordered: PlayerId[] = [affected];
  const seen = new Set<PlayerId>([affected]);
  let next = helpers.getNextPlayerId(affected);
  for (let i = 0; i < state.players.length + 1; i += 1) {
    if (seen.has(next)) break;
    seen.add(next);
    if (!helpers.getPlayer(next).hasLeftGame) ordered.push(next);
    next = helpers.getNextPlayerId(next);
  }
  return ordered;
}

/** After a wuxie, the opposite camp gets the chance to counter-wuxie. */
function counterWuxieCandidates(
  state: EngineState,
  event: ResolveTrickEvent,
  lastResponderId: PlayerId,
  helpers: EngineHelpers,
): PlayerId[] {
  const affected = event.targetId ?? event.sourcePlayerId;
  const opposite =
    lastResponderId === event.sourcePlayerId ? affected : event.sourcePlayerId;
  const candidates: PlayerId[] = [];
  if (opposite !== lastResponderId) candidates.push(opposite);

  if (state.policy.wuxieScope === 'any_trick_cast') {
    for (const player of helpers.getActivePlayers()) {
      if (player.id === lastResponderId) continue;
      if (candidates.includes(player.id)) continue;
      candidates.push(player.id);
    }
  }
  return candidates;
}

function suspendWuxiePrompt(
  helpers: EngineHelpers,
  event: ResolveTrickEvent,
  responderId: PlayerId,
  wuxieCount: number,
  askedIds: PlayerId[] = [responderId],
): void {
  helpers.suspendForPrompt(
    {
      kind: 'RESPOND_WUXIE',
      playerId: responderId,
      title: '无懈可击',
      description: `是否对【${event.trickCard.nameCn}】使用【无懈可击】？`,
      canPass: true,
      sourceEventId: event.id,
      targetTrickName: event.trickCard.nameCn,
      targetPlayerId: event.targetId ?? event.sourcePlayerId,
      isCurrentlyCanceled: wuxieCount % 2 === 1,
      wuxieCardUids: findWuxieUids(helpers, responderId),
    },
    WUXIE_RESPONSE_HANDLER_KEY,
    {
      eventId: event.id,
      wuxieCount,
      responderId,
      askedIds,
      sourcePlayerId: event.sourcePlayerId,
      targetId: event.targetId,
    },
  );
}

const WUXIE_CANCELS_TRICK_RULE_ID = 'interact:wuxie:cancels_trick';

export const WUXIE_RESPONSE_HOOK: EventHook = {
  id: 'card:wuxiekeji:respond',
  sourceId: 'wuxiekeji',
  phase: 'RESPONSE',
  eventTypes: ['RESOLVE_TRICK'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'RESOLVE_TRICK') return false;
    if (!helpers.isRuleEnabled(WUXIE_CANCELS_TRICK_RULE_ID)) return false;
    const event = frame.event as ResolveTrickEvent;
    if ((event.wuxieCount ?? 0) > 0) return false;

    const candidates = initialWuxieCandidates(state, event, helpers);
    return candidates.some((playerId) => findWuxieUids(helpers, playerId).length > 0);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'RESOLVE_TRICK') return;
    const event = frame.event as ResolveTrickEvent;

    const responder = initialWuxieCandidates(state, event, helpers).find(
      (playerId) => findWuxieUids(helpers, playerId).length > 0,
    );
    if (!responder) return;

    suspendWuxiePrompt(helpers, event, responder, event.wuxieCount ?? 0, [responder]);
  },
};

const WUXIE_CONTINUATION: ContinuationHandler = {
  key: WUXIE_RESPONSE_HANDLER_KEY,
  handle(state, action, continuation, frame, helpers) {
    const meta = continuation.meta ?? {};
    const wuxieCount = typeof meta.wuxieCount === 'number' ? meta.wuxieCount : 0;
    const eventId = typeof meta.eventId === 'string' ? meta.eventId : undefined;
    const responderId =
      typeof meta.responderId === 'string' ? meta.responderId : action.playerId;
    const askedIds = Array.isArray(meta.askedIds)
      ? meta.askedIds.filter((id): id is PlayerId => typeof id === 'string')
      : [responderId];

    const targetFrame =
      frame ??
      (eventId
        ? state.stack.find((candidate) => candidate.event.id === eventId)
        : state.stack[state.stack.length - 1]);
    if (!targetFrame || targetFrame.event.type !== 'RESOLVE_TRICK') return;
    const event = targetFrame.event as ResolveTrickEvent;

    const uid =
      action.type === 'PLAY_CARD'
        ? action.cardUid
        : action.type === 'RESPOND_CARDS'
          ? action.cardUids[0]
          : undefined;

    if (!uid) {
      // 当前玩家放弃无懈，继续按顺序询问本轮其余持有【无懈可击】的候选玩家
      const pool =
        wuxieCount === 0
          ? initialWuxieCandidates(state, event, helpers)
          : counterWuxieCandidates(state, event, responderId, helpers);
      const nextResponder = pool.find(
        (playerId) => !askedIds.includes(playerId) && findWuxieUids(helpers, playerId).length > 0,
      );
      if (nextResponder) {
        suspendWuxiePrompt(helpers, event, nextResponder, wuxieCount, [...askedIds, nextResponder]);
      }
      return;
    }

    const responder = helpers.getPlayer(responderId);
    const cardIdx = responder.hand.findIndex((held) => held.uid === uid);
    const card = cardIdx >= 0 ? responder.hand[cardIdx] : undefined;
    if (!card || !isWuxieView(helpers, responderId, card)) return;

    responder.hand.splice(cardIdx, 1);
    helpers.discardCard(card);
    settleResponseHandAfterPlay(state, helpers, responderId, card);

    const nextCount = wuxieCount + 1;
    event.wuxieCount = nextCount;
    targetFrame.canceled = nextCount % 2 === 1;
    targetFrame.cancelReason = targetFrame.canceled ? 'wuxiekeji' : undefined;

    if (!state.policy.wuxieCanCounterWuxie) return;

    const counter = counterWuxieCandidates(state, event, responderId, helpers).find(
      (playerId) => findWuxieUids(helpers, playerId).length > 0,
    );
    if (!counter) return;

    suspendWuxiePrompt(helpers, event, counter, nextCount, [counter]);
  },
};

const WUXIEKEJI_CARD: CardPlugin = {
  slug: 'wuxiekeji',
  nameCn: '无懈可击',
  kind: 'trick',
  isWild: true,
  defaultTags: ['trick', 'wild', 'wild_trick', 'wuxiekeji'] satisfies CardTag[],
  canPlay(): boolean {
    // 无懈可击 is a response-only card; it is never played from a turn action.
    return false;
  },
  onPlay() {
    // Resolution is driven entirely by WUXIE_RESPONSE_HOOK + continuation.
  },
  continuations: [WUXIE_CONTINUATION],
};

// ---------------------------------------------------------------------------
// 偷梁换柱 (wild trick): swap hands with a player whose hand size is within 6
// ---------------------------------------------------------------------------

function touliangEligibleTargets(
  state: EngineState,
  playerId: PlayerId,
  helpers: EngineHelpers,
  handSize = helpers.getPlayer(playerId).hand.length,
): PlayerId[] {
  return state.players
    .filter((player) => player.id !== playerId && !player.hasLeftGame)
    .filter((player) => Math.abs(player.hand.length - handSize) <= 6)
    .map((player) => player.id);
}

const TOULIANG_TARGET_CONTINUATION: ContinuationHandler = {
  key: TOULIANG_TARGET_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;
    const meta = continuation.meta ?? {};
    const card = meta.card as CardInstance | undefined;
    const sourcePlayerId =
      typeof meta.sourcePlayerId === 'string' ? meta.sourcePlayerId : action.playerId;
    const eligible = Array.isArray(meta.eligibleIds)
      ? meta.eligibleIds.filter((id): id is string => typeof id === 'string')
      : [];
    const targetId = action.targetIds[0];
    if (!card || !targetId || !eligible.includes(targetId)) return;

    pushResolveTrick(helpers, {
      trickSlug: 'toulianghuanzhu',
      trickCard: card,
      sourcePlayerId,
      targetId,
    });
  },
};

const TOULIANG_CARD: CardPlugin = {
  slug: 'toulianghuanzhu',
  nameCn: '偷梁换柱',
  kind: 'trick',
  isWild: true,
  defaultTags: [
    'trick',
    'wild',
    'wild_trick',
    'toulianghuanzhu',
    'affects_hand',
  ] satisfies CardTag[],
  canPlay(state: EngineState, playerId: PlayerId, _view, helpers: EngineHelpers): boolean {
    // The card itself leaves the hand before resolution, so compare post-play counts.
    const postPlayHandSize = Math.max(0, helpers.getPlayer(playerId).hand.length - 1);
    return touliangEligibleTargets(state, playerId, helpers, postPlayHandSize).length > 0;
  },
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;

    applyNonColorWildBasePolicy(state, card, event.playerId, helpers);

    const eligible = touliangEligibleTargets(state, event.playerId, helpers);
    const explicitTarget = event.targetIds?.[0];
    if (explicitTarget) {
      if (!eligible.includes(explicitTarget)) return;
      pushResolveTrick(helpers, {
        trickSlug: 'toulianghuanzhu',
        trickCard: card,
        sourcePlayerId: event.playerId,
        targetId: explicitTarget,
      });
      return;
    }

    if (eligible.length === 0) return;

    helpers.suspendForPrompt(
      {
        kind: 'CHOOSE_TARGET',
        playerId: event.playerId,
        title: '偷梁换柱：选择目标',
        description: '选择一名手牌数相差不超过 6 张的角色，与其交换手牌。',
        canPass: false,
        sourceEventId: event.id,
        eligiblePlayerIds: eligible,
        minCount: 1,
        maxCount: 1,
      },
      TOULIANG_TARGET_HANDLER_KEY,
      { card, sourcePlayerId: event.playerId, eligibleIds: eligible },
    );
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK' || event.trickSlug !== 'toulianghuanzhu') return;
    const targetId = event.targetId;
    if (!targetId) return;

    const source = helpers.getPlayer(event.sourcePlayerId);
    const target = helpers.getPlayer(targetId);
    if (target.hasLeftGame) return;

    const sourceUids = source.hand.map((card) => card.uid);
    const targetUids = target.hand.map((card) => card.uid);

    if (sourceUids.length > 0) {
      helpers.pushEvent({
        type: 'TRANSFER_CARDS',
        fromPlayerId: source.id,
        toPlayerId: target.id,
        cardUids: sourceUids,
        cause: 'swap',
        sourcePlayerId: event.sourcePlayerId,
      });
    }
    if (targetUids.length > 0) {
      helpers.pushEvent({
        type: 'TRANSFER_CARDS',
        fromPlayerId: target.id,
        toPlayerId: source.id,
        cardUids: targetUids,
        cause: 'swap',
        sourcePlayerId: event.sourcePlayerId,
      });
    }
  },
  continuations: [TOULIANG_TARGET_CONTINUATION],
};

// ---------------------------------------------------------------------------
// 南蛮入侵 (wild trick): every other player answers a chosen-colour 杀 or draws 1
// ---------------------------------------------------------------------------

function startNanman(
  state: EngineState,
  helpers: EngineHelpers,
  card: CardInstance,
  sourcePlayerId: PlayerId,
  chosenColor: MonoColor,
): void {
  helpers.setBaseCard(card, chosenColor, true, sourcePlayerId);

  // Push in reverse turn order so the next seat resolves first (LIFO stack).
  const order = playersInTurnOrderFrom(state, helpers, sourcePlayerId);
  for (const targetId of [...order].reverse()) {
    pushResolveTrick(helpers, {
      trickSlug: 'nanmanruqin',
      trickCard: card,
      sourcePlayerId,
      targetId,
      chosenColor,
    });
  }
}

const NANMAN_COLOR_CONTINUATION: ContinuationHandler = {
  key: NANMAN_COLOR_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_COLOR') return;
    const meta = continuation.meta ?? {};
    const card = meta.card as CardInstance | undefined;
    const sourcePlayerId =
      typeof meta.sourcePlayerId === 'string' ? meta.sourcePlayerId : action.playerId;
    if (!card) return;
    startNanman(state, helpers, card, sourcePlayerId, action.color);
  },
};

function nanmanPlayableShaUids(helpers: EngineHelpers, targetId: PlayerId, color: MonoColor): CardUid[] {
  return helpers
    .getPlayer(targetId)
    .hand.filter((card) => {
      const view = helpers.queryCardView(targetId, card);
      if (!isShaView(view)) return false;
      return view.color === color || view.color === 'wild';
    })
    .map((card) => card.uid);
}

/** 南蛮入侵 response is mandatory whenever a matching 【杀】 is held. */
function suspendNanmanResponse(
  helpers: EngineHelpers,
  event: ResolveTrickEvent | undefined,
  targetId: PlayerId,
  color: MonoColor,
  options: {
    reopened?: boolean;
    sourceEventId?: string;
    sourcePlayerId?: PlayerId;
    frameId?: string;
  } = {},
): void {
  const playableShaUids = nanmanPlayableShaUids(helpers, targetId, color);
  const sourceEventId = options.sourceEventId ?? event?.id;
  const sourcePlayerId = options.sourcePlayerId ?? event?.sourcePlayerId ?? targetId;
  helpers.suspendForPrompt(
    {
      kind: 'RESPOND_NANMAN',
      playerId: targetId,
      title: '南蛮入侵',
      description: `打出一张${COLOR_CN[color]}色【杀】，否则摸 1 张牌。`,
      canPass: playableShaUids.length === 0,
      sourceEventId,
      requiredColor: color,
      playableShaUids,
      activatableSkills: [],
    },
    NANMAN_RESPONSE_HANDLER_KEY,
    {
      targetId,
      requiredColor: color,
      sourcePlayerId,
      sourceEventId,
      reopened: options.reopened === true,
    },
    options.frameId,
  );
}

const NANMAN_RESPONSE_CONTINUATION: ContinuationHandler = {
  key: NANMAN_RESPONSE_HANDLER_KEY,
  handle(state, action, continuation, frame, helpers) {
    const meta = continuation.meta ?? {};
    const targetId = typeof meta.targetId === 'string' ? meta.targetId : action.playerId;
    const requiredColor = meta.requiredColor as MonoColor | undefined;
    const sourcePlayerId =
      typeof meta.sourcePlayerId === 'string' ? meta.sourcePlayerId : targetId;
    const carriedSourceEventId =
      typeof meta.sourceEventId === 'string' ? meta.sourceEventId : undefined;

    const currentEvent =
      frame && frame.event.type === 'RESOLVE_TRICK' ? (frame.event as ResolveTrickEvent) : undefined;

    /**
     * Re-suspend the 南蛮入侵 response. Uses the live 雷杀/南蛮 frame when still on
     * the stack, otherwise falls back to the ids carried in the continuation meta
     * so re-prompting never silently fails.
     */
    const reask = (): void => {
      if (requiredColor === undefined) return;
      suspendNanmanResponse(helpers, currentEvent, targetId, requiredColor, {
        reopened: true,
        sourceEventId: currentEvent?.id ?? carriedSourceEventId,
        sourcePlayerId: currentEvent?.sourcePlayerId ?? sourcePlayerId,
        frameId: frame?.frameId,
      });
    };

    const stillEligible =
      requiredColor !== undefined ? nanmanPlayableShaUids(helpers, targetId, requiredColor) : [];

    const chosenUid =
      action.type === 'PLAY_CARD'
        ? action.cardUid
        : action.type === 'RESPOND_CARDS'
          ? action.cardUids[0]
          : undefined;

    if (chosenUid !== undefined) {
      const player = helpers.getPlayer(targetId);
      const cardIdx = player.hand.findIndex((held) => held.uid === chosenUid);
      const card = cardIdx >= 0 ? player.hand[cardIdx] : undefined;
      const view = card ? helpers.queryCardView(targetId, card) : undefined;
      const legal =
        card !== undefined &&
        view !== undefined &&
        isShaView(view) &&
        (requiredColor === undefined || view.color === requiredColor || view.color === 'wild');

      if (!legal) {
        // Bogus / wrong-color / non-【杀】 card: never a free skip. Re-ask instead
        // (the refreshed prompt lets the player pass only when nothing legal is held).
        reask();
        return;
      }

      player.hand.splice(cardIdx, 1);
      helpers.discardCard(card);
      settleResponseHandAfterPlay(state, helpers, targetId, card);
      return;
    }

    if (stillEligible.length > 0) {
      // Holding an eligible 【杀】: PASS or an empty RESPOND_CARDS cannot skip it.
      reask();
      return;
    }

    if (action.type !== 'PASS') {
      // e.g. empty RESPOND_CARDS while no 【杀】 is held: only PASS may draw.
      reask();
      return;
    }

    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: targetId,
      count: 1,
      cause: 'nanman',
      sourcePlayerId,
      sourceCardSlug: 'nanmanruqin',
    });
  },
};

const NANMAN_CARD: CardPlugin = {
  slug: 'nanmanruqin',
  nameCn: '南蛮入侵',
  kind: 'trick',
  isWild: true,
  defaultTags: ['trick', 'wild', 'wild_trick', 'nanmanruqin', 'picks_color'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;

    if (event.chosenColor) {
      startNanman(state, helpers, card, event.playerId, event.chosenColor);
      return;
    }

    helpers.suspendForPrompt(
      {
        kind: 'CHOOSE_COLOR',
        playerId: event.playerId,
        title: '南蛮入侵：选择颜色',
        description: '选择一种颜色；其他角色需打出该颜色的【杀】，否则摸 1 张牌。',
        canPass: false,
        sourceEventId: event.id,
        allowedColors: [...ALL_COLORS],
      },
      NANMAN_COLOR_HANDLER_KEY,
      { card, sourcePlayerId: event.playerId },
    );
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK' || event.trickSlug !== 'nanmanruqin') return;
    const targetId = event.targetId;
    const color = event.chosenColor;
    if (!targetId || !color) return;

    const target = helpers.getPlayer(targetId);
    if (target.hasLeftGame) return;

    suspendNanmanResponse(helpers, event, targetId, color, { frameId: frame.frameId });
  },
  continuations: [NANMAN_COLOR_CONTINUATION, NANMAN_RESPONSE_CONTINUATION],
};

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export const WILD_CARDS: CardPlugin[] = [
  SHAN_CARD,
  WUZHONG_CARD,
  WEIJISIFU_CARD,
  SHANDIAN_CARD,
  WUXIEKEJI_CARD,
  TOULIANG_CARD,
  NANMAN_CARD,
];
