import type { ClientAction, PlayerId } from '@u3k/protocol';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  PlayerState,
  ResolutionFrame,
  SkillPlugin,
} from '@u3k/engine';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const CAOREN_SLUG = 'caoren';
const JUSHOU_SKILL_ID = 'caoren.jushou';

const JUSHOU_USED_FLAG = 'jushouPendingDouble';
const JUSHOU_STAGED_INITIAL_FLAG = 'jushouPendingInitialBaseCard';
const JUSHOU_INITIAL_KEY = 'jushouInitialBaseCard';
const JUSHOU_FIRST_RESULT_KEY = 'jushouFirstResultBaseCard';

type BaseCardSnapshot = EngineState['baseCard'];

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

function isCaorenPlayer(state: EngineState, playerId: PlayerId): boolean {
  return findPlayer(state, playerId)?.general?.slug === CAOREN_SLUG;
}

function caorenOf(state: EngineState): PlayerState | undefined {
  return state.players.find((player) => player.general?.slug === CAOREN_SLUG && !player.hasLeftGame);
}

function snapshotBase(state: EngineState): BaseCardSnapshot {
  return { ...state.baseCard };
}

function readSnapshot(value: unknown): BaseCardSnapshot | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { card?: unknown; effectiveColor?: unknown; matchContent?: unknown };
  if (!('card' in candidate) || !('effectiveColor' in candidate)) return null;
  return { ...(candidate as BaseCardSnapshot) };
}

function logJushou(helpers: EngineHelpers, playerId: PlayerId, text: string): void {
  helpers.addLog({ type: 'skill', actorId: playerId, text, effectSource: JUSHOU_SKILL_ID });
}

/**
 * The snapshot must describe the base card the double-response turn opened on.
 * It is taken in a BEFORE TURN_START hook (player.matchFlags survives the
 * engine's `resetTurnTransientState`) and copied into
 * `turnState.custom['jushouInitialBaseCard']` as soon as the first response is
 * about to happen, because TURN_START itself resets `turnState`.
 */
function ensureInitialBaseCard(state: EngineState, caoren: PlayerState): void {
  if (state.turnState.custom[JUSHOU_INITIAL_KEY] !== undefined) return;

  const staged = readSnapshot(caoren.matchFlags[JUSHOU_STAGED_INITIAL_FLAG]);
  state.turnState.custom[JUSHOU_INITIAL_KEY] = staged ?? snapshotBase(state);
  delete caoren.matchFlags[JUSHOU_STAGED_INITIAL_FLAG];
}

/**
 * First response done: remember its base card, flip back to the opening base
 * card and reopen the action window for the second response.
 */
function completeFirstResponse(state: EngineState, caoren: PlayerState, helpers: EngineHelpers): void {
  ensureInitialBaseCard(state, caoren);

  state.turnState.custom[JUSHOU_FIRST_RESULT_KEY] = snapshotBase(state);
  state.turnState.doubleResponseStage = 2;

  const initial = readSnapshot(state.turnState.custom[JUSHOU_INITIAL_KEY]);
  if (initial !== null) state.baseCard = { ...initial };

  state.turnState.playedCardCount = 0;
  state.turnState.drewCardCount = 0;
  state.turnState.extraPlaysAllowed = Math.max(state.turnState.extraPlaysAllowed, 1);

  logJushou(helpers, caoren.id, `${caoren.name}【据守】完成第一次响应，恢复基准牌准备第二次响应`);
}

/** Second response done: hand the next player the base card of the first response. */
function completeSecondResponse(state: EngineState, caoren: PlayerState, helpers: EngineHelpers): void {
  const firstResult = readSnapshot(state.turnState.custom[JUSHOU_FIRST_RESULT_KEY]);
  if (firstResult !== null) state.baseCard = { ...firstResult };

  delete state.turnState.custom[JUSHOU_INITIAL_KEY];
  delete state.turnState.custom[JUSHOU_FIRST_RESULT_KEY];
  state.turnState.doubleResponseStage = 0;

  logJushou(helpers, caoren.id, `${caoren.name}【据守】完成第二次响应，下家按第一次响应后的基准牌行动`);
}

function isStageOne(state: EngineState, playerId: PlayerId): boolean {
  return state.turnState.doubleResponseStage === 1 && isCaorenPlayer(state, playerId);
}

// ---------------------------------------------------------------------------
// 据守 限定技（activeSkill）
// ---------------------------------------------------------------------------

const JUSHOU_ACTIVE_SKILL = {
  skillId: JUSHOU_SKILL_ID,
  name: '据守',
  desc: '限定技，你可以跳过此回合（将武将翻面），然后下一个回合需响应两次（下家响应第一次的结果）。',
  isLimited: true,
  canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
    const player = findPlayer(state, playerId);
    if (!player || player.hasLeftGame) return false;
    if (state.currentPlayerId !== playerId) return false;
    if (state.challenge?.active) return false;
    if (state.turnPhase !== 'ACTION') return false;
    if (state.turnState.playedCardCount !== 0) return false;
    if (state.turnState.drewCardCount !== 0) return false;
    if (state.turnState.doubleResponseStage !== undefined && state.turnState.doubleResponseStage !== 0) {
      return false;
    }
    if (player.usedLimitedSkills.includes(JUSHOU_SKILL_ID)) return false;
    return helpers.hasActiveSkill(playerId, JUSHOU_SKILL_ID);
  },
  onActivate(state: EngineState, action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>, helpers: EngineHelpers): void {
    const player = findPlayer(state, action.playerId);
    if (!player) return;

    helpers.markLimitedSkillUsed(action.playerId, JUSHOU_SKILL_ID);
    player.isFlipped = true;
    player.matchFlags[JUSHOU_USED_FLAG] = true;

    logJushou(helpers, player.id, `${player.name}【据守】跳过本回合并翻面，下回合将响应两次`);
    helpers.pushEvent({ type: 'TURN_END', playerId: player.id, sourceEffectId: JUSHOU_SKILL_ID });
  },
};

