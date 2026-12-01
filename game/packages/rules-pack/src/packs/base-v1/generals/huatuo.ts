import type { CardInstance, ChooseCardsPrompt, ChooseTargetPrompt, PlayerId } from '@u3k/protocol';
import type {
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  GeneralPlugin,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

export const HUATUO_SKILL_QINGNANG = 'huatuo.qingnang';
export const HUATUO_SKILL_JIJIU = 'huatuo.jijiu';

const QINGNANG_SOURCE_ID = HUATUO_SKILL_QINGNANG;
const JIJIU_SOURCE_ID = HUATUO_SKILL_JIJIU;

const QINGNANG_TARGET_HANDLER_KEY = 'skill:huatuo.qingnang:target';
const QINGNANG_DISCARD_HANDLER_KEY = 'skill:huatuo.qingnang:discard';
const JIJIU_CARD_HANDLER_KEY = 'skill:huatuo.jijiu:card';
const JIJIU_TARGET_HANDLER_KEY = 'skill:huatuo.jijiu:target';

const JIJIU_HAND_CAP = 7;

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

function activePlayers(state: EngineState) {
  return state.players
    .filter((player) => !player.hasLeftGame)
    .slice()
    .sort((a, b) => a.seatIndex - b.seatIndex);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function readPlayerId(value: unknown, fallback: PlayerId): PlayerId {
  return isString(value) ? value : fallback;
}

function wildCardsOf(helpers: EngineHelpers, playerId: PlayerId): CardInstance[] {
  return helpers
    .getPlayer(playerId)
    .hand.filter((card) => helpers.queryCardView(playerId, card).color === 'wild');
}

function overflowPlayerIds(state: EngineState): PlayerId[] {
  return activePlayers(state)
    .filter((player) => player.hand.length > JIJIU_HAND_CAP)
    .map((player) => player.id);
}

// ---------------------------------------------------------------------------
// 青囊
// ---------------------------------------------------------------------------

const qingnangTargetContinuation: ContinuationHandler = {
  key: QINGNANG_TARGET_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const huatuoId = readPlayerId(meta.huatuoId, state.currentPlayerId);
    const targetId = action.targetIds[0];
    if (!targetId) return;

    const target = findPlayer(state, targetId);
    if (!target || target.hasLeftGame) return;

    const baseColor = state.baseCard.effectiveColor;
    if (baseColor === null) return;

    const eligible = target.hand.filter(
      (card) => helpers.queryCardView(targetId, card).color === baseColor,
    );
    if (eligible.length === 0) return;

    const eligibleUids = eligible.map((card) => card.uid);
    const prompt: Omit<ChooseCardsPrompt, 'id'> = {
      kind: 'CHOOSE_CARDS',
      playerId: targetId,
      title: '青囊：弃置同色牌',
      description: '可以弃置任意张与基准色相同的牌。',
      canPass: true,
      eligibleCardUids: eligibleUids,
      minCount: 0,
      maxCount: eligibleUids.length,
      purpose: 'qingnang_tao_discard',
      sourceEffectId: QINGNANG_SOURCE_ID,
    };
    helpers.suspendForPrompt(prompt, QINGNANG_DISCARD_HANDLER_KEY, {
      huatuoId,
      targetId,
      eligibleCardUids: eligibleUids,
    });
  },
};

const qingnangDiscardContinuation: ContinuationHandler = {
  key: QINGNANG_DISCARD_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS' || action.cardUids.length === 0) return;

    const meta = continuation.meta ?? {};
    const huatuoId = readPlayerId(meta.huatuoId, state.currentPlayerId);
    const targetId = readPlayerId(meta.targetId, action.playerId);
    const eligible = Array.isArray(meta.eligibleCardUids)
      ? meta.eligibleCardUids.filter(isString)
      : [];

    const cardUids = action.cardUids.filter((uid) => eligible.includes(uid));
    if (cardUids.length === 0) return;

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId: targetId,
      cardUids,
      cause: 'tao',
      sourcePlayerId: huatuoId,
      sourceEffectId: QINGNANG_SOURCE_ID,
    });
  },
};

/** 青囊：限定技，令目标弃置任意张与基准色相同的牌（视同为其打出【桃】）。 */
const qingnangSkill: SkillPlugin = {
  id: QINGNANG_SOURCE_ID,
  generalSlug: 'huatuo',
  name: '青囊',
  type: 'limited',
  desc: '限定技，目标角色出牌前，视同你为其打出一张与基准牌颜色相同的【桃】。',
  activeSkill: {
    skillId: QINGNANG_SOURCE_ID,
    name: '青囊',
    desc: '限定技，目标角色出牌前，视同你为其打出一张与基准牌颜色相同的【桃】。',
    isLimited: true,
    canActivate(state, playerId) {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.usedLimitedSkills.includes(QINGNANG_SOURCE_ID)) return false;
      return state.baseCard.effectiveColor !== null;
    },
    onActivate(state, action, helpers) {
      const huatuoId = action.playerId;
      helpers.markLimitedSkillUsed(huatuoId, QINGNANG_SOURCE_ID);

      // 主动技不结束出牌阶段：结算后回到华佗的行动窗口。
      if (state.challenge === null) state.turnState.extraPlaysAllowed += 1;

      const eligible = activePlayers(state).map((player) => player.id);
      if (eligible.length === 0) return;

      const prompt: Omit<ChooseTargetPrompt, 'id'> = {
        kind: 'CHOOSE_TARGET',
        playerId: huatuoId,
        title: '青囊：选择目标',
        description: '选择一名角色（可为自己），令其弃置与基准色相同的任意张牌。',
        canPass: false,
        eligiblePlayerIds: eligible,
        minCount: 1,
        maxCount: 1,
        sourceEffectId: QINGNANG_SOURCE_ID,
      };
      helpers.suspendForPrompt(prompt, QINGNANG_TARGET_HANDLER_KEY, { huatuoId });
    },
  },
  continuations: [qingnangTargetContinuation, qingnangDiscardContinuation],
};

