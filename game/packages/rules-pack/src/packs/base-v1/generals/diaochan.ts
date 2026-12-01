import type {
  CardInstance,
  ChooseTargetPrompt,
  ClientAction,
  PlayerId,
  RespondYesNoPrompt,
  SkillId,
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

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

export const DIAOCHAN_SKILL_LIJIAN: SkillId = 'diaochan.lijian';
export const DIAOCHAN_SKILL_BIYUE: SkillId = 'diaochan.biyue';

const LIJIAN_SOURCE_ID = DIAOCHAN_SKILL_LIJIAN;
const BIYUE_SOURCE_ID = DIAOCHAN_SKILL_BIYUE;

const LIJIAN_PICK_TWO_HANDLER_KEY = 'skill:diaochan.lijian:pick_two';
const LIJIAN_PICK_FIRST_HANDLER_KEY = 'skill:diaochan.lijian:pick_first';
const BIYUE_CHOOSE_HANDLER_KEY = 'skill:diaochan.biyue:choose';

const SHUFFLE_HANDS_CUSTOM_TYPE = 'SHUFFLE_HANDS';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

/** 场上所有未离场的男性角色（按座次）。 */
function malePlayerIds(state: EngineState, excludeId?: PlayerId): PlayerId[] {
  return state.players
    .filter(
      (player) =>
        !player.hasLeftGame &&
        player.id !== excludeId &&
        player.general?.gender === 'M',
    )
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((player) => player.id);
}

// ---------------------------------------------------------------------------
// 离间
// ---------------------------------------------------------------------------

function suspendPickTwo(
  state: EngineState,
  helpers: EngineHelpers,
  diaochanId: PlayerId,
  eligibleIds: PlayerId[],
): void {
  const prompt: Omit<ChooseTargetPrompt, 'id'> = {
    kind: 'CHOOSE_TARGET',
    playerId: diaochanId,
    title: '离间：选择两名男性角色',
    description: '选择两名男性角色，他们的手牌将合池洗混后由你指定先手依次获得。',
    canPass: false,
    eligiblePlayerIds: [...eligibleIds],
    minCount: 2,
    maxCount: 2,
    sourceEffectId: LIJIAN_SOURCE_ID,
  };
  helpers.suspendForPrompt(prompt, LIJIAN_PICK_TWO_HANDLER_KEY, {
    diaochanId,
    eligibleIds: [...eligibleIds],
  });
}

function suspendPickFirst(
  helpers: EngineHelpers,
  diaochanId: PlayerId,
  targetA: PlayerId,
  targetB: PlayerId,
): void {
  const prompt: Omit<ChooseTargetPrompt, 'id'> = {
    kind: 'CHOOSE_TARGET',
    playerId: diaochanId,
    title: '离间：指定先手',
    description: '选择其中一名角色，由其开始依次获得洗混后的手牌。',
    canPass: false,
    eligiblePlayerIds: [targetA, targetB],
    minCount: 1,
    maxCount: 1,
    sourceEffectId: LIJIAN_SOURCE_ID,
  };
  helpers.suspendForPrompt(prompt, LIJIAN_PICK_FIRST_HANDLER_KEY, {
    diaochanId,
    targetA,
    targetB,
  });
}

/** 把选中玩家的手牌合池洗混，从 startFromPlayerId 起交替 1 张 1 张发回。 */
function resolveShuffleHands(
  state: EngineState,
  frame: ResolutionFrame,
  helpers: EngineHelpers,
): void {
  const event = frame.event;
  if (event.type !== 'CUSTOM') return;
  if (frame.canceled) return;
  if (event.customType !== SHUFFLE_HANDS_CUSTOM_TYPE) return;
  if (event.sourceEffectId !== LIJIAN_SOURCE_ID) return;
  if (frame.locals.shuffleHandsDone === true) return;

  const payload = event.payload ?? {};
  const rawTargets = Array.isArray(payload.targetIds)
    ? payload.targetIds.filter(isString)
    : [];
  // 外部 BEFORE Hook（如【空城】）可通过 frame.locals.immunePlayerIds 豁免玩家。
  const immuneIds = Array.isArray(frame.locals.immunePlayerIds)
    ? frame.locals.immunePlayerIds.filter(isString)
    : [];

  const participants = [...new Set(rawTargets)].filter((id) => {
    if (immuneIds.includes(id)) return false;
    const player = findPlayer(state, id);
    return player !== undefined && !player.hasLeftGame;
  });

  frame.locals.shuffleHandsDone = true;
  if (participants.length === 0) return;

  const requestedStart = isString(payload.startFromPlayerId)
    ? payload.startFromPlayerId
    : undefined;
  const startId =
    requestedStart !== undefined && participants.includes(requestedStart)
      ? requestedStart
      : participants[0]!;
  const startIndex = participants.indexOf(startId);
  const order = [
    ...participants.slice(startIndex),
    ...participants.slice(0, startIndex),
  ];

  // 合池：清空所有参与者手牌，合并后洗混。
  const pool: CardInstance[] = [];
  for (const id of participants) {
    const player = findPlayer(state, id);
    if (!player) continue;
    pool.push(...player.hand);
    player.hand = [];
  }
  const shuffled = helpers.shuffle(pool);

  for (let index = 0; index < shuffled.length; index += 1) {
    const targetId = order[index % order.length]!;
    const target = findPlayer(state, targetId);
    const card = shuffled[index];
    if (target && card) target.hand.push(card);
  }

  helpers.addLog({
    type: 'skill',
    actorId: event.actorId,
    targetIds: [...participants],
    text: `【离间】${participants.length} 名角色的手牌合池洗混后，从 ${startId} 开始依次获得`,
    effectSource: LIJIAN_SOURCE_ID,
  });

  // 手牌数变化后同步无双状态（0 张摸牌事件只触发引擎的无双重算）。
  for (const id of participants) {
    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: id,
      count: 0,
      cause: 'skill',
      sourceEffectId: LIJIAN_SOURCE_ID,
    });
  }
}