// ---------------------------------------------------------------------------
// 双响应流转 Hooks
// ---------------------------------------------------------------------------

/** BEFORE TURN_START: the flipped 曹仁 starts his double-response turn; stage the opening base card. */
const JUSHOU_SNAPSHOT_HOOK: EventHook = {
  id: 'skill:caoren.jushou:snapshot_turn_start',
  sourceId: JUSHOU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['TURN_START'],
  priority: 40,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event;
    if (event.type !== 'TURN_START') return false;
    const player = findPlayer(state, event.playerId);
    return (
      player !== undefined &&
      player.general?.slug === CAOREN_SLUG &&
      player.isFlipped &&
      player.matchFlags[JUSHOU_USED_FLAG] === true &&
      player.matchFlags[JUSHOU_STAGED_INITIAL_FLAG] === undefined
    );
  },
  run(state: EngineState, frame: ResolutionFrame): void {
    const event = frame.event;
    if (event.type !== 'TURN_START') return;
    const player = findPlayer(state, event.playerId);
    if (!player) return;
    player.matchFlags[JUSHOU_STAGED_INITIAL_FLAG] = snapshotBase(state);
  },
};

/** BEFORE a first response: freeze the turn-opening base card under the required turnState key. */
const JUSHOU_PREPARE_HOOK: EventHook = {
  id: 'skill:caoren.jushou:prepare_first_response',
  sourceId: JUSHOU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['PLAY_CARD', 'DRAW_CARDS', 'TURN_END'],
  priority: 40,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD' && event.type !== 'DRAW_CARDS' && event.type !== 'TURN_END') return false;
    return isStageOne(state, event.playerId);
  },
  run(state: EngineState, frame: ResolutionFrame): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD' && event.type !== 'DRAW_CARDS' && event.type !== 'TURN_END') return;
    const player = findPlayer(state, event.playerId);
    if (!player) return;
    ensureInitialBaseCard(state, player);
  },
};

/** AFTER PLAY_CARD: the first response was a card play. */
const JUSHOU_FIRST_PLAY_HOOK: EventHook = {
  id: 'skill:caoren.jushou:first_response_play',
  sourceId: JUSHOU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 45,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return false;
    return isStageOne(state, event.playerId);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;
    const player = findPlayer(state, event.playerId);
    if (!player) return;
    completeFirstResponse(state, player, helpers);
  },
};

/**
 * AFTER DRAW_CARDS: the first response was drawing. Only a direct turn draw
 * counts; draws caused by a resolving card are part of that card's response.
 */
const JUSHOU_FIRST_DRAW_HOOK: EventHook = {
  id: 'skill:caoren.jushou:first_response_draw',
  sourceId: JUSHOU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 45,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS' || event.cause !== 'turn_draw') return false;
    return isStageOne(state, event.playerId);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return;
    const player = findPlayer(state, event.playerId);
    if (!player) return;
    completeFirstResponse(state, player, helpers);
  },
};

/**
 * BEFORE TURN_END:
 * - stage 1 — the first response ended the turn without a card play; remember
 *   the result, restore the opening base card, cancel the TURN_END and reopen
 *   the action window for the second response.
 * - stage 2 — the second response is done; restore the first response's base
 *   card so the next player answers that one, then let the turn advance.
 */
const JUSHOU_TURN_END_HOOK: EventHook = {
  id: 'skill:caoren.jushou:turn_end',
  sourceId: JUSHOU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['TURN_END'],
  priority: 50,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event;
    if (event.type !== 'TURN_END') return false;
    if (!isCaorenPlayer(state, event.playerId)) return false;
    return state.turnState.doubleResponseStage === 1 || state.turnState.doubleResponseStage === 2;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'TURN_END') return;
    const player = findPlayer(state, event.playerId);
    if (!player) return;

    if (state.turnState.doubleResponseStage === 1) {
      completeFirstResponse(state, player, helpers);
      frame.canceled = true;
      frame.cancelReason = JUSHOU_SKILL_ID;
      return;
    }

    completeSecondResponse(state, player, helpers);
  },
};

const JUSHOU_SKILL: SkillPlugin = {
  id: JUSHOU_SKILL_ID,
  generalSlug: CAOREN_SLUG,
  name: '据守',
  type: 'limited',
  desc: '限定技，你可以跳过此回合（将武将翻面），然后下一个回合需响应两次（下家响应第一次的结果）。',
  activeSkill: JUSHOU_ACTIVE_SKILL,
  hooks: [
    JUSHOU_SNAPSHOT_HOOK,
    JUSHOU_PREPARE_HOOK,
    JUSHOU_FIRST_PLAY_HOOK,
    JUSHOU_FIRST_DRAW_HOOK,
    JUSHOU_TURN_END_HOOK,
  ],
};

export const CAOREN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[CAOREN_SLUG]!,
  skills: [JUSHOU_SKILL],
};
