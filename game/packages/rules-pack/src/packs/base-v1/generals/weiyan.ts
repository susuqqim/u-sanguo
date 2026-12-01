import type { ChooseCardsPrompt, PlayerId } from '@u3k/protocol';
import type { GameEvent, PlayerState } from '@u3k/engine';
import type {
  ContinuationHandler,
  EngineState,
  EventHook,
  GeneralPlugin,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const KUANGGU_SKILL_ID = 'weiyan.kuanggu';
const KUANGGU_RULE_ID = 'interact:weiyan.kuanggu:discard_on_cause_draw';
const KUANGGU_HANDLER_KEY = 'skill:weiyan.kuanggu:discard';

/** `Omit<PendingPrompt, 'id'>` / `Omit<GameEvent, 'id'>` are non-distributive here. */
type ChooseCardsPayload = Omit<ChooseCardsPrompt, 'id'>;
type DrawCardsEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;
type DiscardCardsPayload = Omit<Extract<GameEvent, { type: 'DISCARD_CARDS' }>, 'id'>;

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/**
 * The 魏延 whose 【狂骨】 may answer: still in the match, has the skill, and has
 * at least one hand card to discard.
 */
function findKuangguPlayer(state: EngineState): PlayerState | undefined {
  return state.players.find(
    (player) =>
      !player.hasLeftGame &&
      player.general?.slug === 'weiyan' &&
      !player.lostSkills.includes(KUANGGU_SKILL_ID) &&
      !player.lostSkills.includes('kuanggu') &&
      player.hand.length > 0,
  );
}

/** 【酒杀】/【决斗】导致其他角色摸牌 (or a 决斗惩罚 draw) is the only trigger. */
function isKuangguCause(event: DrawCardsEvent): boolean {
  if (event.sourceCardSlug === 'jiu_sha' || event.sourceCardSlug === 'jue_dou') return true;
  return event.cause === 'duel_penalty';
}

const KUANGGU_HOOK: EventHook = {
  id: 'weiyan.kuanggu:discard_on_cause_draw',
  sourceId: KUANGGU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 45,
  when(state: EngineState, frame, helpers): boolean {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return false;
    if (event.replaced === true) return false;
    if (!helpers.isRuleEnabled(KUANGGU_RULE_ID)) return false;

    const weiyan = findKuangguPlayer(state);
    if (!weiyan) return false;
    if (event.sourcePlayerId !== weiyan.id) return false;
    if (event.playerId === weiyan.id) return false;

    return isKuangguCause(event);
  },
  run(state: EngineState, frame, helpers): void {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return;

    const weiyan = findKuangguPlayer(state);
    if (!weiyan) return;

    const eligibleCardUids = weiyan.hand.map((card) => card.uid);
    if (eligibleCardUids.length === 0) return;

    const prompt: ChooseCardsPayload = {
      kind: 'CHOOSE_CARDS',
      playerId: weiyan.id,
      title: '狂骨：弃置一张牌',
      description: '【酒杀】或【决斗】使其他角色摸牌，你可以弃置一张牌。',
      canPass: true,
      sourceEventId: event.id,
      sourceEffectId: KUANGGU_SKILL_ID,
      eligibleCardUids,
      minCount: 0,
      maxCount: 1,
      purpose: 'kuanggu_discard',
    };

    helpers.suspendForPrompt(prompt, KUANGGU_HANDLER_KEY, {
      playerId: weiyan.id,
      eligibleCardUids,
      sourceEventId: event.id,
    });
  },
};

const KUANGGU_CONTINUATION: ContinuationHandler = {
  key: KUANGGU_HANDLER_KEY,
  handle(state: EngineState, action, continuation, _frame, helpers): void {
    // Choosing 0 cards or passing discards nothing.
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const playerId: PlayerId | undefined =
      isString(meta.playerId) ? meta.playerId : findKuangguPlayer(state)?.id;
    if (!playerId) return;

    const eligible = Array.isArray(meta.eligibleCardUids)
      ? meta.eligibleCardUids.filter(isString)
      : [];
    const uid = action.cardUids.find(
      (candidate) => eligible.length === 0 || eligible.includes(candidate),
    );
    if (!uid) return;

    const payload: DiscardCardsPayload = {
      type: 'DISCARD_CARDS',
      playerId,
      cardUids: [uid],
      cause: 'skill',
      sourcePlayerId: playerId,
      sourceEffectId: KUANGGU_SKILL_ID,
    };
    helpers.pushEvent(payload);
  },
};

const KUANGGU_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP['weiyan']!.skills.find((skill) => skill.id === KUANGGU_SKILL_ID);
  if (!meta) throw new Error('[weiyan] missing skill meta for "weiyan.kuanggu"');
  return {
    id: KUANGGU_SKILL_ID,
    generalSlug: 'weiyan',
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    hooks: [KUANGGU_HOOK],
    continuations: [KUANGGU_CONTINUATION],
  };
})();

/** 魏延【狂骨】: 酒杀/决斗令他人摸牌时，可弃一张牌。 */
export const WEIYAN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['weiyan']!,
  skills: [KUANGGU_SKILL],
};
