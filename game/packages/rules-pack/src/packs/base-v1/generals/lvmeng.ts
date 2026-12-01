import type { PlayerId } from '@u3k/protocol';
import type { PlayerState } from '@u3k/engine';

import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const LVMENG_SLUG = 'lvmeng';
const BOTU_SKILL_ID = 'lvmeng.botu';
const BOTU_ARMED_FLAG = 'botuArmed';
const BOTU_ARMED_TURN_FLAG = 'botuArmedTurn';
const BOTU_RESOLVED_FLAG = 'botuResolved';

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

function viewHasSlug(view: { slug: string; asSlugs: string[] }, slug: string): boolean {
  return view.slug === slug || view.asSlugs.includes(slug);
}

/**
 * 【博图】牌型：手牌非空，全部为非【酒杀】的【杀】，且有效颜色互不相同、
 * 属性互不相同。Mirrors the engine's `isBotuDeclarePattern` so the plugin can
 * re-check the pattern on later turns (the engine only exposes it internally).
 */
function isBotuHand(state: EngineState, helpers: EngineHelpers, playerId: PlayerId): boolean {
  const player = findPlayer(state, playerId);
  if (!player || player.hand.length === 0) return false;

  const views = player.hand.map((card) => helpers.queryCardView(playerId, card));
  const allSha = views.every(
    (view) =>
      !viewHasSlug(view, 'jiu_sha') &&
      (viewHasSlug(view, 'sha') || view.tags.includes('sha')),
  );
  if (!allSha) return false;

  const colors = new Set(views.map((view) => view.color));
  const elements = new Set(views.map((view) => view.element ?? 'none'));
  return colors.size === views.length && elements.size === views.length;
}

/** 酒 + 同色【杀】 counts as a playable combo when no challenge is running. */
function hasPlayableJiuShaCombo(
  state: EngineState,
  helpers: EngineHelpers,
  playerId: PlayerId,
): boolean {
  if (state.challenge?.active === true) return false;
  const player = findPlayer(state, playerId);
  if (!player) return false;

  const views = player.hand.map((card) => ({
    card,
    view: helpers.queryCardView(playerId, card),
  }));
  const jiuCards = views.filter((entry) => viewHasSlug(entry.view, 'jiu'));
  const shaCards = views.filter(
    (entry) => viewHasSlug(entry.view, 'sha') || entry.view.tags.includes('sha'),
  );

  return jiuCards.some(
    (jiu) =>
      helpers.canPlayCard(playerId, jiu.card) &&
      shaCards.some(
        (sha) =>
          sha.card.uid !== jiu.card.uid &&
          (jiu.view.color === 'wild' ||
            sha.view.color === 'wild' ||
            jiu.view.color === sha.view.color),
      ),
  );
}

/** “下回合若你可以出牌”：至少一张合法手牌，或存在可打出的组合。 */
function canStillAct(state: EngineState, helpers: EngineHelpers, playerId: PlayerId): boolean {
  const player = findPlayer(state, playerId);
  if (!player || player.hand.length === 0) return false;
  if (player.hand.some((card) => helpers.canPlayCard(playerId, card))) return true;
  return hasPlayableJiuShaCombo(state, helpers, playerId);
}

/**
 * AFTER(PLAYER_WUSHUANG): a qualifying 博图 declaration arms the win check for
 * the next turn. `botuArmedTurn` records the declaration turn so the deferred
 * TURN_START AFTER of the *same* turn (action prompts defer that phase) cannot
 * cash the check early.
 */
const BOTU_ARM_HOOK: EventHook = {
  id: 'hook:lvmeng.botu:arm',
  sourceId: BOTU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAYER_WUSHUANG'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.canceled) return false;
    const event = frame.event;
    if (event.type !== 'PLAYER_WUSHUANG') return false;
    if (!helpers.hasActiveSkill(event.playerId, BOTU_SKILL_ID)) return false;
    if (event.reason === 'botu') return true;
    return isBotuHand(state, helpers, event.playerId);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'PLAYER_WUSHUANG') return;
    const player = findPlayer(state, frame.event.playerId);
    if (!player) return;

    player.matchFlags[BOTU_ARMED_FLAG] = true;
    player.matchFlags[BOTU_ARMED_TURN_FLAG] = state.turnNumber;
    player.matchFlags[BOTU_RESOLVED_FLAG] = false;

    helpers.addLog({
      type: 'skill',
      actorId: player.id,
      text: '吕蒙【博图】已宣告“无双”，等待下回合判定。',
      effectSource: BOTU_SKILL_ID,
    });
  },
};

/**
 * BEFORE(TURN_START): if 吕蒙 declared 【博图】无双 out-of-turn (e.g. right after
 * playing down to distinct 杀 on the previous turn), arm it before TURN_ACTION
 * opens so this turn is treated as the following turn.
 */
const BOTU_BEFORE_TURN_START_HOOK: EventHook = {
  id: 'hook:lvmeng.botu:arm_before_turn',
  sourceId: BOTU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['TURN_START'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'TURN_START') return false;
    const player = findPlayer(state, frame.event.playerId);
    if (!player || player.hasLeftGame) return false;
    if (!helpers.hasActiveSkill(player.id, BOTU_SKILL_ID)) return false;
    return (
      player.matchFlags[BOTU_ARMED_FLAG] !== true &&
      player.matchFlags[BOTU_RESOLVED_FLAG] !== true &&
      player.wushuangDeclared === true &&
      player.hand.length > 1 &&
      isBotuHand(state, helpers, player.id)
    );
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'TURN_START') return;
    const player = findPlayer(state, frame.event.playerId);
    if (!player) return;

    player.matchFlags[BOTU_ARMED_FLAG] = true;
    player.matchFlags[BOTU_ARMED_TURN_FLAG] = state.turnNumber - 1;
    player.matchFlags[BOTU_RESOLVED_FLAG] = false;
    helpers.addLog({
      type: 'skill',
      actorId: player.id,
      text: '吕蒙【博图】已就绪，本回合可出牌即达成特殊胜利。',
      effectSource: BOTU_SKILL_ID,
    });
  },
};

