import type {
  CardInstance,
  CardUid,
  ChallengeState,
  ClientAction,
  GameLogEntry,
  MonoColor,
  PendingPrompt,
  PlayerId,
  RespondChallengePrompt,
  RulePolicy,
  SkillId,
  TurnActionPrompt,
} from '@u3k/protocol';

import type {
  DispatchResult,
  EngineHelpers,
  EngineRegistry,
  EngineState,
  GameEvent,
  MatchInitOptions,
  PendingContinuation,
  PlayerState,
  ResolutionFrame,
  ResolutionPhase,
} from './types.js';
import {
  initRngState,
  nextRandom as nextRandomValue,
  randomInt as randomIntValue,
  shuffleInPlace,
} from './rng.js';
import {
  getRulePriority,
  isRuleEnabled,
  playerHasActiveSkill,
  queryCanPlayCard,
  queryCanPlayAfterDraw,
  queryCardView,
  queryInteraction,
  queryPlayableCombos,
  queryWushuangThreshold,
} from './query.js';
import {
  computeNextTurnPlayerId,
  createFreshTurnState,
  getActivePlayers,
  getNextPlayerId,
  prepareTurnStart,
  resetTurnTransientState,
} from './turn-manager.js';
import {
  applyCatchWushuang,
  applyDeclareWushuang,
  canDeclareWushuang,
  isBotuDeclarePattern,
  markMissedWushuangIfNeeded,
  shouldPenalizeLastCardForMissedWushuang,
  syncPlayerWushuangFlags,
} from './wushuang.js';

/** Hard safety valve against hooks that keep pushing events forever. */
export const MAX_STACK_STEPS = 256;

const PHASES: ResolutionPhase[] = ['BEFORE', 'RESPONSE', 'APPLY', 'AFTER', 'CLEANUP'];

const TURN_ACTION_HANDLER_KEY = 'engine:turn_action';
const RESPOND_CHALLENGE_HANDLER_KEY = 'engine:respond_challenge';

/** Draw causes that do not count as the player's normal turn-end draw. */
const NON_ACTION_DRAW_CAUSES = new Set([
  'setup',
  'skill',
  'trick',
  'challenge_penalty',
  'duel_penalty',
  'nanman',
  'lightning',
  'wushuang_penalty',
  'chain_conduct',
]);

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

function requirePlayer(state: EngineState, playerId: PlayerId): PlayerState {
  const player = findPlayer(state, playerId);
  if (!player) throw new Error(`Player not found: ${playerId}`);
  return player;
}

/**
 * Defer an empty-hand victory check while a 决战/挑战 is still running, so a
 * response card cannot end the match before the challenge resolves.
 * Dedupes by candidate: the first queued entry (and its card) wins.
 */
export function queuePendingWinCheck(
  state: EngineState,
  entry: {
    candidatePlayerId: PlayerId;
    lastPlayedCard?: CardInstance;
    lastTrickCanceled?: boolean;
  },
): void {
  const queue = (state.pendingWinChecks ??= []);
  if (queue.some((existing) => existing.candidatePlayerId === entry.candidatePlayerId)) return;
  queue.push(entry);
}

function mergePolicy(base: RulePolicy, overrides?: Partial<RulePolicy>): RulePolicy {
  if (!overrides) return { ...base };
  const merged: RulePolicy = { ...base, ...overrides };
  if (base.customFlags !== undefined || overrides.customFlags !== undefined) {
    merged.customFlags = { ...(base.customFlags ?? {}), ...(overrides.customFlags ?? {}) };
  }
  return merged;
}

function removeCardsFromHand(player: PlayerState, cardUids: CardUid[]): CardInstance[] {
  if (cardUids.length === 0) return [];
  const wanted = new Set(cardUids);
  const removed: CardInstance[] = [];
  player.hand = player.hand.filter((card) => {
    if (wanted.has(card.uid)) {
      removed.push(card);
      return false;
    }
    return true;
  });
  return removed;
}

/**
 * Build the helper surface passed to plugins and hooks. Every helper mutates the
 * supplied `state`; randomness flows exclusively through its `rngState` so a
 * snapshot (seed + rngState + stack) fully determines the future.
 */
export function createEngineHelpers(state: EngineState, registry: EngineRegistry): EngineHelpers {
  return {
    nextRandom: () => nextRandomValue(state),
    randomInt: (maxExclusive: number) => randomIntValue(state, maxExclusive),
    shuffle: <T,>(items: T[]): T[] => shuffleInPlace(state, [...items]),

    getPlayer: (playerId: PlayerId) => requirePlayer(state, playerId),
    getActivePlayers: () => getActivePlayers(state),
    getNextPlayerId: (fromPlayerId: PlayerId, steps = 1) => getNextPlayerId(state, fromPlayerId, steps),

    queryCardView: (playerId, card) => queryCardView(state, registry, playerId, card),
    canPlayCard: (playerId, card) => queryCanPlayCard(state, registry, playerId, card),
    queryInteraction: (source, target, relation) =>
      queryInteraction(state, registry, source, target, relation),
    isRuleEnabled: (ruleId) => isRuleEnabled(state, registry, ruleId),
    getRulePriority: (ruleId, fallback) => getRulePriority(state, registry, ruleId, fallback),

    pushEvent: (event) => {
      state.nextEventSeq += 1;
      const frameId = `ev_${state.nextEventSeq}`;
      const frame: ResolutionFrame = {
        frameId,
        event: { ...event, id: frameId } as GameEvent,
        phase: 'BEFORE',
        canceled: false,
        cursor: 0,
        locals: {},
        resolvedTriggerIds: [],
      };
      state.stack.push(frame);
      return frameId;
    },

    suspendForPrompt: (prompt, handlerKey, meta, frameId) => {
      state.nextPromptSeq += 1;
      const promptId = `pm_${state.nextPromptSeq}`;
      state.pendingPrompt = { ...prompt, id: promptId } as PendingPrompt;
      const pendingContinuation: PendingContinuation = { promptId, handlerKey };
      if (meta !== undefined) pendingContinuation.meta = meta;
      if (frameId !== undefined) pendingContinuation.frameId = frameId;
      state.pendingContinuation = pendingContinuation;
    },

    addLog: (entry: Omit<GameLogEntry, 'seq' | 'timestamp'>) => {
      state.nextLogSeq += 1;
      const seq = state.nextLogSeq;
      state.logs.push({ ...entry, seq, timestamp: state.turnNumber * 1000 + seq });
    },

    drawRawCards: (count: number) => drawRawCards(state, count),

    discardCard: (card: CardInstance) => {
      state.discardPile.push(card);
    },

    setBaseCard: (card, effectiveColor, matchContent = true, sourcePlayerId) => {
      state.baseCard = { card, effectiveColor, matchContent };
      if (sourcePlayerId !== undefined) state.baseCard.sourcePlayerId = sourcePlayerId;
    },

    hasActiveSkill: (playerId, skillId) => playerHasActiveSkill(state, playerId, skillId),

    markLimitedSkillUsed: (playerId, skillId) => {
      const player = findPlayer(state, playerId);
      if (!player) return;
      if (!player.usedLimitedSkills.includes(skillId)) player.usedLimitedSkills.push(skillId);
    },

    getWushuangThreshold: (playerId) => queryWushuangThreshold(state, registry, playerId),
  };
}

