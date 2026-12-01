import type { CardInstance, MonoColor, RespondYesNoPrompt } from '@u3k/protocol';
import type { GameEvent, PlayerState } from '@u3k/engine';
import type {
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const ZHOUTAI_SLUG = 'zhoutai';
const BUQU_SKILL_ID = 'zhoutai.buqu';
const BUQU_RULE_ID = 'interact:zhoutai.buqu:mark_jiusha_on_draw';
const BUQU_CONFIRM_HANDLER_KEY = 'skill:zhoutai.buqu:confirm';
const BUQU_MARKER_KEY = 'buqu';

/** Draws caused by a 【酒杀】. Not yet part of the engine `DrawCause` union. */
const JIU_SHA_CAUSE = 'jiu_sha';
const JIU_SHA_SLUG = 'jiu_sha';

const MONO_COLORS: readonly MonoColor[] = ['red', 'yellow', 'blue', 'green'];
/** Four distinct colours of 【酒杀】 collected as 不屈 markers wins the match. */
const BUQU_WIN_COLOR_COUNT = 4;

type YesNoPayload = Omit<RespondYesNoPrompt, 'id'>;
type DrawCardsEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isCardInstance(value: unknown): value is CardInstance {
  return typeof value === 'object' && value !== null && typeof (value as CardInstance).uid === 'string';
}

function isMonoColor(value: unknown): value is MonoColor {
  return typeof value === 'string' && (MONO_COLORS as readonly string[]).includes(value);
}

function findPlayer(state: EngineState, playerId: string | undefined): PlayerState | undefined {
  if (playerId === undefined) return undefined;
  return state.players.find((player) => player.id === playerId);
}

function isDrawCausedByJiuSha(event: DrawCardsEvent): boolean {
  if ((event.cause as string) === JIU_SHA_CAUSE) return true;
  if (event.cause === 'challenge_penalty' && event.sourceCardSlug === JIU_SHA_SLUG) return true;
  return false;
}

/** The 不屈 markers already on this player's general card. */
function buquMarkers(player: PlayerState): CardInstance[] {
  const markers = player.markers[BUQU_MARKER_KEY];
  return Array.isArray(markers) ? markers : [];
}

function alreadyMarked(markers: CardInstance[], card: CardInstance): boolean {
  return markers.some((marker) => marker.uid === card.uid);
}

/**
 * Locate the 【酒杀】 that caused this draw: the current base card first, then the
 * most recent 【酒杀】 in the discard pile that has not been marked yet.
 */
function findJiuShaCard(state: EngineState, markers: CardInstance[]): CardInstance | undefined {
  const base = state.baseCard.card;
  if (base && base.slug === JIU_SHA_SLUG && !alreadyMarked(markers, base)) return base;

  for (let index = state.discardPile.length - 1; index >= 0; index -= 1) {
    const card = state.discardPile[index];
    if (!card || card.slug !== JIU_SHA_SLUG) continue;
    if (alreadyMarked(markers, card)) continue;
    return card;
  }
  return undefined;
}

/** Distinct mono colours among the 不屈 markers. */
function markedColorCount(markers: CardInstance[]): number {
  const colors = new Set<MonoColor>();
  for (const marker of markers) {
    if (isMonoColor(marker.baseColor)) colors.add(marker.baseColor);
  }
  return colors.size;
}

/**
 * 【不屈】: "当你因【酒杀】摸牌时，你可以将【酒杀】作为标记放在武将上，
 * 当标记有四张颜色不同的【酒杀】时，你赢得游戏。"
 *
 * The sandbox matrix entry `interact:zhoutai.buqu:mark_jiusha_on_draw` gates the
 * trigger. The marker lives in `player.markers.buqu` and the winning CHECK_WIN
 * (`reason: 'buqu'`) is already handled by the UNO mode's APPLY/AFTER hooks.
 */
const BUQU_HOOK: EventHook = {
  id: 'hook:zhoutai.buqu:mark_jiusha_on_draw',
  sourceId: BUQU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 15,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.canceled) return false;
    if (!helpers.isRuleEnabled(BUQU_RULE_ID)) return false;

    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return false;
    if (!isDrawCausedByJiuSha(event)) return false;

    const zhoutai = findPlayer(state, event.playerId);
    if (!zhoutai || zhoutai.hasLeftGame) return false;
    if (zhoutai.general?.slug !== ZHOUTAI_SLUG) return false;
    if (!helpers.hasActiveSkill(zhoutai.id, BUQU_SKILL_ID)) return false;

    return findJiuShaCard(state, buquMarkers(zhoutai)) !== undefined;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return;

    const zhoutai = findPlayer(state, event.playerId);
    if (!zhoutai) return;

    const card = findJiuShaCard(state, buquMarkers(zhoutai));
    if (!card) return;

    const colorLabel = card.baseColor;
    const prompt: YesNoPayload = {
      kind: 'RESPOND_YES_NO',
      playerId: zhoutai.id,
      title: '不屈',
      description: `是否发动【不屈】，将这张${colorLabel}【酒杀】作为标记置于武将牌上？`,
      canPass: true,
      yesLabel: '发动不屈',
      noLabel: '不发动',
      sourceEventId: event.id,
      sourceEffectId: BUQU_SKILL_ID,
      contextData: { cardUid: card.uid, color: card.baseColor },
    };

    helpers.suspendForPrompt(prompt, BUQU_CONFIRM_HANDLER_KEY, {
      zhoutaiId: zhoutai.id,
      cardUid: card.uid,
      card,
    });
  },
};

