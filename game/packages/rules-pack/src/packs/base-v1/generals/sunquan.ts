import type { CardUid, ChooseCardsPrompt, PlayerId, RespondYesNoPrompt } from '@u3k/protocol';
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

const SUNQUAN_SLUG = 'sunquan';
const ZHIHENG_SKILL_ID = 'sunquan.zhiheng';
const JIUYUAN_SKILL_ID = 'sunquan.jiuyuan';
const JIUYUAN_RULE_ID = 'interact:sunquan.jiuyuan:discard_on_wu_tao';

const ZHIHENG_DISCARD_HANDLER_KEY = 'skill:sunquan.zhiheng:discard';
const JIUYUAN_CONFIRM_HANDLER_KEY = 'skill:sunquan.jiuyuan:confirm';
const JIUYUAN_DISCARD_HANDLER_KEY = 'skill:sunquan.jiuyuan:discard';

/** `Omit<PendingPrompt, 'id'>` is non-distributive in the engine contract. */
type ChooseCardsPayload = Omit<ChooseCardsPrompt, 'id'>;
type YesNoPayload = Omit<RespondYesNoPrompt, 'id'>;

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

function isSunquan(player: PlayerState | undefined): player is PlayerState {
  return (
    player !== undefined &&
    !player.hasLeftGame &&
    player.general?.slug === SUNQUAN_SLUG &&
    !player.lostSkills.includes(JIUYUAN_SKILL_ID) &&
    !player.lostSkills.includes('jiuyuan')
  );
}

/** The 孙权 on the table who still holds a card and may pay 【救援】's cost. */
function findSunquanWithCards(state: EngineState): PlayerState | undefined {
  return state.players.find((player) => isSunquan(player) && player.hand.length > 0);
}

// ---------------------------------------------------------------------------
// 制衡 (limited active skill)
// ---------------------------------------------------------------------------

/**
 * 【制衡】弃 N 摸 N.  The DRAW event is pushed first and the DISCARD second, so
 * the LIFO stack resolves DISCARD before DRAW and the player draws exactly the
 * number of cards actually discarded.
 */
function pushZhihengResolution(
  helpers: EngineHelpers,
  playerId: PlayerId,
  cardUids: CardUid[],
): void {
  helpers.pushEvent({
    type: 'DRAW_CARDS',
    playerId,
    count: cardUids.length,
    cause: 'skill',
    sourceEffectId: ZHIHENG_SKILL_ID,
  });
  helpers.pushEvent({
    type: 'DISCARD_CARDS',
    playerId,
    cardUids: [...cardUids],
    cause: 'skill',
    sourcePlayerId: playerId,
    sourceEffectId: ZHIHENG_SKILL_ID,
  });
  helpers.addLog({
    type: 'skill',
    actorId: playerId,
    targetIds: [playerId],
    text: `孙权【制衡】弃置 ${cardUids.length} 张牌，摸 ${cardUids.length} 张牌。`,
    effectSource: ZHIHENG_SKILL_ID,
  });
}

const ZHIHENG_DISCARD_CONTINUATION: ContinuationHandler = {
  key: ZHIHENG_DISCARD_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers): void {
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const playerId = isString(meta.playerId) ? meta.playerId : action.playerId;
    const player = findPlayer(state, playerId);
    if (!player) return;

    const held = new Set(player.hand.map((card) => card.uid));
    const validUids = action.cardUids.filter((uid) => held.has(uid));
    if (validUids.length === 0) return;

    pushZhihengResolution(helpers, playerId, validUids);
  },
};

const ZHIHENG_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[SUNQUAN_SLUG]!.skills.find((skill) => skill.id === ZHIHENG_SKILL_ID);
  if (!meta) throw new Error('[sunquan] missing skill meta for "sunquan.zhiheng"');
  return {
    id: ZHIHENG_SKILL_ID,
    generalSlug: SUNQUAN_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    activeSkill: {
      skillId: ZHIHENG_SKILL_ID,
      name: meta.name,
      desc: meta.desc,
      isLimited: true,
      canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
        if (state.phase !== 'playing') return false;
        if (state.currentPlayerId !== playerId) return false;
        if (state.challenge?.active === true) return false;
        const player = findPlayer(state, playerId);
        if (!player || player.hasLeftGame) return false;
        if (player.usedLimitedSkills.includes(ZHIHENG_SKILL_ID)) return false;
        if (!helpers.hasActiveSkill(playerId, ZHIHENG_SKILL_ID)) return false;
        return player.hand.length > 0;
      },
      onActivate(state, action, helpers): void {
        const playerId = action.playerId;
        const player = findPlayer(state, playerId);
        if (!player) return;

        helpers.markLimitedSkillUsed(playerId, ZHIHENG_SKILL_ID);
        // 制衡是出牌阶段主动技，结算后仍保留本回合行动窗口
        state.turnState.extraPlaysAllowed += 1;

        const requested = action.cardUids ?? [];
        const held = new Set(player.hand.map((card) => card.uid));
        const validUids = requested.filter((uid) => held.has(uid));
        if (validUids.length > 0) {
          pushZhihengResolution(helpers, playerId, validUids);
          return;
        }

        const prompt: ChooseCardsPayload = {
          kind: 'CHOOSE_CARDS',
          playerId,
          title: '制衡：弃置手牌',
          description: '弃置任意数量的手牌，然后摸等量的牌。',
          canPass: false,
          eligibleCardUids: player.hand.map((card) => card.uid),
          minCount: 1,
          maxCount: player.hand.length,
          purpose: 'zhiheng_discard',
          sourceEffectId: ZHIHENG_SKILL_ID,
        };
        helpers.suspendForPrompt(prompt, ZHIHENG_DISCARD_HANDLER_KEY, { playerId });
      },
    },
    continuations: [ZHIHENG_DISCARD_CONTINUATION],
  };
})();