function shuffleHandsWhen(
  state: EngineState,
  frame: ResolutionFrame,
): boolean {
  const event = frame.event;
  if (event.type !== 'CUSTOM') return false;
  if (frame.canceled) return false;
  if (event.customType !== SHUFFLE_HANDS_CUSTOM_TYPE) return false;
  if (event.sourceEffectId !== LIJIAN_SOURCE_ID) return false;
  if (frame.locals.shuffleHandsDone === true) return false;
  const payload = event.payload ?? {};
  const targets = Array.isArray(payload.targetIds) ? payload.targetIds.filter(isString) : [];
  return targets.length > 0;
}

const shuffleHandsApplyHook: EventHook = {
  id: 'diaochan.lijian:shuffle-hands:apply',
  sourceId: LIJIAN_SOURCE_ID,
  phase: 'APPLY',
  eventTypes: ['CUSTOM'],
  priority: 50,
  when: shuffleHandsWhen,
  run: resolveShuffleHands,
};

/** APPLY 已被外部打断时兜底再结算一次（resolvedTriggerIds 之外的重复保护）。 */
const shuffleHandsAfterHook: EventHook = {
  id: 'diaochan.lijian:shuffle-hands:after',
  sourceId: LIJIAN_SOURCE_ID,
  phase: 'AFTER',
  eventTypes: ['CUSTOM'],
  priority: 50,
  when: shuffleHandsWhen,
  run: resolveShuffleHands,
};

const lijianPickTwoContinuation: ContinuationHandler = {
  key: LIJIAN_PICK_TWO_HANDLER_KEY,
  handle(state: EngineState, action: ClientAction, continuation, _frame, helpers): void {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const diaochanId = isString(meta.diaochanId) ? meta.diaochanId : action.playerId;
    const eligible = Array.isArray(meta.eligibleIds)
      ? meta.eligibleIds.filter(isString)
      : [];

    const targets = [...new Set(action.targetIds)].filter((id) =>
      eligible.includes(id),
    );
    if (targets.length < 2) {
      suspendPickTwo(state, helpers, diaochanId, eligible);
      return;
    }

    suspendPickFirst(helpers, diaochanId, targets[0]!, targets[1]!);
  },
};