/**
 * Draw from the top of the deck (index 0). When empty, recycle everything in the
 * discard pile except the current base card, shuffle it deterministically and
 * continue. Returns however many cards could actually be drawn.
 */
function drawRawCards(state: EngineState, count: number): CardInstance[] {
  const drawn: CardInstance[] = [];
  for (let i = 0; i < count; i += 1) {
    if (state.deck.length === 0) {
      const baseUid = state.baseCard.card?.uid;
      const recyclable =
        baseUid === undefined
          ? [...state.discardPile]
          : state.discardPile.filter((card) => card.uid !== baseUid);
      if (recyclable.length === 0) break;
      state.discardPile =
        baseUid === undefined ? [] : state.discardPile.filter((card) => card.uid === baseUid);
      state.deck = shuffleInPlace(state, recyclable);
    }
    const card = state.deck.shift();
    if (!card) break;
    drawn.push(card);
  }
  return drawn;
}

// ---------------------------------------------------------------------------
// Match creation
// ---------------------------------------------------------------------------

function buildPlayerStates(registry: EngineRegistry, options: MatchInitOptions): PlayerState[] {
  return options.players.map((player, index) => ({
    id: player.id,
    name: player.name,
    seatIndex: index,
    isBot: player.isBot === true,
    connected: true,
    general: player.generalSlug ? registry.generals.get(player.generalSlug)?.info ?? null : null,
    hand: [],
    isChained: false,
    isFlipped: false,
    hasLightning: false,
    lightningCards: [],
    hasLeftGame: false,
    wushuangDeclared: false,
    wushuangVulnerable: false,
    wushuangMissedLastCycle: false,
    markers: {},
    usedLimitedSkills: [],
    lostSkills: [],
    identityRevealed: false,
    turnFlags: {},
    matchFlags: {},
  }));
}

/**
 * Create the initial engine state, run the mode's setup and (unless setup
 * suspended) start the first turn and drain the stack.
 */
export function createMatchState(registry: EngineRegistry, options: MatchInitOptions): EngineState {
  const mode = registry.modes.get(options.mode);
  if (!mode) throw new Error(`Unknown game mode: ${options.mode}`);
  if (options.players.length === 0) throw new Error('createMatchState requires at least one player');

  const players = buildPlayerStates(registry, options);
  const startingPlayerId =
    options.startingPlayerId && players.some((p) => p.id === options.startingPlayerId)
      ? options.startingPlayerId
      : players[0]!.id;

  const turnState = createFreshTurnState();
  if (options.skipInitialDeal === true) turnState.custom.skipDeal = true;

  const state: EngineState = {
    matchId: options.matchId,
    seed: options.seed,
    rngState: initRngState(options.seed),
    mode: options.mode,
    policy: mergePolicy(registry.policy, options.policy),
    phase: 'setup',
    turnNumber: 0,
    direction: 'ccw',
    currentPlayerId: startingPlayerId,
    turnPhase: 'TURN_START',
    deck: [],
    discardPile: [],
    baseCard: { card: null, effectiveColor: null, matchContent: true },
    challenge: null,
    players,
    turnState,
    stack: [],
    pendingPrompt: null,
    pendingContinuation: null,
    pendingWinChecks: [],
    logs: [],
    winner: null,
    nextEventSeq: 0,
    nextPromptSeq: 0,
    nextLogSeq: 0,
  };

  state.deck =
    options.customDeck !== undefined
      ? [...options.customDeck]
      : shuffleInPlace(state, registry.buildDeck());

  const helpers = createEngineHelpers(state, registry);
  mode.setupMatch(state, helpers);

  if (state.phase === 'setup') state.phase = 'playing';

  if (state.phase !== 'finished' && state.winner === null) {
    // Queue the first TURN_START even when setup left a prompt pending: the frame
    // waits underneath the prompt and runs as soon as the continuation resolves.
    helpers.pushEvent({ type: 'TURN_START', playerId: startingPlayerId });
    if (state.pendingPrompt === null) drainStack(state, registry);
  }

  return state;
}

// ---------------------------------------------------------------------------
// Prompt builders
// ---------------------------------------------------------------------------

