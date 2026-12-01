import type { GameEvent, PlayerState } from '@u3k/engine';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const XIAHOUDUN_SLUG = 'xiahoudun';
const GANGLIE_SKILL_ID = 'xiahoudun.ganglie';
const GANGLIE_RULE_ID = 'interact:xiahoudun.ganglie:retaliate_draw_ge_2';
const GANGLIE_HOOK_ID = 'hook:xiahoudun.ganglie:retaliate_draw_ge_2';

const GANGLIE_LOG_TEXT = '夏侯惇【刚烈】触发，导致其摸牌的角色摸 1 张牌。';

type DrawCardsEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;

/** A player whose 【刚烈】 is live: 夏侯惇, in the match, skill not lost. */
function isGanglieOwner(player: PlayerState): boolean {
  if (player.hasLeftGame) return false;
  if (player.general?.slug !== XIAHOUDUN_SLUG) return false;
  if (player.lostSkills.includes(GANGLIE_SKILL_ID)) return false;
  if (player.lostSkills.includes('ganglie')) return false;
  return true;
}

function findPlayer(state: EngineState, playerId: string | undefined): PlayerState | undefined {
  if (playerId === undefined) return undefined;
  return state.players.find((player) => player.id === playerId);
}

/** Number of cards actually drawn; falls back to the declared count before APPLY. */
function drawnCountOf(event: DrawCardsEvent): number {
  return event.drawnCards?.length ?? event.count;
}

/**
 * 【刚烈】: "当你摸牌数大于等于 2 时，导致你摸牌的角色摸一张牌。"
 *
 * Registered as an AFTER hook so `event.drawnCards` is already populated by the
 * APPLY phase and the retaliate event becomes a child of the resolved draw. The
 * sandbox matrix entry `interact:xiahoudun.ganglie:retaliate_draw_ge_2` gates the
 * trigger, so toggling it off restores the plain behaviour.
 */
const GANGLIE_HOOK: EventHook = {
  id: GANGLIE_HOOK_ID,
  sourceId: GANGLIE_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 40,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (!helpers.isRuleEnabled(GANGLIE_RULE_ID)) return false;

    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return false;
    if (event.replaced === true) return false;
    if (event.cause === 'setup') return false;

    const xiahoudun = findPlayer(state, event.playerId);
    if (!xiahoudun || !isGanglieOwner(xiahoudun)) return false;

    if (drawnCountOf(event) < 2) return false;

    const sourceId = event.sourcePlayerId;
    if (sourceId === undefined || sourceId === xiahoudun.id) return false;

    const source = findPlayer(state, sourceId);
    if (!source || source.hasLeftGame) return false;

    return true;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return;

    const xiahoudun = findPlayer(state, event.playerId);
    const source = findPlayer(state, event.sourcePlayerId);
    if (!xiahoudun || !source) return;

    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: source.id,
      count: 1,
      cause: 'skill',
      sourcePlayerId: xiahoudun.id,
      sourceEffectId: GANGLIE_SKILL_ID,
    });

    helpers.addLog({
      type: 'skill',
      actorId: xiahoudun.id,
      targetIds: [source.id],
      text: GANGLIE_LOG_TEXT,
      effectSource: GANGLIE_SKILL_ID,
    });
  },
};

const GANGLIE_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[XIAHOUDUN_SLUG]!.skills.find((skill) => skill.id === GANGLIE_SKILL_ID);
  if (!meta) throw new Error('[xiahoudun] missing skill meta for "xiahoudun.ganglie"');
  return {
    id: GANGLIE_SKILL_ID,
    generalSlug: XIAHOUDUN_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    hooks: [GANGLIE_HOOK],
  };
})();

/** 夏侯惇【刚烈】: 当摸牌数 ≥ 2 时，令导致其摸牌的角色摸 1 张牌。 */
export const XIAHOUDUN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[XIAHOUDUN_SLUG]!,
  skills: [GANGLIE_SKILL],
};
