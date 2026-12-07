import type { PlayerId } from '@u3k/protocol';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const HUOSHOU_SKILL_ID = 'menghuo.huoshou';
const ZAIQI_SKILL_ID = 'menghuo.zaiqi';

/** Interaction ids authored in `interactions.ts`; sandbox toggles flip these. */
const HUOSHOU_IMMUNE_RULE_ID = 'interact:menghuo.huoshou:immune_nanman';
const HUOSHOU_REDIRECT_RULE_ID = 'interact:menghuo.huoshou:redirect_nanman_turn';

const NANMAN_SLUG = 'nanmanruqin';

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

/** The Menghuo still participating in the match (锁定技 works for its owner only). */
function findMenghuo(state: EngineState, helpers: EngineHelpers): PlayerId | null {
  const player = state.players.find(
    (candidate) => !candidate.hasLeftGame && helpers.hasActiveSkill(candidate.id, HUOSHOU_SKILL_ID),
  );
  return player?.id ?? null;
}

// ---------------------------------------------------------------------------
// 祸首：锁定技，【南蛮入侵】对你无效。结算后，从你开始出牌
// ---------------------------------------------------------------------------

/**
 * BEFORE hook on each per-target 南蛮入侵 resolution: cancel it outright, so
 * Menghuo is never asked for a 杀 and never draws the 1-card penalty.
 */
const HUOSHOU_IMMUNE_HOOK: EventHook = {
  id: 'skill:menghuo.huoshou:immune_nanman',
  sourceId: HUOSHOU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['RESOLVE_TRICK'],
  priority: 5,
  when(_state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK') return false;
    if (event.trickSlug !== NANMAN_SLUG) return false;
    if (!event.targetId) return false;
    if (!helpers.isRuleEnabled(HUOSHOU_IMMUNE_RULE_ID)) return false;
    return helpers.hasActiveSkill(event.targetId, HUOSHOU_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK' || !event.targetId) return;

    frame.canceled = true;
    frame.cancelReason = HUOSHOU_SKILL_ID;

    const target = findPlayer(state, event.targetId);
    helpers.addLog({
      type: 'skill',
      actorId: event.targetId,
      targetIds: [event.targetId],
      text: `${target?.name ?? event.targetId}【祸首】：不受【${event.trickCard.nameCn}】影响`,
      effectSource: HUOSHOU_SKILL_ID,
    });
  },
};

/**
 * AFTER hook on the 南蛮入侵 cast itself: it runs only once every per-target
 * child frame has finished, so the next turn is forced to start from Menghuo.
 */
const HUOSHOU_REDIRECT_HOOK: EventHook = {
  id: 'skill:menghuo.huoshou:redirect_nanman_turn',
  sourceId: HUOSHOU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 15,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return false;
    // 被【无懈可击】完全抵消的【南蛮入侵】不触发祸首的轮次重定向。
    if (frame.canceled || frame.locals.lastTrickCanceled === true) return false;
    if (event.asSlug !== NANMAN_SLUG) return false;
    if (!helpers.isRuleEnabled(HUOSHOU_REDIRECT_RULE_ID)) return false;
    return findMenghuo(state, helpers) !== null;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;

    const menghuoId = findMenghuo(state, helpers);
    if (!menghuoId) return;

    state.turnState.forcedNextPlayerId = menghuoId;

    const menghuo = findPlayer(state, menghuoId);
    helpers.addLog({
      type: 'skill',
      actorId: menghuoId,
      text: `【${event.cards[event.cards.length - 1]?.nameCn ?? '南蛮入侵'}】结算完毕，${menghuo?.name ?? menghuoId}【祸首】从自己开始出牌`,
      effectSource: HUOSHOU_SKILL_ID,
    });
  },
};