function collectActivatableSkills(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  helpers: EngineHelpers,
): Array<{ skillId: SkillId; name: string; desc: string }> {
  const player = findPlayer(state, playerId);
  if (!player?.general) return [];

  const result: Array<{ skillId: SkillId; name: string; desc: string }> = [];
  for (const meta of player.general.skills) {
    if (player.usedLimitedSkills.includes(meta.id)) continue;
    if (player.lostSkills.includes(meta.id)) continue;
    const plugin = registry.skills.get(meta.id);
    const active = plugin?.activeSkill;
    if (!active) continue;
    if (!active.canActivate(state, playerId, helpers)) continue;
    result.push({
      skillId: meta.id,
      name: active.name || meta.name,
      desc: active.desc || meta.desc,
    });
  }
  return result;
}

function openTurnAction(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
): void {
  const playerId = state.currentPlayerId;
  const player = findPlayer(state, playerId);
  if (!player || player.hasLeftGame) {
    helpers.pushEvent({ type: 'TURN_END', playerId });
    return;
  }

  const hasActed =
    state.turnState.playedCardCount > 0 ||
    state.turnState.drewCardCount > 0 ||
    state.turnState.custom.allowFreePass === true;

  const prompt: Omit<TurnActionPrompt, 'id'> = {
    kind: 'TURN_ACTION',
    playerId,
    title: '回合行动',
    description: hasActed
      ? '可继续出牌、发动技能，或点击结束回合。'
      : '请打出响应上张牌的手牌、发动技能，或摸 1 张牌结束回合。',
    canPass: hasActed,
    playableCardUids: player.hand
      .filter((card) => queryCanPlayCard(state, registry, playerId, card))
      .map((card) => card.uid),
    playableCombos: queryPlayableCombos(state, registry, playerId),
    activatableSkills: collectActivatableSkills(state, registry, playerId, helpers),
    canDraw: !hasActed,
    canDeclareWushuang: canDeclareWushuang(state, registry, playerId),
  };

  helpers.suspendForPrompt(prompt, TURN_ACTION_HANDLER_KEY);
}

function openChallengePrompt(
  state: EngineState,
  registry: EngineRegistry,
  responderId: PlayerId,
  helpers: EngineHelpers,
): void {
  const player = findPlayer(state, responderId);
  if (!player || player.hasLeftGame) {
    state.challenge = null;
    helpers.pushEvent({ type: 'TURN_END', playerId: state.currentPlayerId });
    return;
  }

  const playableCardUids = player.hand
    .filter((card) => queryCanPlayCard(state, registry, responderId, card))
    .map((card) => card.uid);
  const playableCombos = queryPlayableCombos(state, registry, responderId);
  const activatableSkills = collectActivatableSkills(state, registry, responderId, helpers);
  const challenge = state.challenge;
  // 决战中只要有合法牌或合法连招，就必须响应：不允许放弃。
  const canPass = playableCardUids.length === 0 && playableCombos.length === 0;
  const prompt: Omit<RespondChallengePrompt, 'id'> = {
    kind: 'RESPOND_CHALLENGE',
    playerId: responderId,
    title: '响应决战',
    description: '请打出可响应的牌或选择放弃。',
    canPass,
    penalty: challenge?.penalty ?? 1,
    playableCardUids,
    playableCombos,
    activatableSkills,
  };

  helpers.suspendForPrompt(prompt, RESPOND_CHALLENGE_HANDLER_KEY, {
    responderId,
    challengeKind: challenge?.kind ?? null,
  });
}

// ---------------------------------------------------------------------------
// Turn flow
// ---------------------------------------------------------------------------

/**
 * Called whenever the stack is empty and the game is still running: reopen the
 * action window for an extra play / play-after-draw, resume a duel challenge, or
 * push TURN_END. Keeping this here (rather than only inside CLEANUP) also covers
 * prompt-only actions such as PASS.
 */
function resumeTurnFlow(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
): void {
  if (state.phase !== 'playing' || state.pendingPrompt !== null || state.stack.length > 0) return;
  if (state.winner !== null) return;

  const challenge = state.challenge;
  if (challenge?.active && challenge.kind === 'duel' && challenge.duelResponderId) {
    helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: challenge.duelResponderId });
    return;
  }

  const queued = state.pendingWinChecks;
  if (!state.challenge?.active && (queued?.length ?? 0) > 0) {
    state.pendingWinChecks = [];
    // Push in reverse so the first queued candidate resolves first on the LIFO stack.
    for (let i = queued!.length - 1; i >= 0; i -= 1) {
      const entry = queued![i]!;
      const candidate = findPlayer(state, entry.candidatePlayerId);
      if (!candidate || candidate.hasLeftGame || candidate.hand.length !== 0) continue;
      helpers.pushEvent({
        type: 'CHECK_WIN',
        candidatePlayerId: entry.candidatePlayerId,
        reason: 'empty_hand',
        lastPlayedCard: entry.lastPlayedCard,
        lastTrickCanceled: entry.lastTrickCanceled === true,
      });
    }
    if (state.stack.length > 0) return;
  }

  // 颜良文丑【双雄】：回合结束标记生效后不再开放行动窗口。
  if (state.turnState.custom.shuangxiongEndTurn === true) {
    state.turnState.extraPlaysAllowed = 0;
    helpers.pushEvent({ type: 'TURN_END', playerId: state.currentPlayerId });
    return;
  }

  const turn = state.turnState;
  if (turn.extraPlaysAllowed > 0) {
    turn.extraPlaysAllowed -= 1;
    openTurnAction(state, registry, helpers);
    return;
  }

  if (
    turn.drewCardCount > 0 &&
    turn.playedCardCount === 0 &&
    turn.custom.afterDrawPassed !== true &&
    queryCanPlayAfterDraw(state, registry, state.currentPlayerId)
  ) {
    openTurnAction(state, registry, helpers);
    return;
  }

  helpers.pushEvent({ type: 'TURN_END', playerId: state.currentPlayerId });
}

// ---------------------------------------------------------------------------
// APPLY phase
// ---------------------------------------------------------------------------

