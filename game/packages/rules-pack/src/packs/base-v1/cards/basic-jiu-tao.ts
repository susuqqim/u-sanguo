import type { CardInstance, CardTag, ChooseCardsPrompt, MonoColor, PlayerId } from '@u3k/protocol';
import type { GameEvent } from '@u3k/engine';
import { materializeAsSlugBaseCard } from '@u3k/engine';
import type {
  CardPlugin,
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  ResolutionFrame,
} from '../../../types.js';

import { isShaView, pickPlayedCard, resolveEffectiveColor, settleResponseHandAfterPlay } from './basic-sha.js';

const JIU_FOLLOWUP_HANDLER_KEY = 'card:jiu:followup';
const TAO_DISCARD_HANDLER_KEY = 'card:tao:discard';

/**
 * `Omit<PendingPrompt, 'id'>` / `Omit<GameEvent, 'id'>` are non-distributive in
 * the engine contract, so concrete prompt/event payloads are typed here first
 * and widened at the helper boundary.
 */
type ChooseCardsPayload = Omit<ChooseCardsPrompt, 'id'>;
type DiscardCardsPayload = Omit<Extract<GameEvent, { type: 'DISCARD_CARDS' }>, 'id'>;

function suspendChooseCards(
  helpers: EngineHelpers,
  prompt: ChooseCardsPayload,
  handlerKey: string,
  meta: Record<string, unknown>,
): void {
  helpers.suspendForPrompt(prompt, handlerKey, meta);
}

function pushDiscardCards(helpers: EngineHelpers, payload: DiscardCardsPayload): void {
  helpers.pushEvent(payload);
}

/**
 * Enters the 决战 state from a 酒杀-ish play, or extends the running 酒杀 chain.
 * A running 决斗 keeps its `duel` kind: the penalty grows by 2 and the turn to
 * respond passes to the other duel participant.
 */
function enterOrExtendJiusha(
  state: EngineState,
  playerId: PlayerId,
  lastCardSlug: string,
  penaltyAdd: number,
): void {
  const challenge = state.challenge;
  if (challenge?.active && challenge.kind === 'duel') {
    challenge.penalty += penaltyAdd;
    challenge.lastCardSlug = lastCardSlug;
    challenge.onlyWeijisifuAllowed = false;
    const participants = challenge.duelParticipants;
    if (participants) {
      const [first, second] = participants;
      challenge.duelResponderId = playerId === first ? second : first;
    }
    return;
  }

  const basePenalty = challenge?.active && challenge.kind === 'jiusha_chain' ? challenge.penalty : 0;
  state.challenge = {
    active: true,
    kind: 'jiusha_chain',
    penalty: basePenalty + penaltyAdd,
    sourcePlayerId: playerId,
    lastCardSlug,
    onlyWeijisifuAllowed: false,
  };
}

/** Sets the played card as the base card and applies the 酒杀 resolution. */
function applyJiuSha(
  state: EngineState,
  helpers: EngineHelpers,
  playerId: PlayerId,
  card: CardInstance,
  color: MonoColor | null,
  lastCardSlug: string,
): void {
  const baseCard = materializeAsSlugBaseCard(card, 'jiu_sha', color);
  helpers.setBaseCard(baseCard, color, true, playerId);
  state.baseCard.effectiveSlug = 'jiu_sha';
  if (baseCard.element) state.turnState.lastPlayedShaElement = baseCard.element;
  state.turnState.lastPlayedCardSlug = lastCardSlug;
  enterOrExtendJiusha(state, playerId, lastCardSlug, 2);
}

function viewColor(helpers: EngineHelpers, playerId: PlayerId, card: CardInstance): MonoColor | null {
  const color = helpers.queryCardView(playerId, card).color;
  return color === 'wild' ? null : color;
}

/** 【酒】 can be followed by a same-colour 【杀】; 武圣 relaxes the colour requirement. */
function findFollowUpShaCandidates(
  helpers: EngineHelpers,
  playerId: PlayerId,
  jiuColor: MonoColor | null,
  playedUid: string,
): CardInstance[] {
  if (jiuColor === null) return [];
  const player = helpers.getPlayer(playerId);
  const anyColor = helpers.hasActiveSkill(playerId, 'guanyu.wusheng') || player.turnFlags.wushengAnyColor === true;
  return player.hand.filter((card) => {
    if (card.uid === playedUid) return false;
    const view = helpers.queryCardView(playerId, card);
    if (!isShaView(view)) return false;
    return anyColor || view.color === jiuColor;
  });
}

const JIU_FOLLOWUP_CONTINUATION: ContinuationHandler = {
  key: JIU_FOLLOWUP_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS' || action.cardUids.length === 0) return;

    const meta = continuation.meta ?? {};
    const playerId = typeof meta.playerId === 'string' ? meta.playerId : state.currentPlayerId;
    const uid = action.cardUids[0];
    if (!uid) return;

    const metaColor = meta.jiuColor;
    const jiuColor: MonoColor | null =
      metaColor === 'red' || metaColor === 'yellow' || metaColor === 'blue' || metaColor === 'green'
        ? metaColor
        : null;

    const player = helpers.getPlayer(playerId);
    const shaIdx = player.hand.findIndex((card) => card.uid === uid);
    if (shaIdx < 0) return;
    const sha = player.hand[shaIdx];
    if (!sha) return;

    const view = helpers.queryCardView(playerId, sha);
    if (!isShaView(view)) return;

    const wusheng =
      player.turnFlags.wushengAnyColor === true || helpers.hasActiveSkill(playerId, 'guanyu.wusheng');
    if (!(wusheng || view.color === 'wild' || (jiuColor !== null && view.color === jiuColor))) {
      return;
    }

    const color = view.color === 'wild' ? null : view.color;
    // The 杀 leaves the hand before it hits the discard pile so the empty-hand
    // state and the 无双 flags are computed on the post-play hand.
    player.hand.splice(shaIdx, 1);
    helpers.discardCard(sha);

    applyJiuSha(state, helpers, playerId, sha, color, 'jiu_sha');
    settleResponseHandAfterPlay(state, helpers, playerId, sha);
  },
};

