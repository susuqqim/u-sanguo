import type { CardInstance, CardTag, ChooseTargetPrompt, PlayerId } from '@u3k/protocol';
import type { GameEvent } from '@u3k/engine';
import { materializeAsSlugBaseCard } from '@u3k/engine';
import type {
  CardPlugin,
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  EventHook,
  ResolutionFrame,
} from '../../../types.js';

import { pickPlayedCard, resolveEffectiveColor } from './basic-sha.js';

const JUE_DOU_TARGET_HANDLER_KEY = 'card:jue_dou:target';
const TIE_SUO_TARGETS_HANDLER_KEY = 'card:tie_suo:targets';

/** 铁索连环 conducts its own chain damage; the cause doubles as the re-entry guard. */
const CHAIN_CONDUCT_CAUSE = 'chain_conduct' as const;
const CHAIN_CONDUCT_SOURCE_SLUG = 'tie_suo_lian_huan';

type PlayCardEvent = Extract<GameEvent, { type: 'PLAY_CARD' }>;
type ResolveTrickEvent = Extract<GameEvent, { type: 'RESOLVE_TRICK' }>;
type ChooseTargetPayload = Omit<ChooseTargetPrompt, 'id'>;
type ResolveTrickPayload = Omit<ResolveTrickEvent, 'id'>;
type ChainTogglePayload = Omit<Extract<GameEvent, { type: 'CHAIN_TOGGLE' }>, 'id'>;
type DrawCardsPayload = Omit<Extract<GameEvent, { type: 'DRAW_CARDS' }>, 'id'>;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** Continuation `meta` is `Record<string, unknown>`; tags are re-read defensively. */
function readTags(value: unknown): CardTag[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function readPlayerId(value: unknown): PlayerId | null {
  return isString(value) ? value : null;
}

function isCardInstance(value: unknown): value is CardInstance {
  return typeof value === 'object' && value !== null && isString((value as { uid?: unknown }).uid);
}

/**
 * Sets the played trick as the base card.
 *
 * A mono face simply becomes the new base. A multi-colour (`wild`) trick has no
 * base colour of its own, so `policy.nonColorWildBasePolicy` decides what the
 * base card becomes:
 *  - `keep_previous_base` — the previous base card is untouched;
 *  - `wild_clears_content_keeps_color` — keeps the running colour but the
 *    content no longer matches (a follow-up must be re-based);
 *  - `overwrite_base` — the wild card replaces the base with no colour.
 */
function applyTrickBaseCard(
  state: EngineState,
  helpers: EngineHelpers,
  event: PlayCardEvent,
  card: CardInstance,
): void {
  const color = resolveEffectiveColor(event, card);
  const baseCard = materializeAsSlugBaseCard(card, event.asSlug, color);
  if (color !== null) {
    helpers.setBaseCard(baseCard, color, true, event.playerId);
    state.baseCard.effectiveSlug = event.asSlug;
    return;
  }

  switch (state.policy.nonColorWildBasePolicy) {
    case 'wild_clears_content_keeps_color':
      helpers.setBaseCard(baseCard, state.baseCard.effectiveColor ?? null, false, event.playerId);
      state.baseCard.effectiveSlug = event.asSlug;
      return;
    case 'overwrite_base':
      helpers.setBaseCard(baseCard, null, true, event.playerId);
      state.baseCard.effectiveSlug = event.asSlug;
      return;
    default:
      // `keep_previous_base`: leave the running base card exactly as it was.
      return;
  }
}

interface ResolveTrickParams {
  trickSlug: string;
  trickCard: CardInstance;
  sourcePlayerId: PlayerId;
  effectiveTags: CardTag[];
  baseTags: CardTag[];
  targetId?: PlayerId;
  targetIds?: PlayerId[];
}

function trickTags(
  helpers: EngineHelpers,
  playerId: PlayerId,
  card: CardInstance,
): { effectiveTags: CardTag[]; baseTags: CardTag[] } {
  return {
    effectiveTags: [...helpers.queryCardView(playerId, card).tags],
    baseTags: [...card.baseTags],
  };
}

function pushResolveTrick(helpers: EngineHelpers, params: ResolveTrickParams): void {
  const payload: ResolveTrickPayload = {
    type: 'RESOLVE_TRICK',
    trickSlug: params.trickSlug,
    trickCard: params.trickCard,
    effectiveTags: [...params.effectiveTags],
    baseTags: [...params.baseTags],
    sourcePlayerId: params.sourcePlayerId,
  };
  if (params.targetId !== undefined) payload.targetId = params.targetId;
  if (params.targetIds !== undefined) payload.targetIds = [...params.targetIds];
  helpers.pushEvent(payload);
}

function pushChainToggle(helpers: EngineHelpers, sourcePlayerId: PlayerId, targetIds: PlayerId[]): void {
  const payload: ChainTogglePayload = {
    type: 'CHAIN_TOGGLE',
    sourcePlayerId,
    targetIds: [...targetIds],
  };
  helpers.pushEvent(payload);
}

function pushChainConductDraw(helpers: EngineHelpers, playerId: PlayerId, count: number): void {
  const payload: DrawCardsPayload = {
    type: 'DRAW_CARDS',
    playerId,
    count,
    cause: CHAIN_CONDUCT_CAUSE,
    sourceCardSlug: CHAIN_CONDUCT_SOURCE_SLUG,
  };
  helpers.pushEvent(payload);
}

/** Seat order of the players still in the match, ascending by `seatIndex`. */
function seatedPlayers(state: EngineState): EngineState['players'] {
  return state.players.filter((player) => !player.hasLeftGame).slice().sort((a, b) => a.seatIndex - b.seatIndex);
}

/**
 * Every other player eligible for targeting, in seat order. `includeSelf`
 * covers 铁索连环, which may chain its own caster; 决斗 must pick someone else.
 */
function eligibleTargetIds(helpers: EngineHelpers, playerId: PlayerId): PlayerId[] {
  return helpers
    .getActivePlayers()
    .filter((player) => !player.hasLeftGame && player.id !== playerId)
    .slice()
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((player) => player.id);
}

/**
 * The remaining players in the current turn direction, starting with the next
 * seat after `startId`. Used to walk the chain in conduction order.
 */
function directionOrderAfter(state: EngineState, startId: PlayerId): PlayerId[] {
  const seated = seatedPlayers(state);
  const total = seated.length;
  if (total === 0) return [];

  const startIndex = seated.findIndex((player) => player.id === startId);
  const step = state.direction === 'cw' ? -1 : 1;
  const origin = startIndex >= 0 ? startIndex : 0;

  const order: PlayerId[] = [];
  for (let offset = 0; offset < total; offset += 1) {
    const index = (((origin + step * offset) % total) + total) % total;
    const player = seated[index];
    if (player) order.push(player.id);
  }
  return order;
}

function suspendChooseTarget(
  helpers: EngineHelpers,
  prompt: ChooseTargetPayload,
  handlerKey: string,
  meta: Record<string, unknown>,
): void {
  helpers.suspendForPrompt(prompt, handlerKey, meta);
}

// ---------------------------------------------------------------------------
// 决斗
// ---------------------------------------------------------------------------

const JUE_DOU_TARGET_CONTINUATION: ContinuationHandler = {
  key: JUE_DOU_TARGET_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const sourcePlayerId = readPlayerId(meta.sourcePlayerId) ?? state.currentPlayerId;
    const card = meta.card;
    if (!isCardInstance(card)) return;

    const eligible = (Array.isArray(meta.eligiblePlayerIds) ? meta.eligiblePlayerIds : []).filter(isString);
    const targetId = action.targetIds.find((id) => eligible.includes(id));
    if (!targetId) return;

    pushResolveTrick(helpers, {
      trickSlug: 'jue_dou',
      trickCard: card,
      sourcePlayerId,
      effectiveTags: readTags(meta.effectiveTags),
      baseTags: readTags(meta.baseTags),
      targetId,
    });
  },
};

