import type {
  CardInstance,
  CardUid,
  EffectiveCardView,
  PlayerId,
  RespondSubstitutePrompt,
  RespondYesNoPrompt,
} from '@u3k/protocol';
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

const CAOCAO_SLUG = 'caocao';
const JIANXIONG_SKILL_ID = 'caocao.jianxiong';
const HUJIA_SKILL_ID = 'caocao.hujia';

const JIANXIONG_RULE_ID = 'interact:caocao.jianxiong:take_trick_after_affected';
const HUJIA_RULE_ID = 'interact:caocao.hujia:wei_substitute_shan';

const JIANXIONG_CONFIRM_HANDLER_KEY = 'skill:caocao.jianxiong:confirm';
const HUJIA_RESPOND_HANDLER_KEY = 'skill:caocao.hujia:respond';

/** Set once 护驾 has asked every 魏 ally in this response without success. */
const HUJIA_FAILED_FLAG = 'caocao.hujia.failed';

/** `Omit<PendingPrompt, 'id'>` is non-distributive in the engine contract. */
type YesNoPayload = Omit<RespondYesNoPrompt, 'id'>;
type SubstitutePayload = Omit<RespondSubstitutePrompt, 'id'>;
type PlayCardPayload = Omit<Extract<GameEvent, { type: 'PLAY_CARD' }>, 'id'>;

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

function isShanView(view: EffectiveCardView): boolean {
  return view.slug === 'shan' || view.asSlugs.includes('shan');
}

/** The 曹操 on the table; per-skill availability is checked by `hasActiveSkill`. */
function findCaocao(state: EngineState): PlayerState | undefined {
  return state.players.find(
    (player) => !player.hasLeftGame && player.general?.slug === CAOCAO_SLUG,
  );
}

// ---------------------------------------------------------------------------
// 奸雄：被锦囊牌影响后，可以获得此锦囊牌
// ---------------------------------------------------------------------------

/**
 * AFTER hook on RESOLVE_TRICK. Runs after 无懈可击's RESPONSE phase has settled
 * `frame.canceled`, so a trick that was countered never offers 奸雄.
 */
const JIANXIONG_HOOK: EventHook = {
  id: 'caocao.jianxiong:take_trick_after_affected',
  sourceId: JIANXIONG_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['RESOLVE_TRICK'],
  priority: 50,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK') return false;
    // Synthetic / partially materialised trick events may omit the card.
    if (!event.trickCard) return false;
    if (frame.canceled) return false;
    if (!helpers.isRuleEnabled(JIANXIONG_RULE_ID)) return false;

    const caocao = findCaocao(state);
    if (!caocao) return false;
    const targeted =
      event.targetId === caocao.id || (event.targetIds?.includes(caocao.id) ?? false);
    if (!targeted) return false;
    return helpers.hasActiveSkill(caocao.id, JIANXIONG_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'RESOLVE_TRICK') return;
    if (!event.trickCard) return;

    const caocao = findCaocao(state);
    if (!caocao) return;
    const targeted =
      event.targetId === caocao.id || (event.targetIds?.includes(caocao.id) ?? false);
    if (!targeted) return;

    const prompt: YesNoPayload = {
      kind: 'RESPOND_YES_NO',
      playerId: caocao.id,
      title: '奸雄',
      description: `是否发动【奸雄】获得【${event.trickCard.nameCn}】？`,
      canPass: false,
      yesLabel: '获得',
      noLabel: '放弃',
      sourceEventId: event.id,
      sourceEffectId: JIANXIONG_SKILL_ID,
      contextData: {
        cardUid: event.trickCard.uid,
        trickSlug: event.trickSlug,
      },
    };

    helpers.suspendForPrompt(prompt, JIANXIONG_CONFIRM_HANDLER_KEY, {
      caocaoId: caocao.id,
      cardUid: event.trickCard.uid,
      trickName: event.trickCard.nameCn,
      trickCard: event.trickCard,
    });
  },
};

const JIANXIONG_CONTINUATION: ContinuationHandler = {
  key: JIANXIONG_CONFIRM_HANDLER_KEY,
  handle(state: EngineState, action, continuation, _frame, helpers: EngineHelpers): void {
    if (action.type !== 'RESPOND_YES_NO' || action.choice !== true) return;

    const meta = continuation.meta ?? {};
    const caocaoId = isString(meta.caocaoId) ? meta.caocaoId : action.playerId;
    const caocao = findPlayer(state, caocaoId);
    if (!caocao) return;

    const cardUid = isString(meta.cardUid) ? meta.cardUid : undefined;
    const fallback = meta.trickCard as CardInstance | undefined;
    const card =
      (cardUid ? state.discardPile.find((entry) => entry.uid === cardUid) : undefined) ?? fallback;
    if (!card) return;
    if (caocao.hand.some((held) => held.uid === card.uid)) return;

    // The trick card may already sit in the discard pile (e.g. 闪电). Take it
    // from there so the same physical card is never duplicated.
    const discardIndex = state.discardPile.findIndex((entry) => entry.uid === card.uid);
    if (discardIndex >= 0) state.discardPile.splice(discardIndex, 1);
    caocao.hand.push(card);

    helpers.addLog({
      type: 'skill',
      actorId: caocaoId,
      targetIds: [caocaoId],
      text: `曹操【奸雄】获得【${card.nameCn}】。`,
      effectSource: JIANXIONG_SKILL_ID,
    });
  },
};

