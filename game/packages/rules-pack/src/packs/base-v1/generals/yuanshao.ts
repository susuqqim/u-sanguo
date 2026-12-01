import type { ChooseCardsPrompt, PlayerId } from '@u3k/protocol';
import type { GameEvent, PlayerState } from '@u3k/engine';
import { playerHasActiveSkill } from '@u3k/engine';

import type {
  ContinuationHandler,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  PlayRuleModifier,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const YUANSHAO_SLUG = 'yuanshao';
const LUANJI_SKILL_ID = 'yuanshao.luanji';
const XUEYI_SKILL_ID = 'yuanshao.xueyi';

const LUANJI_TARGET_HANDLER_KEY = 'skill:yuanshao.luanji:target';
const LUANJI_DISCARD_HANDLER_KEY = 'skill:yuanshao.luanji:discard';
const XUEYI_OVERFLOW_HANDLER_KEY = 'skill:yuanshao.xueyi:overflow';

const LUANJI_DISCARD_STEP = 'yuanshao.luanji.discard_step';

/** `Omit<PendingPrompt, 'id'>` is non-distributive in the engine contract. */
type ChooseCardsPayload = Omit<ChooseCardsPrompt, 'id'>;
type CustomEvent = Extract<GameEvent, { type: 'CUSTOM' }>;

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function otherActivePlayerIds(state: EngineState, playerId: PlayerId): PlayerId[] {
  return state.players
    .filter((player) => player.id !== playerId && !player.hasLeftGame)
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((player) => player.id);
}

/** Every active player in turn order, starting after `playerId`. */
function playersInTurnOrderFrom(
  state: EngineState,
  helpers: EngineHelpers,
  playerId: PlayerId,
): PlayerId[] {
  const ordered: PlayerId[] = [];
  const seen = new Set<PlayerId>([playerId]);
  let next = helpers.getNextPlayerId(playerId);
  for (let i = 0; i < state.players.length + 1; i += 1) {
    if (seen.has(next)) break;
    seen.add(next);
    if (!helpers.getPlayer(next).hasLeftGame) ordered.push(next);
    next = helpers.getNextPlayerId(next);
  }
  return ordered;
}

/** 【血裔】X: other 群-faction generals still in the match. */
function otherQunGeneralCount(state: EngineState, playerId: PlayerId): number {
  return state.players.filter(
    (player) =>
      player.id !== playerId &&
      !player.hasLeftGame &&
      player.general?.faction === 'qun',
  ).length;
}

function xueyiHandCap(state: EngineState, playerId: PlayerId): number {
  return 7 + 2 * otherQunGeneralCount(state, playerId);
}

// ---------------------------------------------------------------------------
// 乱击 (限定技): 每名其他角色摸 1 张，然后目标角色弃 1 张
// ---------------------------------------------------------------------------

const LUANJI_TARGET_CONTINUATION: ContinuationHandler = {
  key: LUANJI_TARGET_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const sourcePlayerId =
      typeof meta.sourcePlayerId === 'string' ? meta.sourcePlayerId : action.playerId;
    const eligibleIds = Array.isArray(meta.eligibleIds)
      ? meta.eligibleIds.filter((id): id is PlayerId => isString(id))
      : [];

    const targetId = action.targetIds[0];
    if (!targetId || !eligibleIds.includes(targetId)) return;

    const target = helpers.getPlayer(targetId);
    if (target.hasLeftGame) return;

    // LIFO: the CUSTOM step is pushed first so it resolves after every draw.
    helpers.pushEvent({
      type: 'CUSTOM',
      customType: LUANJI_DISCARD_STEP,
      actorId: sourcePlayerId,
      payload: { targetId },
    });

    // Reverse the draw order so the next seat resolves (and draws) first.
    const order = playersInTurnOrderFrom(state, helpers, sourcePlayerId);
    for (const playerId of [...order].reverse()) {
      helpers.pushEvent({
        type: 'DRAW_CARDS',
        playerId,
        count: 1,
        cause: 'skill',
        sourcePlayerId,
        sourceEffectId: LUANJI_SKILL_ID,
      });
    }
  },
};

const LUANJI_DISCARD_CONTINUATION: ContinuationHandler = {
  key: LUANJI_DISCARD_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const targetId =
      typeof meta.targetId === 'string' ? meta.targetId : action.playerId;
    const actorId =
      typeof meta.actorId === 'string' ? meta.actorId : state.currentPlayerId;

    const target = helpers.getPlayer(targetId);
    if (target.hasLeftGame) return;

    const held = new Set(target.hand.map((card) => card.uid));
    const uid = action.cardUids.find((candidate) => held.has(candidate));
    if (!uid) return;

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId: targetId,
      cardUids: [uid],
      cause: 'other_effect',
      sourcePlayerId: actorId,
      sourceEffectId: LUANJI_SKILL_ID,
    });
  },
};