const HUOSHOU_SKILL: SkillPlugin = {
  id: HUOSHOU_SKILL_ID,
  generalSlug: 'menghuo',
  name: '祸首',
  type: 'locked',
  desc: '锁定技，【南蛮入侵】对你无效。结算后，从你开始出牌。',
  hooks: [HUOSHOU_IMMUNE_HOOK, HUOSHOU_REDIRECT_HOOK],
};

// ---------------------------------------------------------------------------
// 再起：限定技，出牌前展示牌堆顶一张牌，然后弃置所有同色牌
// ---------------------------------------------------------------------------

function revealedColor(event: Extract<ResolutionFrame['event'], { type: 'REVEAL_TOP_DECK' }>): string | null {
  const revealed = event.revealedCards?.[0];
  if (!revealed || revealed.baseColor === 'wild') return null;
  return revealed.baseColor;
}

/** Same-colour hand cards of Menghuo (mono faces only; wild never matches). */
function sameColorHandUids(state: EngineState, playerId: PlayerId, color: string): string[] {
  const player = findPlayer(state, playerId);
  if (!player) return [];
  return player.hand
    .filter((card) => card.baseColor === color)
    .map((card) => card.uid);
}

const ZAIQI_REVEAL_HOOK: EventHook = {
  id: 'skill:menghuo.zaiqi:discard_same_color',
  sourceId: ZAIQI_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['REVEAL_TOP_DECK'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'REVEAL_TOP_DECK') return false;
    if (event.purpose !== 'zaiqi') return false;
    if (event.sourceEffectId !== ZAIQI_SKILL_ID) return false;
    return helpers.hasActiveSkill(event.playerId, ZAIQI_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'REVEAL_TOP_DECK') return;

    const color = revealedColor(event);
    if (color === null) return;

    const cardUids = sameColorHandUids(state, event.playerId, color);
    if (cardUids.length === 0) return;

    helpers.addLog({
      type: 'skill',
      actorId: event.playerId,
      text: `【再起】弃置 ${cardUids.length} 张${color}色手牌`,
      effectSource: ZAIQI_SKILL_ID,
    });

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId: event.playerId,
      cardUids,
      cause: 'skill',
      sourcePlayerId: event.playerId,
      sourceEffectId: ZAIQI_SKILL_ID,
    });
  },
};

const ZAIQI_SKILL: SkillPlugin = {
  id: ZAIQI_SKILL_ID,
  generalSlug: 'menghuo',
  name: '再起',
  type: 'limited',
  desc: '限定技，出牌前，你可以展示牌堆顶一张牌，然后弃置所有同色牌。',
  hooks: [ZAIQI_REVEAL_HOOK],
  activeSkill: {
    skillId: ZAIQI_SKILL_ID,
    name: '再起',
    desc: '限定技，出牌前，你可以展示牌堆顶一张牌，然后弃置所有同色牌。',
    isLimited: true,
    canActivate(state, playerId, helpers) {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (!helpers.hasActiveSkill(playerId, ZAIQI_SKILL_ID)) return false;
      if (player.usedLimitedSkills.includes(ZAIQI_SKILL_ID)) return false;
      if (state.turnState.playedCardCount !== 0) return false;
      if (state.turnState.drewCardCount !== 0) return false;

      return true;
    },
    onActivate(state, action, helpers) {
      helpers.markLimitedSkillUsed(action.playerId, ZAIQI_SKILL_ID);
      // 再起为出牌前限定技，弃牌结算后仍可正常出牌
      state.turnState.extraPlaysAllowed += 1;
      helpers.addLog({
        type: 'skill',
        actorId: action.playerId,
        text: `【再起】展示牌堆顶一张牌`,
        effectSource: ZAIQI_SKILL_ID,
      });
      helpers.pushEvent({
        type: 'REVEAL_TOP_DECK',
        playerId: action.playerId,
        count: 1,
        purpose: 'zaiqi',
        sourceEffectId: ZAIQI_SKILL_ID,
      });
    },
  },
};

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const MENGHUO_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['menghuo']!,
  skills: [HUOSHOU_SKILL, ZAIQI_SKILL],
};