const BUQU_CONFIRM_CONTINUATION: ContinuationHandler = {
  key: BUQU_CONFIRM_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers): void {
    if (action.type !== 'RESPOND_YES_NO') return;
    if (!action.choice) return;

    const meta = continuation.meta ?? {};
    const zhoutai = findPlayer(state, isString(meta.zhoutaiId) ? meta.zhoutaiId : action.playerId);
    if (!zhoutai) return;

    const markers = buquMarkers(zhoutai);
    const metaCard = isCardInstance(meta.card) ? meta.card : undefined;
    const cardUid = isString(meta.cardUid) ? meta.cardUid : metaCard?.uid;
    const card =
      (metaCard && cardUid === metaCard.uid ? metaCard : undefined) ??
      (cardUid !== undefined
        ? (state.baseCard.card?.uid === cardUid
            ? state.baseCard.card
            : state.discardPile.find((entry) => entry.uid === cardUid))
        : undefined);
    if (!card || card.slug !== JIU_SHA_SLUG) return;
    if (alreadyMarked(markers, card)) return;

    // The marker takes the card off the table; the base card reference stays.
    state.discardPile = state.discardPile.filter((entry) => entry.uid !== card.uid);
    zhoutai.markers[BUQU_MARKER_KEY] = [...markers, card];

    const colors = markedColorCount(zhoutai.markers[BUQU_MARKER_KEY]!);

    helpers.addLog({
      type: 'skill',
      actorId: zhoutai.id,
      targetIds: [zhoutai.id],
      text: `周泰【不屈】放置一张【酒杀】标记（当前 ${colors} 种颜色）。`,
      effectSource: BUQU_SKILL_ID,
    });

    if (colors >= BUQU_WIN_COLOR_COUNT) {
      helpers.pushEvent({
        type: 'CHECK_WIN',
        candidatePlayerId: zhoutai.id,
        reason: 'buqu',
        sourceEffectId: BUQU_SKILL_ID,
      });
    }
  },
};

const BUQU_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[ZHOUTAI_SLUG]!.skills.find((skill) => skill.id === BUQU_SKILL_ID);
  if (!meta) throw new Error('[zhoutai] missing skill meta for "zhoutai.buqu"');
  return {
    id: BUQU_SKILL_ID,
    generalSlug: ZHOUTAI_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    hooks: [BUQU_HOOK],
    continuations: [BUQU_CONFIRM_CONTINUATION],
  };
})();

/** 周泰【不屈】. */
export const ZHOUTAI_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[ZHOUTAI_SLUG]!,
  skills: [BUQU_SKILL],
};