/**
 * AFTER(TURN_START): on 吕蒙's next turn, if he can still act, he wins.
 *
 * The engine's DECLARE_WUSHUANG path currently emits no PLAYER_WUSHUANG event,
 * so the first TURN_START AFTER after a qualifying declaration also accepts the
 * live state (`wushuangDeclared` + a hand above the normal 无双 threshold that
 * still matches the 博图 pattern) and arms from there; the win itself is only
 * cashed on a later turn.
 */
const BOTU_TURN_START_HOOK: EventHook = {
  id: 'hook:lvmeng.botu:check_win',
  sourceId: BOTU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['TURN_START'],
  priority: 25,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'TURN_START') return false;
    const event = frame.event;

    const player = findPlayer(state, event.playerId);
    if (!player || player.hasLeftGame) return false;
    // A skipped turn (flip) resolves its child ADVANCE_TURN first; by the time
    // this stale frame reaches AFTER the turn already belongs to someone else.
    if (state.currentPlayerId !== player.id) return false;
    if (!helpers.hasActiveSkill(player.id, BOTU_SKILL_ID)) return false;

    if (player.matchFlags[BOTU_ARMED_FLAG] === true) return true;
    return (
      player.matchFlags[BOTU_RESOLVED_FLAG] !== true &&
      player.wushuangDeclared === true &&
      player.hand.length > 1 &&
      isBotuHand(state, helpers, player.id)
    );
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'TURN_START') return;
    const player = findPlayer(state, frame.event.playerId);
    if (!player) return;

    if (player.matchFlags[BOTU_ARMED_FLAG] !== true) {
      // Declared 无双 but the engine emitted no PLAYER_WUSHUANG: arm now and
      // cash the check from the next turn onwards.
      player.matchFlags[BOTU_ARMED_FLAG] = true;
      player.matchFlags[BOTU_ARMED_TURN_FLAG] = state.turnNumber;
      player.matchFlags[BOTU_RESOLVED_FLAG] = false;
      helpers.addLog({
        type: 'skill',
        actorId: player.id,
        text: '吕蒙【博图】已宣告“无双”，等待下回合判定。',
        effectSource: BOTU_SKILL_ID,
      });
      return;
    }

    const armedTurn = player.matchFlags[BOTU_ARMED_TURN_FLAG];
    if (typeof armedTurn === 'number' && state.turnNumber <= armedTurn) return;

    player.matchFlags[BOTU_ARMED_FLAG] = false;
    player.matchFlags[BOTU_RESOLVED_FLAG] = true;

    if (player.hasLeftGame) return;
    if (player.isFlipped) return;
    if (player.wushuangDeclared !== true) return;
    if (state.turnState.playedCardCount === 0 && !canStillAct(state, helpers, player.id)) return;

    helpers.addLog({
      type: 'skill',
      actorId: player.id,
      text: '吕蒙【博图】回合开始且可以出牌，达成特殊胜利。',
      effectSource: BOTU_SKILL_ID,
    });
    helpers.pushEvent({
      type: 'CHECK_WIN',
      candidatePlayerId: player.id,
      reason: 'botu',
      sourceEffectId: BOTU_SKILL_ID,
    });
  },
};

/**
 * Safety net: if the composed mode does not settle `CHECK_WIN(reason: 'botu')`
 * itself (uno-mode does), declare the 博图 win here and drop any queued prompt.
 */
const BOTU_CHECK_WIN_FALLBACK: EventHook = {
  id: 'hook:lvmeng.botu:fallback_win',
  sourceId: BOTU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['CHECK_WIN'],
  priority: 95,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'CHECK_WIN') return false;
    if (frame.event.reason !== 'botu') return false;
    if (frame.canceled || frame.event.prevented === true) return false;
    if (state.winner !== null || state.phase !== 'playing') return false;
    return helpers.hasActiveSkill(frame.event.candidatePlayerId, BOTU_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'CHECK_WIN') return;
    const candidateId = frame.event.candidatePlayerId;

    state.pendingPrompt = null;
    state.pendingContinuation = null;
    state.winner = {
      mode: state.mode,
      winnerIds: [candidateId],
      reason: '吕蒙【博图】达成特殊胜利',
    };
    state.phase = 'finished';

    helpers.addLog({
      type: 'win',
      actorId: candidateId,
      text: '吕蒙【博图】达成特殊胜利。',
      effectSource: BOTU_SKILL_ID,
    });
  },
};

const BOTU_SKILL: SkillPlugin = {
  id: BOTU_SKILL_ID,
  generalSlug: LVMENG_SLUG,
  name: '博图',
  type: 'normal',
  desc: '当你的手牌只有颜色及属性各不相同的【杀】时可以宣告“无双”，下回合若你可以出牌，则你赢得游戏。',
  hooks: [BOTU_ARM_HOOK, BOTU_TURN_START_HOOK, BOTU_CHECK_WIN_FALLBACK, BOTU_BEFORE_TURN_START_HOOK],
};

export const LVMENG_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[LVMENG_SLUG]!,
  skills: [BOTU_SKILL],
};