/** APPLY of the deferred CUSTOM step: the chosen target discards one card. */
const LUANJI_DISCARD_STEP_HOOK: EventHook = {
  id: 'hook:yuanshao.luanji:discard_step',
  sourceId: LUANJI_SKILL_ID,
  phase: 'APPLY',
  eventTypes: ['CUSTOM'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event as CustomEvent;
    if (event.type !== 'CUSTOM' || event.customType !== LUANJI_DISCARD_STEP) return false;
    if (!event.actorId) return false;
    if (!helpers.hasActiveSkill(event.actorId, LUANJI_SKILL_ID)) return false;

    const targetId = event.payload.targetId;
    if (!isString(targetId)) return false;

    const target = helpers.getPlayer(targetId);
    return !target.hasLeftGame && target.hand.length > 0;
  },
  run(_state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event as CustomEvent;
    if (event.type !== 'CUSTOM' || event.customType !== LUANJI_DISCARD_STEP) return;

    const targetId = event.payload.targetId;
    if (!isString(targetId)) return;

    const target = helpers.getPlayer(targetId);
    if (target.hasLeftGame || target.hand.length === 0) return;

    const eligibleCardUids = target.hand.map((card) => card.uid);
    const prompt: ChooseCardsPayload = {
      kind: 'CHOOSE_CARDS',
      playerId: target.id,
      title: '乱击：弃置一张牌',
      description: '袁绍发动【乱击】，请弃置一张手牌。',
      canPass: false,
      sourceEventId: event.id,
      sourceEffectId: LUANJI_SKILL_ID,
      eligibleCardUids,
      minCount: 1,
      maxCount: 1,
      purpose: 'luanji_discard',
    };
    helpers.suspendForPrompt(prompt, LUANJI_DISCARD_HANDLER_KEY, {
      targetId: target.id,
      actorId: event.actorId,
      eligibleCardUids,
    });
  },
};

const LUANJI_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[YUANSHAO_SLUG]!.skills.find((skill) => skill.id === LUANJI_SKILL_ID);
  if (!meta) throw new Error('[yuanshao] missing skill meta for "yuanshao.luanji"');
  return {
    id: LUANJI_SKILL_ID,
    generalSlug: YUANSHAO_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    activeSkill: {
      skillId: LUANJI_SKILL_ID,
      name: meta.name,
      desc: meta.desc,
      isLimited: true,
      canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
        if (state.phase !== 'playing') return false;
        if (state.currentPlayerId !== playerId) return false;
        if (state.challenge?.active === true) return false;
        if (!helpers.hasActiveSkill(playerId, LUANJI_SKILL_ID)) return false;
        if (helpers.getPlayer(playerId).usedLimitedSkills.includes(LUANJI_SKILL_ID)) return false;
        return otherActivePlayerIds(state, playerId).length > 0;
      },
      onActivate(state: EngineState, action, helpers: EngineHelpers): void {
        const playerId = action.playerId;
        helpers.markLimitedSkillUsed(playerId, LUANJI_SKILL_ID);

        const eligibleIds = otherActivePlayerIds(state, playerId);
        if (eligibleIds.length === 0) return;

        helpers.suspendForPrompt(
          {
            kind: 'CHOOSE_TARGET',
            playerId,
            title: '乱击',
            description: '选择一名其他角色；所有其他角色各摸一张牌，然后该角色弃置一张牌。',
            canPass: false,
            sourceEffectId: LUANJI_SKILL_ID,
            eligiblePlayerIds: eligibleIds,
            minCount: 1,
            maxCount: 1,
          },
          LUANJI_TARGET_HANDLER_KEY,
          { sourcePlayerId: playerId, eligibleIds },
        );
      },
    },
    hooks: [LUANJI_DISCARD_STEP_HOOK],
    continuations: [LUANJI_TARGET_CONTINUATION, LUANJI_DISCARD_CONTINUATION],
  };
})();

// ---------------------------------------------------------------------------
// 血裔: 手牌上限 7 + 2 × 其他群势力角色数
// ---------------------------------------------------------------------------

const XUEYI_HAND_LIMIT: PlayRuleModifier = {
  id: 'skill:yuanshao.xueyi:hand_limit',
  sourceId: XUEYI_SKILL_ID,
  layer: 'L4_LIMITS',
  priority: 10,
  getMaxHandSize(state: EngineState, playerId: PlayerId, current: number | null): number | null {
    if (!playerHasActiveSkill(state, playerId, XUEYI_SKILL_ID)) return current;
    return xueyiHandCap(state, playerId);
  },
};