// ---------------------------------------------------------------------------
// 急救
// ---------------------------------------------------------------------------

const jijiuCardContinuation: ContinuationHandler = {
  key: JIJIU_CARD_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS' || action.cardUids.length === 0) return;

    const meta = continuation.meta ?? {};
    const huatuoId = readPlayerId(meta.huatuoId, state.currentPlayerId);
    const uid = action.cardUids[0];
    if (!uid) return;

    const huatuo = findPlayer(state, huatuoId);
    if (!huatuo) return;
    const card = huatuo.hand.find((entry) => entry.uid === uid);
    if (!card) return;
    if (helpers.queryCardView(huatuoId, card).color !== 'wild') return;

    huatuo.hand = huatuo.hand.filter((entry) => entry.uid !== uid);
    helpers.discardCard(card);

    const eligible = overflowPlayerIds(state);
    if (eligible.length === 0) return;

    const prompt: Omit<ChooseTargetPrompt, 'id'> = {
      kind: 'CHOOSE_TARGET',
      playerId: huatuoId,
      title: '急救：选择目标',
      description: '选择一名手牌多于 7 张的角色，随机弃至 7 张。',
      canPass: false,
      eligiblePlayerIds: eligible,
      minCount: 1,
      maxCount: 1,
      sourceEffectId: JIJIU_SOURCE_ID,
    };
    helpers.suspendForPrompt(prompt, JIJIU_TARGET_HANDLER_KEY, { huatuoId });
  },
};

const jijiuTargetContinuation: ContinuationHandler = {
  key: JIJIU_TARGET_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const huatuoId = readPlayerId(meta.huatuoId, state.currentPlayerId);
    const targetId = action.targetIds[0];
    if (!targetId) return;

    const target = findPlayer(state, targetId);
    if (!target || target.hasLeftGame) return;
    if (target.hand.length <= JIJIU_HAND_CAP) return;

    const discardCount = target.hand.length - JIJIU_HAND_CAP;
    const pool = [...target.hand];
    const discarded: CardInstance[] = [];
    for (let index = 0; index < discardCount; index += 1) {
      const picked = pool.splice(helpers.randomInt(pool.length), 1)[0];
      if (picked) discarded.push(picked);
    }
    if (discarded.length === 0) return;

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId: targetId,
      cardUids: discarded.map((card) => card.uid),
      cause: 'other_effect',
      sourcePlayerId: huatuoId,
      sourceEffectId: JIJIU_SOURCE_ID,
    });
  },
};

/** 急救：弃一张多色牌，将一名角色手牌随机弃至 7 张。 */
const jijiuSkill: SkillPlugin = {
  id: JIJIU_SOURCE_ID,
  generalSlug: 'huatuo',
  name: '急救',
  type: 'normal',
  desc: '弃一张多色牌，将目标角色手牌随机弃至7张。',
  activeSkill: {
    skillId: JIJIU_SOURCE_ID,
    name: '急救',
    desc: '弃一张多色牌，将目标角色手牌随机弃至7张。',
    canActivate(state, playerId, helpers) {
      if (state.phase !== 'playing') return false;

      const huatuo = findPlayer(state, playerId);
      if (!huatuo || huatuo.hasLeftGame) return false;
      if (huatuo.turnFlags.jijiuUsed === true) return false;

      if (wildCardsOf(helpers, playerId).length === 0) return false;
      if (overflowPlayerIds(state).length === 0) return false;

      if (state.policy.jijiuTiming === 'own_turn_action') {
        if (state.currentPlayerId !== playerId) return false;
        if (state.challenge?.active === true) return false;
      }
      return true;
    },
    onActivate(state, action, helpers) {
      const huatuoId = action.playerId;
      helpers.getPlayer(huatuoId).turnFlags.jijiuUsed = true;

      if (state.challenge === null && state.policy.jijiuTiming === 'own_turn_action') {
        state.turnState.extraPlaysAllowed += 1;
      }

      const wildCards = wildCardsOf(helpers, huatuoId);
      if (wildCards.length === 0) return;

      const prompt: Omit<ChooseCardsPrompt, 'id'> = {
        kind: 'CHOOSE_CARDS',
        playerId: huatuoId,
        title: '急救：弃置多色牌',
        description: '选择一张多色牌作为【急救】的弃置代价。',
        canPass: false,
        eligibleCardUids: wildCards.map((card) => card.uid),
        minCount: 1,
        maxCount: 1,
        purpose: 'jijiu_wild_cost',
        sourceEffectId: JIJIU_SOURCE_ID,
      };
      helpers.suspendForPrompt(prompt, JIJIU_CARD_HANDLER_KEY, { huatuoId });
    },
  },
  continuations: [jijiuCardContinuation, jijiuTargetContinuation],
};

export const HUATUO_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['huatuo']!,
  skills: [qingnangSkill, jijiuSkill],
};
