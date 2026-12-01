import type { PlayerId } from '@u3k/protocol';
import { playerHasActiveSkill } from '@u3k/engine';
import type { PlayerState } from '@u3k/engine';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  PlayRuleModifier,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const XIAHOUYUAN_SLUG = 'xiahouyuan';
const SHENSU_SKILL_ID = 'xiahouyuan.shensu';

/** Pending 【神速】 double-play grant, consumed when the next own turn really starts. */
const SHENSU_FLAG = 'shensuExtraPlayNextTurn';
/** Once consumed, the same declaration never grants a second extra play. */
const SHENSU_GRANTED_FLAG = 'shensuGrantedForDeclaration';

/** 神速 lets 夏侯渊 declare 无双 while still holding 2 cards. */
const WUSHUANG_THRESHOLD = 2;

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

// ---------------------------------------------------------------------------
// L4: 宣告无双的手牌阈值提升到 2
// ---------------------------------------------------------------------------

const SHENSU_WUSHUANG_THRESHOLD: PlayRuleModifier = {
  id: 'xiahouyuan.shensu:wushuang_threshold',
  sourceId: SHENSU_SKILL_ID,
  layer: 'L4_LIMITS',
  priority: 10,
  getWushuangThreshold(state: EngineState, playerId: PlayerId, current: number): number {
    return playerHasActiveSkill(state, playerId, SHENSU_SKILL_ID) ? WUSHUANG_THRESHOLD : current;
  },
};

// ---------------------------------------------------------------------------
// 宣告无双：2 张手牌时宣告，标记“下个自己的回合可连出两张”
// ---------------------------------------------------------------------------

/**
 * `pipeline.ts` currently resolves DECLARE_WUSHUANG through `applyDeclareWushuang`
 * without pushing a PLAYER_WUSHUANG event. The hook is kept as the canonical
 * signal (any future/emitted event sets the latch), and the TURN_START detection
 * below provides the same latch for the current engine.
 */
const SHENSU_DECLARE_HOOK: EventHook = {
  id: 'xiahouyuan.shensu:mark_after_played_wushuang',
  sourceId: SHENSU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAYER_WUSHUANG'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'PLAYER_WUSHUANG') return false;
    if (frame.canceled) return false;
    if (!helpers.hasActiveSkill(event.playerId, SHENSU_SKILL_ID)) return false;
    const player = findPlayer(state, event.playerId);
    return player !== undefined && player.hand.length === WUSHUANG_THRESHOLD;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAYER_WUSHUANG') return;
    const player = findPlayer(state, event.playerId);
    if (!player) return;

    player.matchFlags[SHENSU_FLAG] = true;
    helpers.addLog({
      type: 'skill',
      actorId: player.id,
      text: `夏侯渊【神速】在 2 张手牌时宣告无双，下个自己的回合可连出两张牌。`,
      effectSource: SHENSU_SKILL_ID,
    });
  },
};

/**
 * BEFORE TURN_START: snapshot whether 夏侯渊's 无双 declaration happened while he
 * still held 2 cards (the engine emits no PLAYER_WUSHUANG event). Skipped turns
 * (flipped) must neither arm nor consume the latch.
 */
const SHENSU_ARM_HOOK: EventHook = {
  id: 'xiahouyuan.shensu:arm_on_turn_start',
  sourceId: SHENSU_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['TURN_START'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'TURN_START') return false;
    if (frame.canceled) return false;
    return helpers.hasActiveSkill(event.playerId, SHENSU_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'TURN_START') return;

    const player = findPlayer(state, event.playerId);
    if (!player) return;

    // A flipped player loses this turn; keep the latch for the next real turn.
    if (player.isFlipped) return;

    if (player.wushuangDeclared !== true) {
      delete player.matchFlags[SHENSU_GRANTED_FLAG];
      return;
    }
    if (player.hand.length !== WUSHUANG_THRESHOLD) return;
    if (player.matchFlags[SHENSU_GRANTED_FLAG] === true) return;
    if (player.matchFlags[SHENSU_FLAG] === true) return;

    player.matchFlags[SHENSU_FLAG] = true;
    helpers.addLog({
      type: 'skill',
      actorId: player.id,
      text: `夏侯渊【神速】生效：本回合打出第一张牌后可再打出一张牌。`,
      effectSource: SHENSU_SKILL_ID,
    });
  },
};

/**
 * AFTER TURN_START: consume the latch and grant one extra action window.
 *
 * The grant must land after TURN_START's APPLY (which resets `turnState`), so an
 * AFTER hook is the only safe phase; when the turn action prompt is open the
 * hook runs once the first action has resolved, which is exactly when
 * `resumeTurnFlow` needs `extraPlaysAllowed` to be non-zero.
 */
const SHENSU_GRANT_HOOK: EventHook = {
  id: 'xiahouyuan.shensu:grant_extra_play',
  sourceId: SHENSU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['TURN_START'],
  priority: 20,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'TURN_START') return false;
    if (frame.canceled) return false;
    if (state.currentPlayerId !== event.playerId) return false;
    if (!helpers.hasActiveSkill(event.playerId, SHENSU_SKILL_ID)) return false;
    const player = findPlayer(state, event.playerId);
    return player?.matchFlags[SHENSU_FLAG] === true;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'TURN_START') return;

    const player = findPlayer(state, event.playerId);
    if (!player) return;

    delete player.matchFlags[SHENSU_FLAG];
    player.matchFlags[SHENSU_GRANTED_FLAG] = true;
    state.turnState.extraPlaysAllowed += 1;

    helpers.addLog({
      type: 'skill',
      actorId: player.id,
      text: `夏侯渊【神速】获得本回合额外一次出牌机会。`,
      effectSource: SHENSU_SKILL_ID,
    });
  },
};

const SHENSU_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[XIAHOUYUAN_SLUG]!.skills.find((skill) => skill.id === SHENSU_SKILL_ID);
  if (!meta) throw new Error('[xiahouyuan] missing skill meta for "xiahouyuan.shensu"');
  return {
    id: SHENSU_SKILL_ID,
    generalSlug: XIAHOUYUAN_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    hooks: [SHENSU_DECLARE_HOOK, SHENSU_ARM_HOOK, SHENSU_GRANT_HOOK],
    ruleModifiers: [SHENSU_WUSHUANG_THRESHOLD],
  };
})();

/** 夏侯渊【神速】: 剩余两张牌时可宣告无双，下个自己的回合可连出两张。 */
export const XIAHOUYUAN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[XIAHOUYUAN_SLUG]!,
  skills: [SHENSU_SKILL],
};
