import type { GeneralInfo, SkillId } from '@u3k/protocol';
import type {
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '@u3k/engine';
import { playerHasActiveSkill } from '@u3k/engine';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

/** 【突袭】: viewers with this skill may inspect the hands of 无双 players. */
export const ZHANGLIAO_TUXI_ID: SkillId = 'zhangliao.tuxi';

function requireGeneral(slug: string): GeneralInfo {
  const info = GENERAL_MAP[slug];
  if (!info) throw new Error(`[rules-pack] missing general assets for "${slug}"`);
  return info;
}

/**
 * Recompute `turnState.revealedHandsTo` from the current 无双 flags.
 *
 * Every surviving Zhangliao keeps exactly the set of other surviving players who
 * have declared 无双 (`wushuangDeclared === true`) — or who just triggered a
 * `PLAYER_WUSHUANG` event — in their reveal list. Stale entries are removed so a
 * player who leaves 无双 stops being visible. Projection reads this map and
 * exposes those hands to the named viewer only.
 */
export function syncTuxiRevealedHands(state: EngineState, frame: ResolutionFrame): void {
  if (!state.turnState.revealedHandsTo) state.turnState.revealedHandsTo = {};
  const reveals = state.turnState.revealedHandsTo;

  const event = frame.event;
  const justDeclaredId = event.type === 'PLAYER_WUSHUANG' ? event.playerId : null;
  const wushuangIds = state.players
    .filter(
      (player) =>
        !player.hasLeftGame &&
        (player.wushuangDeclared || player.id === justDeclaredId),
    )
    .map((player) => player.id);

  for (const viewer of state.players) {
    const canSee =
      !viewer.hasLeftGame && playerHasActiveSkill(state, viewer.id, ZHANGLIAO_TUXI_ID);
    if (!canSee) {
      delete reveals[viewer.id];
      continue;
    }
    const visible = wushuangIds.filter((id) => id !== viewer.id);
    if (visible.length > 0) {
      reveals[viewer.id] = visible;
    } else {
      delete reveals[viewer.id];
    }
  }
}

/**
 * Runs after any event that can change 无双 status or hand contents, keeping the
 * reveal map in sync. A no-op at tables without Zhangliao.
 */
export const ZHANGLIAO_TUXI_HOOK: EventHook = {
  id: 'general:zhangliao:tuxi:reveal',
  sourceId: ZHANGLIAO_TUXI_ID,
  phase: 'AFTER',
  eventTypes: ['PLAYER_WUSHUANG', 'TURN_START', 'PLAY_CARD', 'DRAW_CARDS', 'DISCARD_CARDS', 'TRANSFER_CARDS'],
  priority: 60,
  when(state: EngineState): boolean {
    return (
      Object.keys(state.turnState.revealedHandsTo ?? {}).length > 0 ||
      state.players.some(
        (player) =>
          !player.hasLeftGame && playerHasActiveSkill(state, player.id, ZHANGLIAO_TUXI_ID),
      )
    );
  },
  run(state: EngineState, frame: ResolutionFrame): void {
    syncTuxiRevealedHands(state, frame);
  },
};

export const ZHANGLIAO_TUXI_SKILL: SkillPlugin = {
  id: ZHANGLIAO_TUXI_ID,
  generalSlug: 'zhangliao',
  name: '突袭',
  type: 'normal',
  desc: '当其他角色宣告无双时，你可以察看其手牌。',
  hooks: [ZHANGLIAO_TUXI_HOOK],
};

export const ZHANGLIAO_GENERAL: GeneralPlugin = {
  info: requireGeneral('zhangliao'),
  skills: [ZHANGLIAO_TUXI_SKILL],
};