/**
 * 【决斗】: the target and the caster enter 决战 with 惩罚 +2; the target answers
 * first. Without an explicit `targetIds` the caster is asked to pick one.
 */
const JUE_DOU_CARD: CardPlugin = {
  slug: 'jue_dou',
  nameCn: '决斗',
  kind: 'trick',
  isWild: false,
  defaultTags: ['trick', 'mono', 'mono_trick', 'jue_dou', 'starts_challenge'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;

    applyTrickBaseCard(state, helpers, event, card);
    const tags = trickTags(helpers, event.playerId, card);

    const chosenTargetId = event.targetIds?.find((id) => id !== event.playerId);
    if (chosenTargetId !== undefined) {
      pushResolveTrick(helpers, {
        trickSlug: 'jue_dou',
        trickCard: card,
        sourcePlayerId: event.playerId,
        ...tags,
        targetId: chosenTargetId,
      });
      return;
    }

    const eligible = eligibleTargetIds(helpers, event.playerId);
    if (eligible.length === 0) return;

    suspendChooseTarget(
      helpers,
      {
        kind: 'CHOOSE_TARGET',
        playerId: event.playerId,
        title: '决斗：选择目标',
        description: '选择一名其他角色，与其进入决战。',
        canPass: false,
        sourceEventId: event.id,
        eligiblePlayerIds: eligible,
        minCount: 1,
        maxCount: 1,
      },
      JUE_DOU_TARGET_HANDLER_KEY,
      {
        sourcePlayerId: event.playerId,
        card,
        eligiblePlayerIds: eligible,
        effectiveTags: tags.effectiveTags,
        baseTags: tags.baseTags,
      },
    );
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK') return;
    const targetId = event.targetId ?? event.targetIds?.[0];
    if (!targetId) return;

    const sourcePlayerId = event.sourcePlayerId;
    const runningPenalty = state.challenge?.active ? state.challenge.penalty : 0;
    state.challenge = {
      active: true,
      kind: 'duel',
      penalty: runningPenalty + 2,
      sourcePlayerId,
      lastCardSlug: 'jue_dou',
      onlyWeijisifuAllowed: false,
      duelParticipants: [sourcePlayerId, targetId],
      duelResponderId: targetId,
      afterVictimNextRule: 'victim_next',
    };

    helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: targetId });
  },
  continuations: [JUE_DOU_TARGET_CONTINUATION],
};