// ---------------------------------------------------------------------------
// 护驾：魏势力角色可以替你打出【闪】
// ---------------------------------------------------------------------------

interface HujiaMeta {
  caocaoId: PlayerId;
  weiIds: PlayerId[];
  askedIds: PlayerId[];
}

function readHujiaMeta(meta: Record<string, unknown> | undefined): HujiaMeta | null {
  if (!meta) return null;
  const caocaoId = isString(meta.caocaoId) ? meta.caocaoId : undefined;
  if (!caocaoId) return null;
  const weiIds = Array.isArray(meta.weiIds) ? meta.weiIds.filter(isString) : [];
  const askedIds = Array.isArray(meta.askedIds) ? meta.askedIds.filter(isString) : [];
  return { caocaoId, weiIds, askedIds };
}

/** Other 魏 generals still in the match, in turn order after 曹操. */
function weiAllyIdsInTurnOrder(
  state: EngineState,
  helpers: EngineHelpers,
  caocaoId: PlayerId,
): PlayerId[] {
  const ordered: PlayerId[] = [];
  const seen = new Set<PlayerId>([caocaoId]);
  let cursor = helpers.getNextPlayerId(caocaoId);
  for (let step = 0; step < state.players.length; step += 1) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const player = findPlayer(state, cursor);
    if (player && !player.hasLeftGame && player.general?.faction === 'wei') {
      ordered.push(player.id);
    }
    cursor = helpers.getNextPlayerId(cursor);
  }
  return ordered;
}

/** Hand cards of `playerId` whose effective view counts as 【闪】 (incl. 倾国). */
function shanCardUids(helpers: EngineHelpers, playerId: PlayerId): CardUid[] {
  const player = helpers.getPlayer(playerId);
  return player.hand
    .filter((card) => isShanView(helpers.queryCardView(playerId, card)))
    .map((card) => card.uid);
}

/**
 * Suspends the next 魏 ally's RESPOND_SUBSTITUTE. Allies without a legal 【闪】
 * cannot answer and are skipped. Returns false when nobody is left.
 */
function suspendNextWeiAlly(
  state: EngineState,
  helpers: EngineHelpers,
  meta: HujiaMeta,
): boolean {
  for (const weiId of meta.weiIds) {
    if (meta.askedIds.includes(weiId)) continue;
    const eligibleCardUids = shanCardUids(helpers, weiId);
    if (eligibleCardUids.length === 0) continue;

    const prompt: SubstitutePayload = {
      kind: 'RESPOND_SUBSTITUTE',
      playerId: weiId,
      title: '护驾',
      description: `曹操发动【护驾】，是否替其打出一张【闪】？`,
      canPass: true,
      requesterId: meta.caocaoId,
      skillId: HUJIA_SKILL_ID,
      requestedSlug: 'shan',
      eligibleCardUids,
      sourceEffectId: HUJIA_SKILL_ID,
    };

    helpers.suspendForPrompt(prompt, HUJIA_RESPOND_HANDLER_KEY, {
      caocaoId: meta.caocaoId,
      weiIds: meta.weiIds,
      askedIds: [...meta.askedIds, weiId],
    });
    return true;
  }
  return false;
}

/**
 * Every 魏 ally declined: mark the response exhausted, then hand the window back
 * to 曹操 (the challenge reopens for him; a normal turn action reopens too).
 */
function markHujiaExhausted(
  state: EngineState,
  helpers: EngineHelpers,
  caocaoId: PlayerId,
): void {
  state.turnState.custom[HUJIA_FAILED_FLAG] = true;
  helpers.addLog({
    type: 'skill',
    actorId: caocaoId,
    text: '曹操【护驾】无人响应，由曹操自行响应。',
    effectSource: HUJIA_SKILL_ID,
  });

  if (state.challenge?.active === true) {
    helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: caocaoId });
    return;
  }

  if (state.currentPlayerId === caocaoId) {
    // Reopen 曹操's action window instead of letting the empty stack end his turn.
    state.turnState.extraPlaysAllowed += 1;
  }
}

