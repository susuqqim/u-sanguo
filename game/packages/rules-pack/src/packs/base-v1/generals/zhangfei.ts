import type { ShaElement } from '@u3k/protocol';
import type { GameEvent, PlayMatchContext, PlayerState } from '@u3k/engine';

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

const ZHANGFEI_SLUG = 'zhangfei';
const PAOXIAO_SKILL_ID = 'zhangfei.paoxiao';
const PAOXIAO_HOOK_ID = 'hook:zhangfei.paoxiao:extra_sha';
const PAOXIAO_MODIFIER_ID = 'modifier:zhangfei.paoxiao:same_element_sha';

const PAOXIAO_GRANT_LOG = '张飞【咆哮】获得额外出【杀】机会。';
const PAOXIAO_CONSUME_LOG = '张飞【咆哮】额外【杀】已打出。';

type PlayCardEvent = Extract<GameEvent, { type: 'PLAY_CARD' }>;

/** The element of the played card when it is an elemental 【杀】; undefined otherwise. */
function playedShaElement(event: PlayCardEvent): ShaElement | undefined {
  const card = event.cards[event.cards.length - 1];
  if (!card) return undefined;
  const tags = event.effectiveView?.tags ?? card.baseTags;
  if (!tags.includes('sha')) return undefined;
  return event.effectiveView?.element ?? card.element;
}

function paoxiaoElement(player: PlayerState): ShaElement | undefined {
  const value = player.turnFlags.paoxiaoElement;
  return typeof value === 'string' ? (value as ShaElement) : undefined;
}

/** 咆哮 extra play only needs one matching elemental 杀 left in hand. */
function hasSameElementShaInHand(
  helpers: EngineHelpers,
  player: PlayerState,
  element: ShaElement,
): boolean {
  return player.hand.some((card) => {
    const view = helpers.queryCardView(player.id, card);
    return view.tags.includes('sha') && view.element === element;
  });
}

/**
 * 【咆哮】: "当你出【杀】后，可额外出一张同属性【杀】。"
 *
 * AFTER(PLAY_CARD) so the played 杀 is already out of hand (the engine removes
 * played cards during APPLY): the remaining-hand probe sees exactly the extra
 * 杀 the player could still play next.
 *
 * Two-stage flow:
 *  - first same-element 杀 -> arm `paoxiaoActive`/`paoxiaoElement`, +1 extra play;
 *  - playing another 杀 of that element while armed -> disarm and mark
 *    `paoxiaoUsed`, so 咆哮 can never chain into itself in the same turn.
 *
 * A 决战 (challenge) 杀 never arms 咆哮, even when it is elemental.
 */
const PAOXIAO_HOOK: EventHook = {
  id: PAOXIAO_HOOK_ID,
  sourceId: PAOXIAO_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 60,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'PLAY_CARD') return false;
    const event = frame.event;

    if (!helpers.hasActiveSkill(event.playerId, PAOXIAO_SKILL_ID)) return false;
    if (state.challenge?.active === true) return false;

    const player = state.players.find((candidate) => candidate.id === event.playerId);
    if (!player) return false;
    if (player.turnFlags.paoxiaoUsed === true) return false;

    const element = playedShaElement(event);
    if (element === undefined) return false;

    // The armed extra 杀 only consumes the window if it is the same element.
    if (player.turnFlags.paoxiaoActive === true) return paoxiaoElement(player) === element;

    return hasSameElementShaInHand(helpers, player, element);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'PLAY_CARD') return;
    const event = frame.event;

    const player = state.players.find((candidate) => candidate.id === event.playerId);
    if (!player) return;

    const element = playedShaElement(event);
    if (element === undefined) return;

    if (player.turnFlags.paoxiaoActive === true) {
      player.turnFlags.paoxiaoActive = false;
      player.turnFlags.paoxiaoUsed = true;
      helpers.addLog({
        type: 'skill',
        actorId: player.id,
        text: PAOXIAO_CONSUME_LOG,
        effectSource: PAOXIAO_SKILL_ID,
      });
      return;
    }

    player.turnFlags.paoxiaoElement = element;
    player.turnFlags.paoxiaoActive = true;
    state.turnState.extraPlaysAllowed += 1;

    helpers.addLog({
      type: 'skill',
      actorId: player.id,
      text: PAOXIAO_GRANT_LOG,
      effectSource: PAOXIAO_SKILL_ID,
    });
  },
};

/**
 * While the 咆哮 window is armed, the extra play may only be an elemental 杀 of
 * the same element — colour is irrelevant (a red 火杀 arms a blue 火杀). Every
 * other face, including 桃, is locked out of the extra action window.
 */
const PAOXIAO_PLAY_MODIFIER: PlayRuleModifier = {
  id: PAOXIAO_MODIFIER_ID,
  sourceId: PAOXIAO_SKILL_ID,
  layer: 'L3_PLAY_MATCHING',
  priority: 60,
  canPlayCard(state: EngineState, ctx: PlayMatchContext, currentAllowed: boolean): boolean {
    const player = state.players.find((candidate) => candidate.id === ctx.playerId);
    if (!player) return currentAllowed;
    if (player.turnFlags.paoxiaoActive !== true) return currentAllowed;
    if (state.turnState.playedCardCount < 1) return currentAllowed;

    const element = paoxiaoElement(player);
    if (element === undefined) return currentAllowed;

    const view = ctx.view;
    if (!view.tags.includes('sha')) return false;
    return view.element === element;
  },
};

const PAOXIAO_SKILL: SkillPlugin = {
  id: PAOXIAO_SKILL_ID,
  generalSlug: ZHANGFEI_SLUG,
  name: '咆哮',
  type: 'normal',
  desc: '当你出【杀】后，可额外出一张同属性【杀】。',
  hooks: [PAOXIAO_HOOK],
  ruleModifiers: [PAOXIAO_PLAY_MODIFIER],
};

export const ZHANGFEI_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[ZHANGFEI_SLUG]!,
  skills: [PAOXIAO_SKILL],
};
