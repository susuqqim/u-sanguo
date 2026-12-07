import type { CardInstance, PlayerId } from '@u3k/protocol';
import { playerHasActiveSkill } from '@u3k/engine';
import type {
  CardViewModifier,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const QINGGUO_SKILL_ID = 'zhenji.qingguo';
const LUOSHEN_SKILL_ID = 'zhenji.luoshen';
const QINGGUO_RULE_ID = 'interact:zhenji.qingguo:thunder_sha_as_shan';

/** Hard safety valve so an endlessly recycling deck can never hang 洛神. */
const LUOSHEN_MAX_REVEALS = 30;
const LUOSHEN_REVEAL_COUNTER_KEY = 'luoshenRevealCount';

type PlayCardEvent = Extract<ResolutionFrame['event'], { type: 'PLAY_CARD' }>;
type RevealTopDeckEvent = Extract<ResolutionFrame['event'], { type: 'REVEAL_TOP_DECK' }>;

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

function playedCard(event: PlayCardEvent): CardInstance | undefined {
  return event.cards[event.cards.length - 1];
}

/** The played face is 雷杀 either by printed slug or by an explicit 【闪】 alias. */
function isQingguoPlay(event: PlayCardEvent): boolean {
  // 排除【酒】+【雷杀】组合酒杀，避免把进攻酒杀误劫持为【闪】
  if (event.asSlug === 'jiu_sha' || event.cardUids.length >= 2) return false;
  if (event.asSlug === 'shan' || event.asSlug === 'thunder_sha') return true;
  if (event.effectiveView?.slug === 'thunder_sha') return true;
  if (event.effectiveView?.asSlugs?.includes('thunder_sha')) return true;
  return playedCard(event)?.slug === 'thunder_sha';
}

/**
 * Whether the played 雷杀 already matches the current base card by colour or
 * content. When it does, the player is answering with the printed face and must
 * not be turned into 【闪】; when it does not (only legal because the base card
 * calls for a 杀), 倾国 converts it into a dodge.
 */
function thunderShaMatchesBaseCard(state: EngineState, event: PlayCardEvent): boolean {
  const base = state.baseCard;
  const baseCard = base.card;
  if (!baseCard) return true;

  const view = event.effectiveView;
  const card = playedCard(event);
  const color = view?.color ?? card?.baseColor ?? 'wild';
  const baseColor =
    base.effectiveColor ?? (baseCard.baseColor === 'wild' ? null : baseCard.baseColor);
  const colorMatches = color === 'wild' || (baseColor !== null && color === baseColor);

  const contentMatches =
    base.matchContent &&
    (view?.slug === baseCard.slug ||
      (view?.asSlugs.includes(baseCard.slug) ?? false) ||
      base.effectiveSlug === 'thunder_sha' ||
      card?.slug === baseCard.slug);

  return colorMatches || contentMatches;
}

// ---------------------------------------------------------------------------
// 倾国：你的【雷杀】可以当作【闪】
// ---------------------------------------------------------------------------

/**
 * L2 as-card modifier: while Zhenji owns the active skill, every 【雷杀】 view
 * also counts as 【闪】 for play matching and response checks.
 */
const QINGGUO_AS_SHAN_MODIFIER: CardViewModifier = {
  id: 'skill:zhenji.qingguo:thunder_sha_as_shan',
  sourceId: QINGGUO_SKILL_ID,
  layer: 'L2_AS_CARD',
  priority: 20,
  interactionRuleId: QINGGUO_RULE_ID,
  appliesTo(state: EngineState, ownerId: PlayerId, view): boolean {
    return view.slug === 'thunder_sha' && playerHasActiveSkill(state, ownerId, QINGGUO_SKILL_ID);
  },
  transform(_state: EngineState, _ownerId: PlayerId, view) {
    return {
      ...view,
      asSlugs: [...view.asSlugs, 'shan'],
      tags: [...view.tags, 'shan'],
    };
  },
};

/**
 * BEFORE hook: a 雷杀 played by Zhenji resolves as 【闪】 (`asSlug = 'shan'`) --
 * inside a challenge/duel, and on a normal turn whenever it is only legal as a
 * dodge (explicitly played as 【闪】, or it matches neither the base card's
 * colour nor its content).
 */
const QINGGUO_DODGE_HOOK: EventHook = {
  id: 'skill:zhenji.qingguo:thunder_sha_as_shan',
  sourceId: QINGGUO_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['PLAY_CARD'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return false;
    if (!helpers.isRuleEnabled(QINGGUO_RULE_ID)) return false;
    if (!playerHasActiveSkill(state, event.playerId, QINGGUO_SKILL_ID)) return false;
    if (!isQingguoPlay(event)) return false;

    // Explicitly played as 【闪】: always a dodge.
    if (event.asSlug === 'shan') return true;

    if (state.challenge?.active === true) return true;

    // Normal turn: only legal because the base card calls for a 杀 -> 【闪】.
    return !thunderShaMatchesBaseCard(state, event);
  },
  run(state: EngineState, frame: ResolutionFrame, _helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    event.asSlug = 'shan';

    // `handleRespondChallenge` has already advanced a duel responder before the
    // play resolves, and 闪's own continuation advances once more. Reset to the
    // player here so that 闪's advance lands on the opponent, not on Zhenji again.
    const challenge = state.challenge;
    if (challenge?.active === true && challenge.kind === 'duel') {
      challenge.duelResponderId = event.playerId;
    }
  },
};

const QINGGUO_SKILL: SkillPlugin = {
  id: QINGGUO_SKILL_ID,
  generalSlug: 'zhenji',
  name: '倾国',
  type: 'normal',
  desc: '你的【雷杀】可以当作【闪】。',
  cardModifiers: [QINGGUO_AS_SHAN_MODIFIER],
  hooks: [QINGGUO_DODGE_HOOK],
};

// ---------------------------------------------------------------------------
// 洛神：出牌时依次展示牌堆顶牌，第一张符合规则的牌视为打出
// ---------------------------------------------------------------------------

function luoshenReveals(state: EngineState): number {
  const value = state.turnState.custom[LUOSHEN_REVEAL_COUNTER_KEY];
  return typeof value === 'number' ? value : 0;
}

/**
 * Reveal exactly one top card through a `REVEAL_TOP_DECK` event: the engine's
 * APPLY phase performs the actual draw and puts it in hand (`keepInHand`), so
 * 【天妒】-style AFTER hooks observe a genuine reveal. The AFTER hook below then
 * decides whether to stop (playable) or reveal the next card.
 */
function pushLuoshenReveal(helpers: EngineHelpers, playerId: PlayerId): void {
  helpers.pushEvent({
    type: 'REVEAL_TOP_DECK',
    playerId,
    count: 1,
    purpose: 'luoshen',
    keepInHand: true,
    sourceEffectId: LUOSHEN_SKILL_ID,
  });
}

function logLuoshen(
  helpers: EngineHelpers,
  actorId: PlayerId,
  text: string,
): void {
  helpers.addLog({
    type: 'skill',
    actorId,
    text,
    effectSource: LUOSHEN_SKILL_ID,
  });
}

const LUOSHEN_REVEAL_HOOK: EventHook = {
  id: 'skill:zhenji.luoshen:after-reveal',
  sourceId: LUOSHEN_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['REVEAL_TOP_DECK'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event;
    if (event.type !== 'REVEAL_TOP_DECK') return false;
    if (event.purpose !== 'luoshen') return false;
    if (event.sourceEffectId !== LUOSHEN_SKILL_ID) return false;
    if (state.currentPlayerId !== event.playerId) return false;
    return playerHasActiveSkill(state, event.playerId, LUOSHEN_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event as RevealTopDeckEvent;
    const playerId = event.playerId;
    const player = findPlayer(state, playerId);
    if (!player) return;

    const revealed = event.revealedCards?.[0];
    const reveals = luoshenReveals(state) + 1;
    state.turnState.custom[LUOSHEN_REVEAL_COUNTER_KEY] = reveals;

    if (!revealed) {
      logLuoshen(helpers, playerId, `${player.name}【洛神】牌堆已空，停止展示`);
      return;
    }

    // Normal-turn legality; 【无懈可击】 is never returned as playable here.
    if (helpers.canPlayCard(playerId, revealed)) {
      logLuoshen(
        helpers,
        playerId,
        `${player.name}【洛神】展示【${revealed.nameCn}】，视为打出`,
      );
      helpers.pushEvent({
        type: 'PLAY_CARD',
        playerId,
        cardUids: [revealed.uid],
        cards: [revealed],
        asSlug: revealed.slug,
        isVirtual: true,
        countTowardsTurnPlay: true,
        sourceEffectId: LUOSHEN_SKILL_ID,
      });
      return;
    }

    logLuoshen(
      helpers,
      playerId,
      `${player.name}【洛神】展示【${revealed.nameCn}】，置入手牌`,
    );

    if (reveals >= LUOSHEN_MAX_REVEALS) {
      logLuoshen(helpers, playerId, `${player.name}【洛神】已达展示上限 ${LUOSHEN_MAX_REVEALS} 张`);
      return;
    }
    if (state.deck.length + state.discardPile.length === 0) {
      logLuoshen(helpers, playerId, `${player.name}【洛神】牌堆与弃牌堆均已空，停止展示`);
      return;
    }
    pushLuoshenReveal(helpers, playerId);
  },
};

const LUOSHEN_SKILL: SkillPlugin = {
  id: LUOSHEN_SKILL_ID,
  generalSlug: 'zhenji',
  name: '洛神',
  type: 'normal',
  desc: '当你出牌时，你可以依次展示牌堆顶牌，直到第一张符合规则的牌，此牌视为你打出，然后将展示的牌置入你的手牌。',
  hooks: [LUOSHEN_REVEAL_HOOK],
  activeSkill: {
    skillId: LUOSHEN_SKILL_ID,
    name: '洛神',
    desc: '当你出牌时，你可以依次展示牌堆顶牌，直到第一张符合规则的牌，此牌视为你打出，然后将展示的牌置入你的手牌。',
    canActivate(state, playerId, helpers) {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;
      if (!helpers.hasActiveSkill(playerId, LUOSHEN_SKILL_ID)) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.turnFlags.luoshenUsed === true) return false;
      if (state.turnState.playedCardCount !== 0) return false;
      if (state.turnState.drewCardCount !== 0) return false;

      return state.deck.length + state.discardPile.length > 0;
    },
    onActivate(state, action, helpers) {
      const player = findPlayer(state, action.playerId);
      if (!player) return;

      player.turnFlags.luoshenUsed = true;
      state.turnState.custom[LUOSHEN_REVEAL_COUNTER_KEY] = 0;
      logLuoshen(helpers, action.playerId, `${player.name} 发动【洛神】`);
      pushLuoshenReveal(helpers, action.playerId);
    },
  },
};

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const ZHENJI_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['zhenji']!,
  skills: [QINGGUO_SKILL, LUOSHEN_SKILL],
};