/** `block_extra_draw` BEFORE hook: truncate a draw that would exceed the cap. */
const XUEYI_BLOCK_HOOK: EventHook = {
  id: 'hook:yuanshao.xueyi:block_extra_draw',
  sourceId: XUEYI_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['DRAW_CARDS'],
  priority: 30,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (state.policy.xueyiOverflowPolicy !== 'block_extra_draw') return false;
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return false;
    if (event.cause === 'setup') return false;
    return helpers.hasActiveSkill(event.playerId, XUEYI_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return;

    const player = helpers.getPlayer(event.playerId);
    const cap = xueyiHandCap(state, event.playerId);
    const remaining = Math.max(0, cap - player.hand.length);
    if (event.count <= remaining) return;

    event.count = remaining;
    if (remaining === 0) frame.canceled = true;
  },
};

/** The xueyi owner whose hand exceeds the cap after this event (if any). */
function overflowingXueyiPlayer(
  state: EngineState,
  frame: ResolutionFrame,
  helpers: EngineHelpers,
): PlayerState | undefined {
  const event = frame.event;

  let playerId: PlayerId;
  if (event.type === 'DRAW_CARDS') {
    if (event.cause === 'setup' || event.replaced === true) return undefined;
    playerId = event.playerId;
  } else if (event.type === 'TRANSFER_CARDS') {
    playerId = event.toPlayerId;
  } else {
    return undefined;
  }

  const player = helpers.getPlayer(playerId);
  if (player.hasLeftGame) return undefined;
  if (!helpers.hasActiveSkill(playerId, XUEYI_SKILL_ID)) return undefined;
  if (player.hand.length <= xueyiHandCap(state, playerId)) return undefined;
  return player;
}

/** `discard_to_cap_immediately` AFTER hook: discard down to the cap at once. */
const XUEYI_OVERFLOW_HOOK: EventHook = {
  id: 'hook:yuanshao.xueyi:discard_to_cap',
  sourceId: XUEYI_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS', 'TRANSFER_CARDS'],
  priority: 60,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (state.policy.xueyiOverflowPolicy !== 'discard_to_cap_immediately') return false;
    return overflowingXueyiPlayer(state, frame, helpers) !== undefined;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const player = overflowingXueyiPlayer(state, frame, helpers);
    if (!player) return;

    const cap = xueyiHandCap(state, player.id);
    const excess = player.hand.length - cap;
    if (excess <= 0) return;

    const eligibleCardUids = player.hand.map((card) => card.uid);
    const prompt: ChooseCardsPayload = {
      kind: 'CHOOSE_CARDS',
      playerId: player.id,
      title: '血裔：弃置超出手牌上限的牌',
      description: `手牌上限为 ${cap}，请弃置 ${excess} 张牌。`,
      canPass: false,
      sourceEventId: frame.event.id,
      sourceEffectId: XUEYI_SKILL_ID,
      eligibleCardUids,
      minCount: excess,
      maxCount: excess,
      purpose: 'xueyi_overflow',
    };
    helpers.suspendForPrompt(prompt, XUEYI_OVERFLOW_HANDLER_KEY, {
      playerId: player.id,
      excess,
      cap,
      eligibleCardUids,
    });
  },
};

const XUEYI_OVERFLOW_CONTINUATION: ContinuationHandler = {
  key: XUEYI_OVERFLOW_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const playerId = typeof meta.playerId === 'string' ? meta.playerId : action.playerId;
    const excess = typeof meta.excess === 'number' ? meta.excess : 0;

    const player = helpers.getPlayer(playerId);
    const held = new Set(player.hand.map((card) => card.uid));
    const validUids = action.cardUids
      .filter((uid) => held.has(uid))
      .slice(0, Math.max(0, excess));
    if (validUids.length === 0) return;

    helpers.pushEvent({
      type: 'DISCARD_CARDS',
      playerId,
      cardUids: validUids,
      cause: 'overflow',
      sourcePlayerId: playerId,
      sourceEffectId: XUEYI_SKILL_ID,
    });
  },
};

const XUEYI_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[YUANSHAO_SLUG]!.skills.find((skill) => skill.id === XUEYI_SKILL_ID);
  if (!meta) throw new Error('[yuanshao] missing skill meta for "yuanshao.xueyi"');
  return {
    id: XUEYI_SKILL_ID,
    generalSlug: YUANSHAO_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    ruleModifiers: [XUEYI_HAND_LIMIT],
    hooks: [XUEYI_BLOCK_HOOK, XUEYI_OVERFLOW_HOOK],
    continuations: [XUEYI_OVERFLOW_CONTINUATION],
  };
})();

export const YUANSHAO_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[YUANSHAO_SLUG]!,
  skills: [LUANJI_SKILL, XUEYI_SKILL],
};