function applyPlayCard(
  state: EngineState,
  registry: EngineRegistry,
  frame: ResolutionFrame,
  helpers: EngineHelpers,
  event: Extract<GameEvent, { type: 'PLAY_CARD' }>,
): void {
  const player = findPlayer(state, event.playerId);
  if (!player) return;

  const removed = removeCardsFromHand(player, event.cardUids);
  for (const card of removed) {
    const isShandian = card.slug === 'shandian' || event.asSlug === 'shandian';
    if (!isShandian) state.discardPile.push(card);
  }

  const lastCard = event.cards[event.cards.length - 1] ?? removed[removed.length - 1];
  const plugin =
    registry.cards.get(event.asSlug) ?? (lastCard ? registry.cards.get(lastCard.slug) : undefined);
  plugin?.onPlay(state, frame, helpers);

  if (event.countTowardsTurnPlay !== false && player.id === state.currentPlayerId) {
    state.turnState.playedCardCount += 1;
  }

  // The missed-wushuang marker is cleared by sync, so evaluate it first.
  const penalizeLastCard =
    player.hand.length === 0 && shouldPenalizeLastCardForMissedWushuang(player);

  syncPlayerWushuangFlags(state, registry, player.id);

  if (player.hand.length === 0 && penalizeLastCard && frame.locals.wushuangPenalized !== true) {
    frame.locals.wushuangPenalized = true;
    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: player.id,
      count: 2,
      cause: 'wushuang_penalty',
    });
  }
}

function applyEvent(
  state: EngineState,
  registry: EngineRegistry,
  frame: ResolutionFrame,
  helpers: EngineHelpers,
): void {
  const event = frame.event;

  switch (event.type) {
    case 'PLAY_CARD': {
      applyPlayCard(state, registry, frame, helpers, event);
      break;
    }

    case 'RESOLVE_TRICK': {
      const plugin = registry.cards.get(event.trickSlug);
      plugin?.onResolveTrick?.(state, frame, helpers);
      break;
    }

    case 'DRAW_CARDS': {
      if (event.replaced === true) break;
      const player = findPlayer(state, event.playerId);
      if (!player) break;
      const drawn = drawRawCards(state, event.count);
      player.hand.push(...drawn);
      event.drawnCards = drawn;
      if (player.id === state.currentPlayerId && !NON_ACTION_DRAW_CAUSES.has(event.cause)) {
        state.turnState.drewCardCount += drawn.length;
      }
      syncPlayerWushuangFlags(state, registry, player.id);
      break;
    }

    case 'DISCARD_CARDS': {
      const player = findPlayer(state, event.playerId);
      if (!player) break;
      const removed = removeCardsFromHand(player, event.cardUids);
      for (const card of removed) state.discardPile.push(card);
      event.discardedCards = removed;
      syncPlayerWushuangFlags(state, registry, player.id);
      break;
    }

    case 'TRANSFER_CARDS': {
      const from = findPlayer(state, event.fromPlayerId);
      const to = findPlayer(state, event.toPlayerId);
      if (!from || !to) break;
      const moved = removeCardsFromHand(from, event.cardUids);
      to.hand.push(...moved);
      syncPlayerWushuangFlags(state, registry, from.id);
      syncPlayerWushuangFlags(state, registry, to.id);
      break;
    }

    case 'REVEAL_TOP_DECK': {
      const player = findPlayer(state, event.playerId);
      if (!player) break;
      const revealed = drawRawCards(state, event.count);
      event.revealedCards = revealed;
      if (event.keepInHand === true) {
        player.hand.push(...revealed);
        syncPlayerWushuangFlags(state, registry, player.id);
      } else {
        state.discardPile.push(...revealed);
      }
      break;
    }

    case 'CHAIN_TOGGLE': {
      for (const targetId of event.targetIds) {
        const target = findPlayer(state, targetId);
        if (target) target.isChained = !target.isChained;
      }
      break;
    }

    case 'CHALLENGE_STEP': {
      if (state.challenge?.active && state.challenge.kind !== 'duel') {
        state.currentPlayerId = event.responderId;
      }
      openChallengePrompt(state, registry, event.responderId, helpers);
      break;
    }

    case 'TURN_START': {
      state.currentPlayerId = event.playerId;
      state.turnPhase = 'TURN_START';
      resetTurnTransientState(state);
      markMissedWushuangIfNeeded(state, event.playerId);

      const preparation = prepareTurnStart(state);
      if (preparation.skippedByFlip) {
        helpers.pushEvent({ type: 'ADVANCE_TURN', playerId: state.currentPlayerId });
      } else if (preparation.needsLightningJudge) {
        frame.locals.pendingActionAfterLightning = true;
        helpers.pushEvent({ type: 'LIGHTNING_JUDGE', playerId: state.currentPlayerId });
      } else if (state.challenge?.active) {
        helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: state.currentPlayerId });
      } else {
        state.turnPhase = 'PRE_PLAY';
        helpers.pushEvent({ type: 'PRE_PLAY', playerId: state.currentPlayerId });
      }
      break;
    }

    case 'PRE_PLAY': {
      if (state.phase !== 'playing' || state.winner !== null) break;
      const player = findPlayer(state, event.playerId);
      if (!player || player.hasLeftGame) break;
      if (state.challenge?.active) {
        helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: event.playerId });
        break;
      }
      // If a pre-play hook (e.g. 华佗【青囊】) already played a card for this
      // player during PRE_PLAY, do not open a normal TURN_ACTION window.
      if (state.turnState.playedCardCount > 0 || state.turnState.drewCardCount > 0) {
        break;
      }
      state.turnPhase = 'ACTION';
      openTurnAction(state, registry, helpers);
      break;
    }

    case 'TURN_END': {
      state.turnPhase = 'END_PHASE';
      helpers.pushEvent({ type: 'ADVANCE_TURN', playerId: state.currentPlayerId });
      break;
    }

    case 'ADVANCE_TURN': {
      const nextPlayerId = computeNextTurnPlayerId(state);
      state.currentPlayerId = nextPlayerId;
      state.turnNumber += 1;
      helpers.pushEvent({ type: 'TURN_START', playerId: nextPlayerId });
      break;
    }

    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// CLEANUP phase