// ---------------------------------------------------------------------------
// 乐不思蜀
// ---------------------------------------------------------------------------

/** 【乐不思蜀】: the next player is forbidden from acting (rules: 下家禁止出牌). */
const LE_BU_SI_SHU_CARD: CardPlugin = {
  slug: 'le_bu_si_shu',
  nameCn: '乐不思蜀',
  kind: 'trick',
  isWild: false,
  defaultTags: ['trick', 'mono', 'mono_trick', 'le_bu_si_shu', 'turn_skip'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;

    applyTrickBaseCard(state, helpers, event, card);

    pushResolveTrick(helpers, {
      trickSlug: 'le_bu_si_shu',
      trickCard: card,
      sourcePlayerId: event.playerId,
      ...trickTags(helpers, event.playerId, card),
      targetId: helpers.getNextPlayerId(event.playerId),
    });
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, _helpers: EngineHelpers) {
    if (frame.event.type !== 'RESOLVE_TRICK') return;
    state.turnState.skipNextPlayerCount += 1;
  },
};

// ---------------------------------------------------------------------------
// 斗转星移
// ---------------------------------------------------------------------------

/** 【斗转星移】: reverses the turn direction. */
const DOU_ZHUAN_XING_YI_CARD: CardPlugin = {
  slug: 'dou_zhuan_xing_yi',
  nameCn: '斗转星移',
  kind: 'trick',
  isWild: false,
  defaultTags: ['trick', 'mono', 'mono_trick', 'dou_zhuan_xing_yi'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;

    applyTrickBaseCard(state, helpers, event, card);

    pushResolveTrick(helpers, {
      trickSlug: 'dou_zhuan_xing_yi',
      trickCard: card,
      sourcePlayerId: event.playerId,
      ...trickTags(helpers, event.playerId, card),
    });
  },
  onResolveTrick(state: EngineState, frame: ResolutionFrame, _helpers: EngineHelpers) {
    if (frame.event.type !== 'RESOLVE_TRICK') return;
    state.direction = state.direction === 'ccw' ? 'cw' : 'ccw';
  },
};

// ---------------------------------------------------------------------------
// 铁索连环
// ---------------------------------------------------------------------------

const TIE_SUO_TARGETS_CONTINUATION: ContinuationHandler = {
  key: TIE_SUO_TARGETS_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    const meta = continuation.meta ?? {};
    const sourcePlayerId = readPlayerId(meta.sourcePlayerId) ?? state.currentPlayerId;
    const card = meta.card;
    if (!isCardInstance(card)) return;

    const requested = action.type === 'RESPOND_TARGETS' ? action.targetIds : [];
    const eligible = (Array.isArray(meta.eligiblePlayerIds) ? meta.eligiblePlayerIds : []).filter(isString);
    const targets = [...new Set(requested.filter((id) => eligible.includes(id)))].slice(0, 2);
    if (targets.length === 0) return;

    // Pushed in reverse so the stack resolves them in the order the caster picked.
    for (let index = targets.length - 1; index >= 0; index -= 1) {
      const targetId = targets[index];
      if (!targetId) continue;
      pushResolveTrick(helpers, {
        trickSlug: 'tie_suo_lian_huan',
        trickCard: card,
        sourcePlayerId,
        effectiveTags: readTags(meta.effectiveTags),
        baseTags: readTags(meta.baseTags),
        targetId,
      });
    }
  },
};

/**
 * 【铁索连环】: toggle the chain marker of up to two players (the caster
 * included). Each toggled player gets its own RESOLVE_TRICK so 无懈可击 can be
 * answered per target.
 */
