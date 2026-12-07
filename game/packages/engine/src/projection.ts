import type {
  CardInstance,
  ChallengeState,
  MaskedStateView,
  PendingPrompt,
  PlayerId,
  PlayerPublicView,
  PromptKind,
} from '@u3k/protocol';

import type { EngineState, PlayerState } from './types.js';

export interface ProjectStateOptions {
  /** Sandbox/debug mode: reveal every hand, identity and prompt. */
  includeDebug?: boolean;
  /** How many trailing log entries to expose (default 50, 0 disables logs). */
  recentLogLimit?: number;
}

export const DEFAULT_RECENT_LOG_LIMIT = 50;

/**
 * Generic, leak-free description of what kind of input the table is waiting on.
 * Prompt titles/descriptions are deliberately not used: they can name the trick,
 * the cards or the opponent involved.
 */
const PROMPT_WAITING_LABEL: Record<PromptKind, string> = {
  TURN_ACTION: '回合行动',
  CHOOSE_COLOR: '选择颜色',
  CHOOSE_TARGET: '选择目标',
  CHOOSE_CARDS: '选择手牌',
  RESPOND_CHALLENGE: '响应决战',
  RESPOND_WUXIE: '响应锦囊',
  RESPOND_NANMAN: '响应南蛮入侵',
  RESPOND_SUBSTITUTE: '请求代替出牌',
  RESPOND_YES_NO: '选择是/否',
  REORDER_CARDS: '调整牌序',
  RESPOND_PREVENT_WIN: '阻止胜利结算',
};

function cloneMarkers(markers: Record<string, CardInstance[]>): Record<string, CardInstance[]> {
  const cloned: Record<string, CardInstance[]> = {};
  for (const [key, cards] of Object.entries(markers)) {
    cloned[key] = [...cards];
  }
  return cloned;
}

function isHandRevealedTo(state: EngineState, viewerId: PlayerId | null, ownerId: PlayerId): boolean {
  if (viewerId === null) return false;
  return state.turnState.revealedHandsTo?.[viewerId]?.includes(ownerId) === true;
}

function projectPlayer(
  state: EngineState,
  viewerId: PlayerId | null,
  player: PlayerState,
  includeDebug: boolean,
): PlayerPublicView {
  const isSelf = viewerId !== null && viewerId === player.id;
  const canSeeHand = isSelf || includeDebug || isHandRevealedTo(state, viewerId, player.id);
  const canSeeIdentity = player.identityRevealed === true || isSelf || includeDebug;

  const cardsLen = player.lightningCards?.length ?? 0;
  const hasLightning = player.hasLightning || cardsLen > 0;
  const lightningCount = cardsLen > 0 ? cardsLen : hasLightning ? 1 : 0;

  const view: PlayerPublicView = {
    id: player.id,
    name: player.name,
    seatIndex: player.seatIndex,
    isBot: player.isBot,
    connected: player.connected,
    general: player.general,
    handCount: player.hand.length,
    isChained: player.isChained,
    isFlipped: player.isFlipped,
    hasLightning,
    lightningCount,
    hasLeftGame: player.hasLeftGame,
    wushuangDeclared: player.wushuangDeclared,
    wushuangVulnerable: player.wushuangVulnerable,
    markers: cloneMarkers(player.markers),
    usedLimitedSkills: [...player.usedLimitedSkills],
    lostSkills: [...player.lostSkills],
    identityRevealed: player.identityRevealed,
  };

  if (canSeeHand) view.visibleHand = [...player.hand];

  if (canSeeIdentity) {
    if (player.identity !== undefined) view.identity = player.identity;
    if (player.camp !== undefined) view.camp = player.camp;
  }

  return view;
}

function projectChallenge(challenge: ChallengeState | null): ChallengeState | null {
  if (!challenge) return null;
  return {
    ...challenge,
    ...(challenge.duelParticipants
      ? { duelParticipants: [...challenge.duelParticipants] as [PlayerId, PlayerId] }
      : {}),
  };
}

function waitingSummaryFor(state: EngineState, prompt: PendingPrompt): string {
  const waitFor = state.players.find((p) => p.id === prompt.playerId);
  const name = waitFor?.name ?? prompt.playerId;
  return `等待 ${name}（${PROMPT_WAITING_LABEL[prompt.kind]}）`;
}

/**
 * Build the per-viewer, anti-cheat masked snapshot of the engine state.
 *
 * Hidden information rules:
 * - `visibleHand` is only populated for the viewer themselves, for hands revealed
 *   by skills (e.g. Zhangliao [Tuxi] via `turnState.revealedHandsTo`), or in debug mode.
 * - `identity` / `camp` are only populated when publicly revealed, for the viewer
 *   themselves, or in debug mode.
 * - `pendingPrompt` is only populated for its target (or debug); other viewers get
 *   `null` plus `waitingForPlayerId` / a generic `waitingSummary`.
 */
export function projectStateForPlayer(
  state: EngineState,
  viewerId: PlayerId | null,
  options: ProjectStateOptions = {},
): MaskedStateView {
  const includeDebug = options.includeDebug === true;
  const requestedLimit = options.recentLogLimit ?? DEFAULT_RECENT_LOG_LIMIT;
  const recentLogLimit = Number.isFinite(requestedLimit) ? Math.max(0, Math.floor(requestedLimit)) : 0;

  const prompt = state.pendingPrompt;
  const promptVisible =
    prompt !== null && (includeDebug || (viewerId !== null && prompt.playerId === viewerId));

  const view: MaskedStateView = {
    matchId: state.matchId,
    seed: state.seed,
    mode: state.mode,
    policy: state.policy,
    phase: state.phase,
    turnNumber: state.turnNumber,
    direction: state.direction,
    currentPlayerId: state.currentPlayerId,
    deckCount: state.deck.length,
    discardCount: state.discardPile.length,
    topDiscard: state.discardPile.at(-1) ?? null,
    baseCard: { ...state.baseCard },
    challenge: projectChallenge(state.challenge),
    viewerId,
    players: state.players.map((player) => projectPlayer(state, viewerId, player, includeDebug)),
    pendingPrompt: promptVisible ? prompt : null,
    waitingForPlayerId: prompt?.playerId ?? null,
    recentLogs:
      recentLogLimit === 0 ? [] : state.logs.slice(Math.max(0, state.logs.length - recentLogLimit)),
    winner: state.winner,
  };

  if (!promptVisible && prompt) {
    view.waitingSummary = waitingSummaryFor(state, prompt);
  }

  if (includeDebug) {
    view.debugStackDepth = state.stack.length;
  }

  return view;
}