const HUJIA_CONTINUATION: ContinuationHandler = {
  key: HUJIA_RESPOND_HANDLER_KEY,
  handle(state: EngineState, action, continuation, _frame, helpers: EngineHelpers): void {
    const meta = readHujiaMeta(continuation.meta);
    if (!meta) return;

    if (action.type === 'PASS') {
      if (suspendNextWeiAlly(state, helpers, meta)) return;
      markHujiaExhausted(state, helpers, meta.caocaoId);
      return;
    }

    const uid =
      action.type === 'PLAY_CARD'
        ? action.cardUid
        : action.type === 'RESPOND_CARDS'
          ? action.cardUids[0]
          : undefined;
    if (!uid) return;

    const responder = findPlayer(state, action.playerId);
    if (!responder) return;
    const cardIndex = responder.hand.findIndex((held) => held.uid === uid);
    if (cardIndex < 0) return;
    const card = responder.hand[cardIndex];
    if (!card || !isShanView(helpers.queryCardView(responder.id, card))) return;

    responder.hand.splice(cardIndex, 1);
    helpers.discardCard(card);
    delete state.turnState.custom[HUJIA_FAILED_FLAG];

    helpers.addLog({
      type: 'skill',
      actorId: responder.id,
      targetIds: [meta.caocaoId],
      text: `${responder.name} 响应曹操【护驾】，打出【${card.nameCn}】。`,
      effectSource: HUJIA_SKILL_ID,
    });

    const playEvent: PlayCardPayload = {
      type: 'PLAY_CARD',
      playerId: meta.caocaoId,
      cardUids: [card.uid],
      cards: [card],
      asSlug: 'shan',
      isVirtual: true,
      isSubstituteFor: meta.caocaoId,
      countTowardsTurnPlay: true,
      sourceEffectId: HUJIA_SKILL_ID,
    };
    helpers.pushEvent(playEvent);
  },
};

const HUJIA_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[CAOCAO_SLUG]!.skills.find((skill) => skill.id === HUJIA_SKILL_ID);
  if (!meta) throw new Error('[caocao] missing skill meta for "caocao.hujia"');
  return {
    id: HUJIA_SKILL_ID,
    generalSlug: CAOCAO_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    activeSkill: {
      skillId: HUJIA_SKILL_ID,
      name: meta.name,
      desc: meta.desc,
      canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
        if (state.phase !== 'playing') return false;
        if (!helpers.isRuleEnabled(HUJIA_RULE_ID)) return false;

        const player = findPlayer(state, playerId);
        if (!player || player.hasLeftGame) return false;
        if (player.general?.slug !== CAOCAO_SLUG) return false;
        if (!helpers.hasActiveSkill(playerId, HUJIA_SKILL_ID)) return false;
        // 本次响应已经问遍所有魏将且全部放弃：不再重复发动。
        if (state.turnState.custom[HUJIA_FAILED_FLAG] === true) return false;

        const challenge = state.challenge;
        if (challenge?.active === true) {
          // 危机四伏后只能出危机四伏，不能发动护驾代打【闪】。
          if (challenge.onlyWeijisifuAllowed) return false;
          // 必须处于“允许闪避”的响应窗口。
          if (challenge.kind === 'duel' && state.policy.duelAllowedResponses === 'jiusha_only') {
            return false;
          }
        } else {
          const baseTags = state.baseCard.card?.baseTags ?? [];
          if (!baseTags.includes('sha')) return false;
          if (state.currentPlayerId !== playerId) return false;
        }

        return weiAllyIdsInTurnOrder(state, helpers, playerId).length > 0;
      },
      onActivate(state: EngineState, action, helpers: EngineHelpers): void {
        const caocaoId = action.playerId;
        const weiIds = weiAllyIdsInTurnOrder(state, helpers, caocaoId);
        const hujiaMeta: HujiaMeta = { caocaoId, weiIds, askedIds: [] };

        if (suspendNextWeiAlly(state, helpers, hujiaMeta)) {
          helpers.addLog({
            type: 'skill',
            actorId: caocaoId,
            text: '曹操发动【护驾】，请求魏势力角色代打【闪】。',
            effectSource: HUJIA_SKILL_ID,
          });
          return;
        }

        markHujiaExhausted(state, helpers, caocaoId);
      },
    },
    continuations: [HUJIA_CONTINUATION],
  };
})();

const JIANXIONG_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[CAOCAO_SLUG]!.skills.find((skill) => skill.id === JIANXIONG_SKILL_ID);
  if (!meta) throw new Error('[caocao] missing skill meta for "caocao.jianxiong"');
  return {
    id: JIANXIONG_SKILL_ID,
    generalSlug: CAOCAO_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    hooks: [JIANXIONG_HOOK],
    continuations: [JIANXIONG_CONTINUATION],
  };
})();

/** 曹操【奸雄】【护驾】。 */
export const CAOCAO_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[CAOCAO_SLUG]!,
  skills: [JIANXIONG_SKILL, HUJIA_SKILL],
};