const lijianPickFirstContinuation: ContinuationHandler = {
  key: LIJIAN_PICK_FIRST_HANDLER_KEY,
  handle(state: EngineState, action: ClientAction, continuation, _frame, helpers): void {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const diaochanId = isString(meta.diaochanId) ? meta.diaochanId : action.playerId;
    const targetA = isString(meta.targetA) ? meta.targetA : undefined;
    const targetB = isString(meta.targetB) ? meta.targetB : undefined;
    if (!targetA || !targetB) return;

    const firstId = action.targetIds.find((id) => id === targetA || id === targetB);
    if (!firstId) {
      suspendPickFirst(helpers, diaochanId, targetA, targetB);
      return;
    }
    const secondId = firstId === targetA ? targetB : targetA;

    helpers.pushEvent({
      type: 'CUSTOM',
      customType: SHUFFLE_HANDS_CUSTOM_TYPE,
      actorId: diaochanId,
      payload: {
        targetIds: [firstId, secondId],
        startFromPlayerId: firstId,
      },
      sourceEffectId: LIJIAN_SOURCE_ID,
    });
  },
};

/** 离间：限定技，指定两名男性角色合池洗混，并指定由其一开始交替获得手牌。 */
const lijianSkill: SkillPlugin = {
  id: DIAOCHAN_SKILL_LIJIAN,
  generalSlug: 'diaochan',
  name: '离间',
  type: 'limited',
  desc: '限定技，你可以指定两名男性角色。他们将手牌洗混，然后你指定其中一名玩家开始依次获得这些牌。',
  hooks: [shuffleHandsApplyHook, shuffleHandsAfterHook],
  continuations: [lijianPickTwoContinuation, lijianPickFirstContinuation],
  activeSkill: {
    skillId: DIAOCHAN_SKILL_LIJIAN,
    name: '离间',
    desc: '限定技，你可以指定两名男性角色。他们将手牌洗混，然后你指定其中一名玩家开始依次获得这些牌。',
    isLimited: true,
    canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.usedLimitedSkills.includes(DIAOCHAN_SKILL_LIJIAN)) return false;
      if (!helpers.hasActiveSkill(playerId, DIAOCHAN_SKILL_LIJIAN)) return false;

      return malePlayerIds(state, playerId).length >= 2;
    },
    onActivate(
      state: EngineState,
      action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>,
      helpers: EngineHelpers,
    ): void {
      const diaochanId = action.playerId;
      helpers.markLimitedSkillUsed(diaochanId, DIAOCHAN_SKILL_LIJIAN);

      const eligible = malePlayerIds(state, diaochanId);
      if (eligible.length < 2) return;
      suspendPickTwo(state, helpers, diaochanId, eligible);
    },
  },
};

// ---------------------------------------------------------------------------
// 闭月
// ---------------------------------------------------------------------------

/** 牌堆或（排除基准牌的）弃牌堆是否还有可看的牌。 */
function hasPeekableCard(state: EngineState): boolean {
  if (state.deck.length > 0) return true;
  const baseUid = state.baseCard.card?.uid;
  return state.discardPile.some((card) => card.uid !== baseUid);
}

/** 牌堆耗尽时把弃牌堆（保留基准牌）洗回牌堆，与引擎摸牌逻辑一致。 */
function ensureDeckHasCard(state: EngineState, helpers: EngineHelpers): boolean {
  if (state.deck.length > 0) return true;

  const baseUid = state.baseCard.card?.uid;
  const recyclable =
    baseUid === undefined
      ? [...state.discardPile]
      : state.discardPile.filter((card) => card.uid !== baseUid);
  if (recyclable.length === 0) return false;

  state.discardPile =
    baseUid === undefined ? [] : state.discardPile.filter((card) => card.uid === baseUid);
  state.deck = helpers.shuffle(recyclable);
  return true;
}