const TIE_SUO_LIAN_HUAN_CARD: CardPlugin = {
  slug: 'tie_suo_lian_huan',
  nameCn: '铁索连环',
  kind: 'trick',
  isWild: false,
  defaultTags: ['trick', 'mono', 'mono_trick', 'tie_suo_lian_huan'] satisfies CardTag[],
  onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const card = pickPlayedCard(event);
    if (!card) return;

    applyTrickBaseCard(state, helpers, event, card);
    const tags = trickTags(helpers, event.playerId, card);

    if (event.targetIds !== undefined) {
      const inMatch = new Set(state.players.filter((player) => !player.hasLeftGame).map((player) => player.id));
      const targets = [...new Set(event.targetIds.filter((id) => inMatch.has(id)))].slice(0, 2);
      for (let index = targets.length - 1; index >= 0; index -= 1) {
        const targetId = targets[index];
        if (!targetId) continue;
        pushResolveTrick(helpers, {
          trickSlug: 'tie_suo_lian_huan',
          trickCard: card,
          sourcePlayerId: event.playerId,
          ...tags,
          targetId,
        });
      }
      return;
    }

    // 0..2 players, own seat included, so every seated player is a candidate.
    const eligible = seatedPlayers(state).map((player) => player.id);
    if (eligible.length === 0) return;

    suspendChooseTarget(
      helpers,
      {
        kind: 'CHOOSE_TARGET',
        playerId: event.playerId,
        title: '铁索连环：选择至多两名角色',
        description: '横置或重置至多两名角色（可以包括自己）。',
        canPass: true,
        sourceEventId: event.id,
        eligiblePlayerIds: eligible,
        minCount: 0,
        maxCount: Math.min(2, eligible.length),
      },
      TIE_SUO_TARGETS_HANDLER_KEY,
      {
        sourcePlayerId: event.playerId,
        card,
        eligiblePlayerIds: eligible,
        effectiveTags: tags.effectiveTags,
        baseTags: tags.baseTags,
      },
    );
  },
  onResolveTrick(_state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK') return;
    const targets = event.targetId !== undefined ? [event.targetId] : event.targetIds ?? [];
    if (targets.length === 0) return;
    pushChainToggle(helpers, event.sourcePlayerId, targets);
  },
  continuations: [TIE_SUO_TARGETS_CONTINUATION],
};

export const MONO_TRICK_CARDS: CardPlugin[] = [
  JUE_DOU_CARD,
  LE_BU_SI_SHU_CARD,
  DOU_ZHUAN_XING_YI_CARD,
  TIE_SUO_LIAN_HUAN_CARD,
];

// ---------------------------------------------------------------------------
// 横置传导
// ---------------------------------------------------------------------------

const CHAIN_CONDUCTION_THRESHOLD = 2;
const CHAIN_CONDUCTION_RULE_ID = 'interact:tiesuo:chain_conduct_over_2';

/**
 * 横置传导 (rules §三（一）铁索连环): when a chained player draws more than 2
 * cards for any reason, every other chained player draws the same number and
 * all chain markers reset.
 *
 * Re-entry is impossible by construction: the markers are cleared before the
 * conducted draws are pushed, and conducted draws carry `cause: chain_conduct`,
 * which this hook ignores.
 */
export const CHAIN_CONDUCTION_HOOK: EventHook = {
  id: 'hook:tie_suo_lian_huan:chain_conduct',
  sourceId: CHAIN_CONDUCT_SOURCE_SLUG,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 30,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return false;
    if (!helpers.isRuleEnabled(CHAIN_CONDUCTION_RULE_ID)) return false;
    if (event.cause === 'setup' || event.cause === CHAIN_CONDUCT_CAUSE) return false;
    if (event.replaced === true) return false;
    const actualCount = event.drawnCards ? event.drawnCards.length : event.count;
    if (actualCount <= CHAIN_CONDUCTION_THRESHOLD) return false;
    const drawer = state.players.find((player) => player.id === event.playerId);
    return drawer?.isChained === true;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return;

    const actualCount = event.drawnCards ? event.drawnCards.length : event.count;
    const chained = state.players.filter((player) => player.isChained && !player.hasLeftGame);
    if (chained.length === 0) return;

    const chainedIds = new Set(chained.map((player) => player.id));
    // The drawer is the chain's origin; the wave travels on from the next seat.
    const conducted = directionOrderAfter(state, event.playerId).filter(
      (id) => id !== event.playerId && chainedIds.has(id),
    );

    // Reset first: both the drawer and every conducted player leave the chain.
    for (const player of chained) player.isChained = false;

    for (const playerId of conducted) {
      pushChainConductDraw(helpers, playerId, actualCount);
    }
  },
};