// ---------------------------------------------------------------------------
// 救援 (triggered on a Wu general playing 桃)
// ---------------------------------------------------------------------------

function suspendJiuyuanDiscard(
  helpers: EngineHelpers,
  sunquanId: PlayerId,
  actorId: PlayerId,
  minCount: number,
): void {
  const sunquan = helpers.getPlayer(sunquanId);
  const prompt: ChooseCardsPayload = {
    kind: 'CHOOSE_CARDS',
    playerId: sunquanId,
    title: '救援：弃置一张牌',
    description: '孙权可以弃置一张牌，响应吴势力角色使用的【桃】。',
    canPass: minCount === 0,
    eligibleCardUids: sunquan.hand.map((card) => card.uid),
    minCount,
    maxCount: 1,
    purpose: 'jiuyuan_discard',
    sourceEffectId: JIUYUAN_SKILL_ID,
  };
  helpers.suspendForPrompt(prompt, JIUYUAN_DISCARD_HANDLER_KEY, {
    sunquanId,
    actorId,
  });
}

/** AFTER PLAY_CARD: a Wu general used 【桃】; 孙权 may discard one card. */
const JIUYUAN_HOOK: EventHook = {
  id: 'hook:sunquan.jiuyuan:discard_on_wu_tao',
  sourceId: JIUYUAN_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 55,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (!helpers.isRuleEnabled(JIUYUAN_RULE_ID)) return false;

    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return false;
    if (event.asSlug !== 'tao') return false;

    const actor = findPlayer(state, event.playerId);
    if (!actor || actor.hasLeftGame) return false;
    if (actor.general?.faction !== 'wu') return false;

    return findSunquanWithCards(state) !== undefined;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'PLAY_CARD') return;

    const sunquan = findSunquanWithCards(state);
    if (!sunquan) return;

    const actorId = event.playerId;

    // 孙权本人出【桃】：直接自选弃 0..1 张。
    if (sunquan.id === actorId) {
      suspendJiuyuanDiscard(helpers, sunquan.id, actorId, 0);
      return;
    }

    const prompt: YesNoPayload = {
      kind: 'RESPOND_YES_NO',
      playerId: actorId,
      title: '救援',
      description: '是否发动【救援】，令孙权弃置一张牌？',
      canPass: false,
      yesLabel: '发动救援',
      noLabel: '不发动',
      sourceEventId: event.id,
      sourceEffectId: JIUYUAN_SKILL_ID,
    };
    helpers.suspendForPrompt(prompt, JIUYUAN_CONFIRM_HANDLER_KEY, {
      sunquanId: sunquan.id,
      actorId,
    });
  },
};

const JIUYUAN_CONFIRM_CONTINUATION: ContinuationHandler = {
  key: JIUYUAN_CONFIRM_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers): void {
    if (action.type !== 'RESPOND_YES_NO') return;
    if (!action.choice) return;

    const meta = continuation.meta ?? {};
    const sunquanId = isString(meta.sunquanId) ? meta.sunquanId : findSunquanWithCards(state)?.id;
    const actorId = isString(meta.actorId) ? meta.actorId : action.playerId;
    if (!sunquanId) return;

    const sunquan = findPlayer(state, sunquanId);
    if (!isSunquan(sunquan) || sunquan.hand.length === 0) return;

    suspendJiuyuanDiscard(helpers, sunquanId, actorId, 1);
  },
};

const JIUYUAN_DISCARD_CONTINUATION: ContinuationHandler = {
  key: JIUYUAN_DISCARD_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers): void {
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const sunquanId = isString(meta.sunquanId) ? meta.sunquanId : action.playerId;
    const actorId = isString(meta.actorId) ? meta.actorId : state.currentPlayerId;

    const sunquan = findPlayer(state, sunquanId);
    if (!isSunquan(sunquan)) return;

    const held = new Set(sunquan.hand.map((card) => card.uid));
    const [uid] = action.cardUids.filter((candidate) => held.has(candidate));
    if (!uid) return;

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId: sunquanId,
      cardUids: [uid],
      cause: 'skill',
      sourcePlayerId: actorId,
      sourceEffectId: JIUYUAN_SKILL_ID,
    });
    helpers.addLog({
      type: 'skill',
      actorId,
      targetIds: [sunquanId],
      text: `孙权【救援】弃置 1 张牌。`,
      effectSource: JIUYUAN_SKILL_ID,
    });
  },
};

const JIUYUAN_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[SUNQUAN_SLUG]!.skills.find((skill) => skill.id === JIUYUAN_SKILL_ID);
  if (!meta) throw new Error('[sunquan] missing skill meta for "sunquan.jiuyuan"');
  return {
    id: JIUYUAN_SKILL_ID,
    generalSlug: SUNQUAN_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    hooks: [JIUYUAN_HOOK],
    continuations: [JIUYUAN_CONFIRM_CONTINUATION, JIUYUAN_DISCARD_CONTINUATION],
  };
})();

/** 孙权【制衡】【救援】. */
export const SUNQUAN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[SUNQUAN_SLUG]!,
  skills: [ZHIHENG_SKILL, JIUYUAN_SKILL],
};