/**
 * 闭月 BEFORE 钩子：结束阶段偷看牌堆顶一张牌，询问是否获得。
 * 选牌结果由 Continuation 处理，结算后 TURN_END 继续推进。
 */
const biyueTurnEndHook: EventHook = {
  id: 'diaochan.biyue:turn-end',
  sourceId: BIYUE_SOURCE_ID,
  phase: 'BEFORE',
  eventTypes: ['TURN_END'],
  priority: 30,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.event.type !== 'TURN_END') return false;
    if (frame.canceled) return false;
    if (frame.locals.biyueAsked === true) return false;
    const playerId = frame.event.playerId;
    if (!helpers.hasActiveSkill(playerId, BIYUE_SOURCE_ID)) return false;
    return hasPeekableCard(state);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    if (frame.event.type !== 'TURN_END') return;
    frame.locals.biyueAsked = true;

    if (!ensureDeckHasCard(state, helpers)) return;
    const peeked = state.deck[0];
    if (!peeked) return;

    const playerId = frame.event.playerId;
    const prompt: Omit<RespondYesNoPrompt, 'id'> = {
      kind: 'RESPOND_YES_NO',
      playerId,
      title: `闭月：是否获得【${peeked.nameCn}】`,
      description: `你查看了牌堆顶的【${peeked.nameCn}】，选择获得它或将其置入弃牌堆。`,
      canPass: false,
      yesLabel: '获得',
      noLabel: '置入弃牌堆',
      sourceEventId: frame.event.id,
      sourceEffectId: BIYUE_SOURCE_ID,
      contextData: {
        cardUid: peeked.uid,
        cardName: peeked.nameCn,
      },
    };
    helpers.suspendForPrompt(prompt, BIYUE_CHOOSE_HANDLER_KEY, {
      playerId,
      cardUid: peeked.uid,
    });
  },
};

const biyueChooseContinuation: ContinuationHandler = {
  key: BIYUE_CHOOSE_HANDLER_KEY,
  handle(state: EngineState, action: ClientAction, continuation, _frame, helpers): void {
    if (action.type !== 'RESPOND_YES_NO') return;

    const meta = continuation.meta ?? {};
    const playerId = isString(meta.playerId) ? meta.playerId : action.playerId;
    if (action.playerId !== playerId) return;
    const player = findPlayer(state, playerId);
    if (!player) return;

    const cardUid = isString(meta.cardUid) ? meta.cardUid : undefined;
    const index = cardUid
      ? state.deck.findIndex((card) => card.uid === cardUid)
      : state.deck.length > 0
        ? 0
        : -1;
    if (index < 0) return;

    const [card] = state.deck.splice(index, 1);
    if (!card) return;

    if (action.choice) {
      player.hand.push(card);
      helpers.addLog({
        type: 'skill',
        actorId: playerId,
        text: `【闭月】获得牌堆顶的【${card.nameCn}】`,
        effectSource: BIYUE_SOURCE_ID,
      });
      // 手牌变化后同步无双状态。
      helpers.pushEvent({
        type: 'DRAW_CARDS',
        playerId,
        count: 0,
        cause: 'skill',
        sourceEffectId: BIYUE_SOURCE_ID,
      });
      return;
    }

    state.discardPile.push(card);
    helpers.addLog({
      type: 'skill',
      actorId: playerId,
      text: `【闭月】将牌堆顶的【${card.nameCn}】置入弃牌堆`,
      effectSource: BIYUE_SOURCE_ID,
    });
  },
};

/** 闭月：结束阶段可以查看牌堆顶一张牌，然后获得或置入弃牌堆。 */
const biyueSkill: SkillPlugin = {
  id: DIAOCHAN_SKILL_BIYUE,
  generalSlug: 'diaochan',
  name: '闭月',
  type: 'normal',
  desc: '结束阶段，你可以查看牌堆顶一张牌，然后获得或将其置入弃牌堆。',
  hooks: [biyueTurnEndHook],
  continuations: [biyueChooseContinuation],
};

export const DIAOCHAN_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['diaochan']!,
  skills: [lijianSkill, biyueSkill],
};
