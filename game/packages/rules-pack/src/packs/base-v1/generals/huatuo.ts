import type {
  CardInstance,
  ChooseCardsPrompt,
  ChooseTargetPrompt,
  MonoColor,
  PlayerId,
  RespondYesNoPrompt,
} from '@u3k/protocol';
import type {
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP, createCardInstance } from '../../../assets/asset-loader.js';

export const HUATUO_SKILL_QINGNANG = 'huatuo.qingnang';
export const HUATUO_SKILL_JIJIU = 'huatuo.jijiu';

const QINGNANG_SOURCE_ID = HUATUO_SKILL_QINGNANG;
const JIJIU_SOURCE_ID = HUATUO_SKILL_JIJIU;

const QINGNANG_CONFIRM_HANDLER_KEY = 'skill:huatuo.qingnang:confirm';
const JIJIU_CARD_HANDLER_KEY = 'skill:huatuo.jijiu:card';
const JIJIU_TARGET_HANDLER_KEY = 'skill:huatuo.jijiu:target';

const JIJIU_HAND_CAP = 7;

const COLOR_CN: Record<MonoColor, string> = {
  red: '红',
  yellow: '黄',
  blue: '蓝',
  green: '绿',
};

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
// 青囊：限定技，目标角色出牌前，视同你为其打出一张与基准牌颜色相同的【桃】。
// ---------------------------------------------------------------------------

function findReadyHuatuo(
  state: EngineState,
  helpers: EngineHelpers,
  excludePlayerId?: PlayerId,
) {
  return activePlayers(state).find(
    (player) =>
      player.id !== excludePlayerId &&
      helpers.hasActiveSkill(player.id, QINGNANG_SOURCE_ID) &&
      !player.usedLimitedSkills.includes(QINGNANG_SOURCE_ID),
  );
}

/**
 * Resolve 【青囊】 by dispatching a real virtual `PLAY_CARD(asSlug: 'tao')`
 * matching `state.baseCard.effectiveColor` on behalf of `targetId`:
 * - Updates the base card to the virtual same-colour 【桃】.
 * - Opens 【桃】's optional discard prompt so `targetId` may discard any number
 *   of cards matching that colour (and win if their hand empties).
 * - Counts as `targetId`'s turn play (`countTowardsTurnPlay: true`), so
 *   `targetId` neither plays again nor suffers a forced 1-card draw.
 * - Triggers normal `PLAY_CARD` listeners such as 孙权【救援】 / 吕布【无双】.
 */
function playVirtualQingnangTao(
  state: EngineState,
  huatuoId: PlayerId,
  targetId: PlayerId,
  helpers: EngineHelpers,
): void {
  const baseColor = state.baseCard.effectiveColor;
  if (baseColor === null) return;

  const huatuo = findPlayer(state, huatuoId);
  const target = findPlayer(state, targetId);
  if (!huatuo || huatuo.hasLeftGame || !target || target.hasLeftGame) return;

  helpers.markLimitedSkillUsed(huatuoId, QINGNANG_SOURCE_ID);

  const virtualTao = createCardInstance(
    `tao_${baseColor}`,
    `virtual_qingnang_${state.turnNumber}_${state.nextEventSeq + 1}`,
  );
  const colorCn = COLOR_CN[baseColor];

  helpers.addLog({
    type: 'skill',
    actorId: huatuoId,
    targetIds: [targetId],
    text:
      huatuoId === targetId
        ? `${huatuo.name}发动【青囊】，视同为自己打出一张${colorCn}色【桃】。`
        : `${huatuo.name}在 ${target.name} 出牌前发动【青囊】，视同为其打出一张${colorCn}色【桃】。`,
    effectSource: QINGNANG_SOURCE_ID,
  });

  helpers.pushEvent({
    type: 'PLAY_CARD',
    playerId: targetId,
    cardUids: [],
    cards: [virtualTao],
    asSlug: 'tao',
    effectiveView: {
      uid: virtualTao.uid,
      base: virtualTao,
      color: baseColor,
      slug: 'tao',
      asSlugs: [],
      kind: 'basic',
      tags: ['basic', 'mono', 'tao'],
      appliedModifiers: [QINGNANG_SOURCE_ID],
    },
    countTowardsTurnPlay: true,
    isVirtual: true,
    sourceEffectId: QINGNANG_SOURCE_ID,
  });
}