// ---------------------------------------------------------------------------

function finishFrame(
  state: EngineState,
  registry: EngineRegistry,
  frame: ResolutionFrame,
  helpers: EngineHelpers,
): void {
  const event = frame.event;
  const index = state.stack.lastIndexOf(frame);
  if (index < 0) return;
  state.stack.splice(index, 1);

  // Track every RESOLVE_TRICK child (one per target) on its parent PLAY_CARD frame so
  // `lastTrickCanceled` is only true when *all* resolutions were canceled.
  if (event.type === 'RESOLVE_TRICK') {
    for (let i = state.stack.length - 1; i >= 0; i -= 1) {
      const parent = state.stack[i]!;
      if (parent.event.type === 'PLAY_CARD' && parent.event.playerId === event.sourcePlayerId) {
        const total = ((parent.locals.trickResolveTotal as number | undefined) ?? 0) + 1;
        parent.locals.trickResolveTotal = total;
        if (frame.canceled) {
          parent.locals.trickResolveCanceled =
            ((parent.locals.trickResolveCanceled as number | undefined) ?? 0) + 1;
        }
        const canceledCount = (parent.locals.trickResolveCanceled as number | undefined) ?? 0;
        parent.locals.lastTrickCanceled = canceledCount === total;
        break;
      }
    }
  }

  const checkEmptyHandWin = (candidateId: PlayerId): void => {
    if (frame.locals.wushuangPenalized === true) return;
    const candidate = findPlayer(state, candidateId);
    if (!candidate || candidate.hasLeftGame || candidate.hand.length !== 0) return;
    const entry = {
      candidatePlayerId: candidate.id,
      lastPlayedCard: event.type === 'PLAY_CARD' ? event.cards[event.cards.length - 1] : undefined,
      lastTrickCanceled: frame.canceled || frame.locals.lastTrickCanceled === true,
    };
    // 决战仍在进行时，响应出牌清空手牌不能立即结算胜利，需延后到决战结束。
    if (
      state.challenge?.active === true &&
      !(frame.canceled || frame.locals.lastTrickCanceled === true)
    ) {
      queuePendingWinCheck(state, entry);
      return;
    }
    helpers.pushEvent({ type: 'CHECK_WIN', reason: 'empty_hand', ...entry });
  };

  if (event.type === 'PLAY_CARD') checkEmptyHandWin(event.playerId);
  if (event.type === 'DISCARD_CARDS') checkEmptyHandWin(event.playerId);

  if (
    event.type === 'TURN_START' &&
    frame.locals.pendingActionAfterLightning === true &&
    state.phase === 'playing' &&
    state.winner === null
  ) {
    const player = findPlayer(state, state.currentPlayerId);
    if (player && !player.hasLeftGame) {
      if (state.challenge?.active) {
        helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: state.currentPlayerId });
      } else {
        state.turnPhase = 'PRE_PLAY';
        helpers.pushEvent({ type: 'PRE_PLAY', playerId: state.currentPlayerId });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Drain loop
// ---------------------------------------------------------------------------

/**
 * Drive the resolution stack until it is empty, a prompt is raised or the match
 * ends. Frames advance strictly BEFORE -> RESPONSE -> APPLY -> AFTER -> CLEANUP;
 * a hook that raises a prompt or pushes a child event yields immediately so the
 * child (LIFO) resolves first.
 */
export function drainStack(
  state: EngineState,
  registry: EngineRegistry,
  maxSteps = MAX_STACK_STEPS,
): void {
  const helpers = createEngineHelpers(state, registry);
  let steps = 0;

  while (state.phase === 'playing' && state.pendingPrompt === null && state.winner === null) {
    steps += 1;
    if (steps > maxSteps) throw new Error('Resolution stack overflow');

    if (state.stack.length === 0) {
      resumeTurnFlow(state, registry, helpers);
      if (
        state.pendingPrompt !== null ||
        state.stack.length === 0 ||
        state.phase !== 'playing' ||
        state.winner !== null
      ) {
        break;
      }
      continue;
    }

    const frame = state.stack[state.stack.length - 1]!;
    const phase = PHASES[frame.cursor];
    if (phase === undefined) {
      state.stack.pop();
      continue;
    }
    frame.phase = phase;

    const depthBefore = state.stack.length;
    let interrupted = false;

    for (const hook of registry.hooks) {
      if (hook.phase !== phase) continue;
      if (!hook.eventTypes.includes(frame.event.type)) continue;
      if (frame.resolvedTriggerIds.includes(hook.id)) continue;
      if (!hook.when(state, frame, helpers)) continue;

      frame.resolvedTriggerIds.push(hook.id);
      hook.run(state, frame, helpers);

      if (
        state.pendingPrompt !== null ||
        state.stack.length > depthBefore ||
        state.phase !== 'playing' ||
        state.winner !== null
      ) {
        interrupted = true;
        break;
      }
    }

    if (interrupted) continue;

    if (phase === 'APPLY') {
      if (!frame.canceled) applyEvent(state, registry, frame, helpers);
      frame.cursor += 1;
      continue;
    }

    if (phase === 'CLEANUP') {
      finishFrame(state, registry, frame, helpers);
      continue;
    }

    frame.cursor += 1;
  }
}

// ---------------------------------------------------------------------------
// Action dispatch
// ---------------------------------------------------------------------------

type Outcome = { ok: true } | { ok: false; error: string };

const VALID_MONO_COLORS: readonly MonoColor[] = ['red', 'yellow', 'blue', 'green'];

/**
 * Strict server-side validation of the optional play payload: `chosenColor` must be a
 * known mono colour and every `targetIds` entry must be a living player in this match.
 */
function validatePlayPayload(
  state: EngineState,
  action: { chosenColor?: MonoColor; targetIds?: PlayerId[] },
): string | null {
  if (action.chosenColor !== undefined && !VALID_MONO_COLORS.includes(action.chosenColor)) {
    return `Invalid chosenColor: ${String(action.chosenColor)}`;
  }
  if (action.targetIds !== undefined) {
    for (const targetId of action.targetIds) {
      const target = findPlayer(state, targetId);
      if (!target) return `Target player not found: ${targetId}`;
      if (target.hasLeftGame) return `Target player has left the game: ${targetId}`;
    }
  }
  return null;
}

function playSingleCard(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
  action: Extract<ClientAction, { type: 'PLAY_CARD' }>,
  countTowardsTurnPlay: boolean,
): Outcome {
  const player = findPlayer(state, action.playerId);
  if (!player) return { ok: false, error: `Player not found: ${action.playerId}` };

  const payloadError = validatePlayPayload(state, action);
  if (payloadError !== null) return { ok: false, error: payloadError };

  const card = player.hand.find((entry) => entry.uid === action.cardUid);
  if (!card) return { ok: false, error: `Card not in hand: ${action.cardUid}` };

  // Strict server-side validation: legality is decided here, never by the client.
  if (!queryCanPlayCard(state, registry, player.id, card)) {
    return { ok: false, error: `Card cannot be played now: ${card.slug}` };
  }
  const view = queryCardView(state, registry, player.id, card);
  if (
    action.asSlug !== undefined &&
    action.asSlug !== card.slug &&
    action.asSlug !== view.slug &&
    !view.asSlugs.includes(action.asSlug)
  ) {
    return { ok: false, error: `Card ${card.slug} cannot be played as ${action.asSlug}` };
  }

  helpers.pushEvent({
    type: 'PLAY_CARD',
    playerId: player.id,
    cardUids: [card.uid],
    cards: [card],
    asSlug: action.asSlug ?? card.slug,
    effectiveView: view,
    chosenColor: action.chosenColor,
    targetIds: action.targetIds,
    countTowardsTurnPlay,
    isVirtual: false,
  });
  return { ok: true };
}

function playCombo(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
  action: Extract<ClientAction, { type: 'PLAY_COMBO' }>,
  countTowardsTurnPlay: boolean,
): Outcome {
  const player = findPlayer(state, action.playerId);
  if (!player) return { ok: false, error: `Player not found: ${action.playerId}` };

  const payloadError = validatePlayPayload(state, action);
  if (payloadError !== null) return { ok: false, error: payloadError };

  if (action.cardUids.length === 0) return { ok: false, error: 'PLAY_COMBO requires cardUids' };
  if (new Set(action.cardUids).size !== action.cardUids.length) {
    return { ok: false, error: 'Illegal combo play' };
  }

  const legalCombo = queryPlayableCombos(state, registry, player.id).some((combo) => {
    if (combo.asSlug !== action.asSlug) return false;
    if (combo.cardUids.length !== action.cardUids.length) return false;
    const wanted = new Set(combo.cardUids);
    return action.cardUids.every((uid) => wanted.has(uid));
  });
  if (!legalCombo) return { ok: false, error: 'Illegal combo play' };

  const cards: CardInstance[] = [];
  for (const uid of action.cardUids) {
    const card = player.hand.find((entry) => entry.uid === uid);
    if (!card) return { ok: false, error: `Card not in hand: ${uid}` };
    cards.push(card);
  }

  const lastCard = cards[cards.length - 1]!;
  helpers.pushEvent({
    type: 'PLAY_CARD',
    playerId: player.id,
    cardUids: [...action.cardUids],
    cards,
    asSlug: action.asSlug,
    effectiveView: queryCardView(state, registry, player.id, lastCard),
    chosenColor: action.chosenColor,
    targetIds: action.targetIds,
    countTowardsTurnPlay,
    isVirtual: true,
  });
  return { ok: true };
}

function activateSkill(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
  action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>,
): Outcome {
  const player = findPlayer(state, action.playerId);
  if (!player) return { ok: false, error: `Player not found: ${action.playerId}` };

  const plugin = registry.skills.get(action.skillId);
  const active = plugin?.activeSkill;
  if (!plugin || !active) {
    return { ok: false, error: `Skill is not activatable: ${action.skillId}` };
  }
  if (player.lostSkills.includes(action.skillId)) {
    return { ok: false, error: `Skill is lost: ${action.skillId}` };
  }
  if (!active.canActivate(state, action.playerId, helpers)) {
    return { ok: false, error: `Skill cannot be activated now: ${action.skillId}` };
  }

  active.onActivate(state, action, helpers);
  if (active.isLimited === true || plugin.type === 'limited') {
    helpers.markLimitedSkillUsed(action.playerId, action.skillId);
  }
  return { ok: true };
}

function handleTurnAction(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
  action: ClientAction,
): Outcome {
  switch (action.type) {
    case 'PLAY_CARD':
      return playSingleCard(state, registry, helpers, action, true);

    case 'PLAY_COMBO':
      return playCombo(state, registry, helpers, action, true);

    case 'DRAW_CARD': {
      const hasActed =
        state.turnState.playedCardCount > 0 ||
        state.turnState.drewCardCount > 0 ||
        state.turnState.custom.allowFreePass === true;
      if (hasActed) {
        return { ok: false, error: 'Already played or drew in this turn' };
      }
      helpers.pushEvent({
        type: 'DRAW_CARDS',
        playerId: action.playerId,
        count: 1,
        cause: 'turn_draw',
      });
      return { ok: true };
    }

    case 'ACTIVATE_SKILL':
      return activateSkill(state, registry, helpers, action);

    case 'PASS': {
      const hasActed =
        state.turnState.playedCardCount > 0 ||
        state.turnState.drewCardCount > 0 ||
        state.turnState.custom.allowFreePass === true;
      state.turnState.extraPlaysAllowed = 0;
      state.turnState.custom.afterDrawPassed = true;
      if (!hasActed) {
        // 本轮未响应上张牌且未摸牌时，按规则必须摸 1 张牌后再结束回合
        helpers.pushEvent({
          type: 'DRAW_CARDS',
          playerId: action.playerId,
          count: 1,
          cause: 'turn_draw',
        });
      }
      return { ok: true };
    }

    default:
      return { ok: false, error: `Action ${action.type} is not valid in the turn action window` };
  }
}

function advanceDuelResponder(challenge: ChallengeState, responderId: PlayerId): void {
  const participants = challenge.duelParticipants;
  if (!participants) return;
  const [first, second] = participants;
  const other = responderId === first ? second : responderId === second ? first : undefined;
  if (other) challenge.duelResponderId = other;
}

function handleRespondChallenge(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
  action: ClientAction,
  promptPlayerId: PlayerId,
): Outcome {
  switch (action.type) {
    case 'PLAY_CARD': {
      const player = findPlayer(state, action.playerId);
      const card = player?.hand.find((entry) => entry.uid === action.cardUid);
      if (!player || !card) {
        return { ok: false, error: `Card not in hand: ${action.cardUid}` };
      }
      if (!queryCanPlayCard(state, registry, action.playerId, card)) {
        return { ok: false, error: `Card cannot be played in challenge: ${card.slug}` };
      }
      const view = queryCardView(state, registry, action.playerId, card);
      const isWeijisifu =
        action.asSlug === 'weijisifu' ||
        view.slug === 'weijisifu' ||
        view.asSlugs.includes('weijisifu');

      const outcome = playSingleCard(state, registry, helpers, action, false);
      if (!outcome.ok) return outcome;
      const challenge = state.challenge;
      // 【危机四伏】是可被【无懈可击】抵消的锦囊牌，其对决战状态与轮次交替的推进
      // 必须延迟到 RESOLVE_TRICK 实际生效时执行，不可在此提前改写。
      if (challenge?.active && !isWeijisifu) {
        challenge.lastCardSlug = action.asSlug ?? card.slug;
        if (challenge.kind === 'duel') advanceDuelResponder(challenge, action.playerId);
      }
      return outcome;
    }

    case 'PLAY_COMBO': {
      if (state.challenge?.onlyWeijisifuAllowed) {
        return { ok: false, error: 'Only weijisifu is allowed in the current challenge' };
      }
      const outcome = playCombo(state, registry, helpers, action, false);
      if (!outcome.ok) return outcome;
      const challenge = state.challenge;
      if (challenge?.active) {
        challenge.lastCardSlug = action.asSlug;
        if (challenge.kind === 'duel') advanceDuelResponder(challenge, action.playerId);
      }
      return outcome;
    }

    case 'ACTIVATE_SKILL':
      return activateSkill(state, registry, helpers, action);

    case 'PASS': {
      const challenge = state.challenge;
      if (!challenge) return { ok: true };

      // 决战中只要还有合法牌或合法连招，就必须响应而不是放弃。
      const responder = findPlayer(state, promptPlayerId);
      if (
        responder &&
        !responder.hasLeftGame &&
        (responder.hand.some((card) => queryCanPlayCard(state, registry, responder.id, card)) ||
          queryPlayableCombos(state, registry, responder.id).length > 0)
      ) {
        return {
          ok: false,
          error: 'Must respond to challenge when a legal card or combo is available',
        };
      }

      const victimId =
        challenge.kind === 'duel' ? challenge.duelResponderId ?? promptPlayerId : promptPlayerId;
      if (challenge.penalty > 0) {
        const sourceCardSlug =
          challenge.kind === 'duel'
            ? 'jue_dou'
            : challenge.onlyWeijisifuAllowed
              ? 'weijisifu'
              : 'jiu_sha';
        helpers.pushEvent({
          type: 'DRAW_CARDS',
          playerId: victimId,
          count: challenge.penalty,
          cause: challenge.kind === 'duel' ? 'duel_penalty' : 'challenge_penalty',
          sourcePlayerId: challenge.sourcePlayerId,
          sourceCardSlug,
          sourceCard: state.baseCard.card ?? undefined,
        });
      }
      if (challenge.kind === 'duel') {
        state.turnState.forcedNextPlayerId = getNextPlayerId(state, victimId);
      }
      state.challenge = null;
      return { ok: true };
    }

    default:
      return {
        ok: false,
        error: `Action ${action.type} is not valid in the challenge response window`,
      };
  }
}

function applyAction(
  state: EngineState,
  registry: EngineRegistry,
  helpers: EngineHelpers,
  action: ClientAction,
): Outcome {
  // Anytime actions do not consume a prompt.
  if (action.type === 'DECLARE_WUSHUANG') {
    const result = applyDeclareWushuang(state, registry, action.playerId);
    if (!result.ok) return { ok: false, error: result.error ?? 'Cannot declare wushuang' };

    // Synchronously dispatch PLAYER_WUSHUANG hooks (夏侯渊【神速】/吕蒙【博图】/张辽【突袭】)
    // without disturbing any currently suspended turn prompt.
    const declarer = findPlayer(state, action.playerId);
    const reason: 'normal' | 'shensu' | 'botu' =
      declarer && declarer.hand.length === 2 && playerHasActiveSkill(state, action.playerId, 'xiahouyuan.shensu')
        ? 'shensu'
        : declarer &&
            playerHasActiveSkill(state, action.playerId, 'lvmeng.botu') &&
            isBotuDeclarePattern(state, registry, action.playerId, declarer)
          ? 'botu'
          : 'normal';
    state.nextEventSeq += 1;
    const frameId = `ev_${state.nextEventSeq}`;
    const wushuangEvent: GameEvent = {
      id: frameId,
      type: 'PLAYER_WUSHUANG',
      playerId: action.playerId,
      reason,
    };
    const syntheticFrame: ResolutionFrame = {
      frameId,
      event: wushuangEvent,
      phase: 'AFTER',
      cursor: 3,
      canceled: false,
      locals: {},
      resolvedTriggerIds: [],
    };
    for (const phase of ['BEFORE', 'AFTER'] as const) {
      syntheticFrame.phase = phase;
      for (const hook of registry.hooks) {
        if (hook.phase !== phase) continue;
        if (!hook.eventTypes.includes('PLAYER_WUSHUANG')) continue;
        if (!hook.when(state, syntheticFrame, helpers)) continue;
        hook.run(state, syntheticFrame, helpers);
      }
    }
    return { ok: true };
  }

  if (action.type === 'CATCH_WUSHUANG') {
    const result = applyCatchWushuang(state, action.playerId, action.targetId);
    if (!result.ok) return { ok: false, error: result.error ?? 'Cannot catch wushuang' };

    // Anytime catch must resolve its 2-card penalty (and any reactive hooks like
    // 夏侯惇【刚烈】) immediately, even while another player's prompt is open.
    const savedPrompt = state.pendingPrompt;
    const savedContinuation = state.pendingContinuation;
    const baseDepth = state.stack.length;
    state.pendingPrompt = null;
    state.pendingContinuation = null;

    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: action.targetId,
      count: result.penaltyCount,
      cause: 'wushuang_penalty',
      sourcePlayerId: action.playerId,
    });

    // Drain only the frames added by this catch so the underlying turn frame is untouched.
    let subSteps = 0;
    while (
      state.phase === 'playing' &&
      state.winner === null &&
      state.pendingPrompt === null &&
      state.stack.length > baseDepth
    ) {
      subSteps += 1;
      if (subSteps > MAX_STACK_STEPS) throw new Error('Resolution stack overflow');
      const frame = state.stack[state.stack.length - 1]!;
      const phase = PHASES[frame.cursor];
      if (phase === undefined) {
        state.stack.pop();
        continue;
      }
      frame.phase = phase;
      const depthBefore = state.stack.length;
      let interrupted = false;
      for (const hook of registry.hooks) {
        if (hook.phase !== phase) continue;
        if (!hook.eventTypes.includes(frame.event.type)) continue;
        if (frame.resolvedTriggerIds.includes(hook.id)) continue;
        if (!hook.when(state, frame, helpers)) continue;
        frame.resolvedTriggerIds.push(hook.id);
        hook.run(state, frame, helpers);
        if (state.pendingPrompt !== null || state.stack.length !== depthBefore || state.winner !== null) {
          interrupted = true;
          break;
        }
      }
      if (interrupted) continue;
      if (phase === 'APPLY') {
        if (!frame.canceled) applyEvent(state, registry, frame, helpers);
        if (state.pendingPrompt !== null || state.stack.length !== depthBefore || state.winner !== null) {
          continue;
        }
      }
      if (phase === 'CLEANUP') {
        finishFrame(state, registry, frame, helpers);
        continue;
      }
      frame.cursor += 1;
    }

    if (state.pendingPrompt === null && state.phase === 'playing' && state.winner === null) {
      state.pendingPrompt = savedPrompt;
      state.pendingContinuation = savedContinuation;
    }
    return { ok: true };
  }

  const prompt = state.pendingPrompt;
  const continuation = state.pendingContinuation;
  if (!prompt || !continuation) {
    return { ok: false, error: 'No pending prompt for this action' };
  }
  if (action.playerId !== prompt.playerId) {
    return { ok: false, error: `Action player ${action.playerId} does not match prompt player ${prompt.playerId}` };
  }
  if ('promptId' in action && action.promptId !== undefined && action.promptId !== prompt.id) {
    return { ok: false, error: `Prompt id mismatch: ${action.promptId} != ${prompt.id}` };
  }
  if (action.type === 'PASS' && prompt.kind !== 'TURN_ACTION' && prompt.canPass === false) {
    return { ok: false, error: `Cannot pass mandatory prompt: ${prompt.kind}` };
  }

  state.pendingPrompt = null;
  state.pendingContinuation = null;

  const frame = continuation.frameId
    ? state.stack.find((entry) => entry.frameId === continuation.frameId)
    : undefined;

  if (continuation.handlerKey === TURN_ACTION_HANDLER_KEY) {
    return handleTurnAction(state, registry, helpers, action);
  }
  if (continuation.handlerKey === RESPOND_CHALLENGE_HANDLER_KEY) {
    return handleRespondChallenge(state, registry, helpers, action, prompt.playerId);
  }

  const handler = registry.continuations.get(continuation.handlerKey);
  if (!handler) {
    return { ok: false, error: `Unknown continuation handler: ${continuation.handlerKey}` };
  }
  handler.handle(state, action, continuation, frame, helpers);
  return { ok: true };
}

/**
 * Validate and apply one client action on a clone of `state`, then drain the
 * resulting events. Failure never mutates the caller's state.
 */
export function dispatchAction(
  state: EngineState,
  registry: EngineRegistry,
  action: ClientAction,
): DispatchResult {
  const nextState = structuredClone(state);
  const baseLogCount = nextState.logs.length;

  try {
    const helpers = createEngineHelpers(nextState, registry);
    const outcome = applyAction(nextState, registry, helpers, action);
    if (!outcome.ok) {
      return { ok: false, error: outcome.error, state, newLogs: [] };
    }

    drainStack(nextState, registry);
    return { ok: true, state: nextState, newLogs: nextState.logs.slice(baseLogCount) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      state,
      newLogs: [],
    };
  }
}
