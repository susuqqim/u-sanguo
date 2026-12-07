import type { PlayerId, SkillId } from '@u3k/protocol';

import type { EngineRegistry, EngineState, PlayerState } from './types.js';
import { playerHasActiveSkill, queryCardView, queryWushuangThreshold } from './query.js';

/** 吕蒙【博图】允许以“全手牌为颜色及属性各不相同的杀”宣告无双。 */
export const BOTU_SKILL_ID: SkillId = 'lvmeng.botu';

/** 被其他玩家抢先喊“无双”时的惩罚摸牌数。 */
export const WUSHUANG_CATCH_PENALTY = 2;

export interface SyncWushuangResult {
  /** True only on the transition from not-vulnerable to vulnerable. */
  enteredVulnerable: boolean;
}

export interface WushuangActionResult {
  ok: boolean;
  error?: string;
}

export interface CatchWushuangResult extends WushuangActionResult {
  penaltyCount: number;
}

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((p) => p.id === playerId);
}

function requirePlayer(state: EngineState, playerId: PlayerId, role: string): PlayerState {
  const player = findPlayer(state, playerId);
  if (!player) throw new Error(`${role} not found: ${playerId}`);
  return player;
}

function viewHasSlug(slug: string, asSlugs: string[], target: string): boolean {
  return slug === target || asSlugs.includes(target);
}

/**
 * 吕蒙【博图】宣告条件：手牌全部为【杀】，且彼此颜色与属性各不相同。
 * Colors/attributes come from effective views so skill-driven conversions count.
 */
export function isBotuDeclarePattern(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
  player: PlayerState,
): boolean {
  if (player.hand.length === 0) return false;

  const views = player.hand.map((card) => queryCardView(state, registry, playerId, card));
  if (
    !views.every(
      (view) =>
        !viewHasSlug(view.slug, view.asSlugs, 'jiu_sha') &&
        (viewHasSlug(view.slug, view.asSlugs, 'sha') || view.tags.includes('sha')),
    )
  ) {
    return false;
  }

  const colors = new Set(views.map((view) => view.color));
  const elements = new Set(views.map((view) => view.element ?? 'none'));
  return colors.size === views.length && elements.size === views.length;
}

/**
 * Recompute the derived “无双” flags for one player after any hand-size change.
 * - hand 0 (already won / no candidate) or above threshold: every wushuang flag resets.
 * - 1..threshold and not yet declared: the player becomes catchable (vulnerable).
 */
export function syncPlayerWushuangFlags(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
): SyncWushuangResult {
  const player = requirePlayer(state, playerId, 'Player');
  const threshold = queryWushuangThreshold(state, registry, playerId);
  const handSize = player.hand.length;

  if (handSize === 0 || handSize > threshold) {
    const keepBotuDeclared =
      handSize > 0 &&
      player.wushuangDeclared &&
      playerHasActiveSkill(state, playerId, BOTU_SKILL_ID) &&
      isBotuDeclarePattern(state, registry, playerId, player);
    if (!keepBotuDeclared) {
      player.wushuangDeclared = false;
    }
    player.wushuangVulnerable = false;
    player.wushuangMissedLastCycle = false;
    return { enteredVulnerable: false };
  }

  if (!player.wushuangDeclared) {
    const wasVulnerable = player.wushuangVulnerable;
    player.wushuangVulnerable = true;
    return { enteredVulnerable: !wasVulnerable };
  }

  return { enteredVulnerable: false };
}

/**
 * Whether `playerId` may declare “无双” right now.
 * Default rule: 1..threshold cards in hand and not yet declared.
 * Extension hook: 吕蒙【博图】 with an all-【杀】 hand of distinct colors and elements.
 */
export function canDeclareWushuang(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
): boolean {
  const player = findPlayer(state, playerId);
  if (!player || player.hasLeftGame) return false;
  if (player.wushuangDeclared) return false;
  if (player.hand.length === 0) return false;

  const threshold = queryWushuangThreshold(state, registry, playerId);
  if (player.hand.length <= threshold) return true;

  return (
    playerHasActiveSkill(state, playerId, BOTU_SKILL_ID) &&
    isBotuDeclarePattern(state, registry, playerId, player)
  );
}

/**
 * Whether `catcherId` may call “无双” on behalf of `targetId`.
 * Only a single-card, still-undeclared, vulnerable target can be caught.
 */
export function canCatchWushuang(
  state: EngineState,
  catcherId: PlayerId,
  targetId: PlayerId,
): boolean {
  if (catcherId === targetId) return false;

  const catcher = findPlayer(state, catcherId);
  const target = findPlayer(state, targetId);
  if (!catcher || !target) return false;
  if (catcher.hasLeftGame || target.hasLeftGame) return false;

  return (
    target.wushuangVulnerable === true &&
    !target.wushuangDeclared &&
    target.hand.length === 1
  );
}

/** Declare “无双” for `playerId`; clears the vulnerable/missed markers. */
export function applyDeclareWushuang(
  state: EngineState,
  registry: EngineRegistry,
  playerId: PlayerId,
): WushuangActionResult {
  if (!canDeclareWushuang(state, registry, playerId)) {
    return { ok: false, error: `cannot declare wushuang: ${playerId}` };
  }

  const player = requirePlayer(state, playerId, 'Player');
  player.wushuangDeclared = true;
  player.wushuangVulnerable = false;
  player.wushuangMissedLastCycle = false;
  return { ok: true };
}

/**
 * Catch a vulnerable target. The caller (pipeline) is expected to push
 * DRAW_CARDS(penaltyCount, cause: 'wushuang_penalty') for the target.
 * Clearing `wushuangVulnerable` prevents the same catch being resolved twice.
 */
export function applyCatchWushuang(
  state: EngineState,
  catcherId: PlayerId,
  targetId: PlayerId,
): CatchWushuangResult {
  if (!canCatchWushuang(state, catcherId, targetId)) {
    return { ok: false, error: `cannot catch wushuang: ${catcherId} -> ${targetId}`, penaltyCount: 0 };
  }

  const target = requirePlayer(state, targetId, 'Target');
  target.wushuangVulnerable = false;
  return { ok: true, penaltyCount: WUSHUANG_CATCH_PENALTY };
}

/**
 * Called when a player's turn starts: if they are still vulnerable with exactly
 * one card and never declared, mark the missed cycle. A last card played while
 * this marker is set does not win and instead draws the penalty.
 */
export function markMissedWushuangIfNeeded(state: EngineState, playerId: PlayerId): void {
  const player = findPlayer(state, playerId);
  if (!player) return;

  if (player.wushuangVulnerable && !player.wushuangDeclared && player.hand.length === 1) {
    player.wushuangMissedLastCycle = true;
  }
}

/** Whether playing the last card should be blocked by the missed-wushuang penalty. */
export function shouldPenalizeLastCardForMissedWushuang(player: PlayerState): boolean {
  return (
    player.wushuangMissedLastCycle === true ||
    (player.wushuangVulnerable === true && !player.wushuangDeclared)
  );
}