/**
 * RESPONSE(PRE_PLAY): before another player opens their turn action window,
 * ask an active Huatuo (whose 【青囊】 is still unused) whether to activate it.
 * On Huatuo's own turn, 【青囊】 is directly available in the action bar before
 * playing/drawing so his own turns aren't interrupted by an extra dialog.
 */
const qingnangPrePlayHook: EventHook = {
  id: 'skill:huatuo.qingnang:before_target_play',
  sourceId: QINGNANG_SOURCE_ID,
  phase: 'RESPONSE',
  eventTypes: ['PRE_PLAY'],
  priority: 30,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'PRE_PLAY') return false;
    if (state.phase !== 'playing') return false;
    if (state.challenge?.active === true) return false;
    if (state.baseCard.effectiveColor === null) return false;
    if (state.turnState.playedCardCount !== 0 || state.turnState.drewCardCount !== 0) return false;

    const target = findPlayer(state, frame.event.playerId);
    if (!target || target.hasLeftGame) return false;

    return findReadyHuatuo(state, helpers, target.id) !== undefined;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'PRE_PLAY') return;
    const baseColor = state.baseCard.effectiveColor;
    if (baseColor === null) return;

    const target = findPlayer(state, frame.event.playerId);
    if (!target || target.hasLeftGame) return;

    const huatuo = findReadyHuatuo(state, helpers, target.id);
    if (!huatuo) return;

    const colorCn = COLOR_CN[baseColor];
    const prompt: Omit<RespondYesNoPrompt, 'id'> = {
      kind: 'RESPOND_YES_NO',
      playerId: huatuo.id,
      title: '青囊',
      description: `${target.name} 即将出牌（手牌 ${target.hand.length} 张），是否发动【青囊】（限定技），视同为其打出一张${colorCn}色【桃】？`,
      canPass: false,
      yesLabel: `发动青囊（出${colorCn}色桃）`,
      noLabel: '不发动',
      sourceEventId: frame.event.id,
      sourceEffectId: QINGNANG_SOURCE_ID,
      contextData: {
        huatuoId: huatuo.id,
        targetId: target.id,
        baseColor,
      },
    };
    helpers.suspendForPrompt(prompt, QINGNANG_CONFIRM_HANDLER_KEY, {
      huatuoId: huatuo.id,
      targetId: target.id,
    });
  },
};

const qingnangConfirmContinuation: ContinuationHandler = {
  key: QINGNANG_CONFIRM_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_YES_NO' || action.choice !== true) return;

    const meta = continuation.meta ?? {};
    const huatuoId = readPlayerId(meta.huatuoId, action.playerId);
    const targetId = readPlayerId(meta.targetId, state.currentPlayerId);
    playVirtualQingnangTao(state, huatuoId, targetId, helpers);
  },
};

/** 青囊：限定技，目标角色出牌前，视同你为其打出一张与基准牌颜色相同的【桃】。 */
const qingnangSkill: SkillPlugin = {
  id: QINGNANG_SOURCE_ID,
  generalSlug: 'huatuo',
  name: '青囊',
  type: 'limited',
  desc: '限定技，目标角色出牌前，视同你为其打出一张与基准牌颜色相同的【桃】。',
  hooks: [qingnangPrePlayHook],
  activeSkill: {
    skillId: QINGNANG_SOURCE_ID,
    name: '青囊',
    desc: '限定技，出牌前视同为自己打出一张与基准牌颜色相同的【桃】（他人出牌前也会询问发动）。',
    isLimited: true,
    canActivate(state, playerId) {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;
      if (state.turnState.playedCardCount !== 0 || state.turnState.drewCardCount !== 0) return false;
      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.usedLimitedSkills.includes(QINGNANG_SOURCE_ID)) return false;
      return state.baseCard.effectiveColor !== null;
    },
    onActivate(state, action, helpers) {
      playVirtualQingnangTao(state, action.playerId, action.playerId, helpers);
    },
  },
  continuations: [qingnangConfirmContinuation],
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

      // 【急救】无每回合次数限制：只要持有多色牌且有可弃目标即可发动。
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
      // 记录本次发动（仅供参考/统计），不再作为每回合上限。
      helpers.getPlayer(huatuoId).turnFlags.jijiuUsed = true;

      // 主动技不结束出牌阶段：结算后（含 playedCardCount === 0 的首次行动）
      // 通过一次额外出牌额度重新打开华佗的行动窗口。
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