/** 【酒】: single play may chain into a 杀; 酒+杀 combos resolve as 酒杀. */
const JIU_CARD: CardPlugin = {
  slug: 'jiu',
  nameCn: '酒',
  kind: 'basic',
  isWild: false,
  defaultTags: ['basic', 'mono', 'jiu'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const played = pickPlayedCard(event);
    if (!played) return;

    const playerId = event.playerId;
    const isCombo = event.asSlug === 'jiu_sha' || event.cardUids.length >= 2;

    if (isCombo) {
      // 酒 + 杀 (or an explicit asSlug combo) resolves exactly like a 酒杀.
      applyJiuSha(state, helpers, playerId, played, resolveEffectiveColor(event, played), 'jiu_sha');
      return;
    }

    const jiuColor = resolveEffectiveColor(event, played);
    helpers.setBaseCard(materializeAsSlugBaseCard(played, event.asSlug, jiuColor), jiuColor, true, playerId);
    state.baseCard.effectiveSlug = event.asSlug;
    state.turnState.lastPlayedCardSlug = event.asSlug;

    const eligible = findFollowUpShaCandidates(helpers, playerId, jiuColor, played.uid);
    if (eligible.length === 0) return;

    suspendChooseCards(
      helpers,
      {
        kind: 'CHOOSE_CARDS',
        playerId,
        title: '酒：追加【杀】',
        description: '可以再打出一张同色【杀】，视同【酒杀】。',
        canPass: true,
        sourceEventId: event.id,
        eligibleCardUids: eligible.map((card) => card.uid),
        minCount: 0,
        maxCount: 1,
        purpose: 'jiu_followup_sha',
      },
      JIU_FOLLOWUP_HANDLER_KEY,
      { playerId, jiuColor, jiuUid: played.uid },
    );
  },
  continuations: [JIU_FOLLOWUP_CONTINUATION],
};

/** 【酒杀】: base card + 决战“惩罚” +2 (extending an existing chain). */
const JIU_SHA_CARD: CardPlugin = {
  slug: 'jiu_sha',
  nameCn: '酒杀',
  kind: 'basic',
  isWild: false,
  defaultTags: ['basic', 'mono', 'jiu_sha', 'starts_challenge'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const played = pickPlayedCard(event);
    if (!played) return;
    applyJiuSha(state, helpers, event.playerId, played, resolveEffectiveColor(event, played), 'jiu_sha');
  },
};

const TAO_DISCARD_CONTINUATION: ContinuationHandler = {
  key: TAO_DISCARD_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS' || action.cardUids.length === 0) return;

    const meta = continuation.meta ?? {};
    const playerId = typeof meta.playerId === 'string' ? meta.playerId : state.currentPlayerId;
    const eligible = Array.isArray(meta.eligibleUids)
      ? meta.eligibleUids.filter((uid): uid is string => typeof uid === 'string')
      : [];
    const cardUids = eligible.length > 0
      ? action.cardUids.filter((uid) => eligible.includes(uid))
      : [...action.cardUids];
    if (cardUids.length === 0) return;

    pushDiscardCards(helpers, {
      type: 'DISCARD_CARDS',
      playerId,
      cardUids,
      cause: 'tao',
      sourcePlayerId: playerId,
    });
  },
};

/** 【桃】: base card, then optionally discard any number of same-colour cards. */
const TAO_CARD: CardPlugin = {
  slug: 'tao',
  nameCn: '桃',
  kind: 'basic',
  isWild: false,
  defaultTags: ['basic', 'mono', 'tao'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const played = pickPlayedCard(event);
    if (!played) return;

    const playerId = event.playerId;
    const taoColor = resolveEffectiveColor(event, played);
    helpers.setBaseCard(materializeAsSlugBaseCard(played, event.asSlug, taoColor), taoColor, true, playerId);
    state.baseCard.effectiveSlug = event.asSlug;
    state.turnState.lastPlayedCardSlug = event.asSlug;

    if (taoColor === null) return;
    const player = helpers.getPlayer(playerId);
    const eligible = player.hand.filter((card) => {
      if (card.uid === played.uid) return false;
      return viewColor(helpers, playerId, card) === taoColor;
    });
    if (eligible.length === 0) return;

    suspendChooseCards(
      helpers,
      {
        kind: 'CHOOSE_CARDS',
        playerId,
        title: '桃：弃置同色牌',
        description: '可以弃置任意数量的同色牌。',
        canPass: true,
        sourceEventId: event.id,
        eligibleCardUids: eligible.map((card) => card.uid),
        minCount: 0,
        maxCount: eligible.length,
        purpose: 'tao_discard',
      },
      TAO_DISCARD_HANDLER_KEY,
      { playerId, eligibleUids: eligible.map((card) => card.uid) },
    );
  },
  continuations: [TAO_DISCARD_CONTINUATION],
};

export const BASIC_JIU_TAO_CARDS: CardPlugin[] = [JIU_CARD, JIU_SHA_CARD, TAO_CARD];
