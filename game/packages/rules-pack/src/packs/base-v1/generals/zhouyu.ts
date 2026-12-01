import type { ChooseColorPrompt, ChooseTargetPrompt, MonoColor, PlayerId } from '@u3k/protocol';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';
import { playerHasActiveSkill } from '@u3k/engine';

export const ZHOUYU_SKILL_YINGZI = 'zhouyu.yingzi';
export const ZHOUYU_SKILL_FANJIAN = 'zhouyu.fanjian';

const YINGZI_STARTING_HAND = 6;
const FANJIAN_DRAW_COUNT = 3;
const FANJIAN_SOURCE_ID = ZHOUYU_SKILL_FANJIAN;
const FANJIAN_TARGET_HANDLER_KEY = 'skill:zhouyu.fanjian:target';
const FANJIAN_COLOR_HANDLER_KEY = 'skill:zhouyu.fanjian:color';

const CHOOSABLE_COLORS: MonoColor[] = ['red', 'yellow', 'blue', 'green'];

function isMonoColor(value: unknown): value is MonoColor {
  return typeof value === 'string' && (CHOOSABLE_COLORS as string[]).includes(value);
}

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

/** Every player still in the match other than `playerId`. */
function otherActivePlayerIds(state: EngineState, playerId: PlayerId): PlayerId[] {
  return state.players
    .filter((player) => !player.hasLeftGame && player.id !== playerId)
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((player) => player.id);
}

/** 英姿：起始手牌 6 张（L4 限制层）。 */
const yingziSkill: SkillPlugin = {
  id: ZHOUYU_SKILL_YINGZI,
  generalSlug: 'zhouyu',
  name: '英姿',
  type: 'normal',
  desc: '你的起始手牌为6张。',
  ruleModifiers: [
    {
      id: 'zhouyu.yingzi:starting-hand',
      sourceId: ZHOUYU_SKILL_YINGZI,
      layer: 'L4_LIMITS',
      priority: 10,
      getStartingHandSize(state, playerId, current) {
        return playerHasActiveSkill(state, playerId, ZHOUYU_SKILL_YINGZI)
          ? YINGZI_STARTING_HAND
          : current;
      },
    },
  ],
};

function suspendChooseColor(
  state: EngineState,
  helpers: EngineHelpers,
  casterId: PlayerId,
  targetId: PlayerId,
): void {
  const caster = findPlayer(state, casterId);
  const prompt: Omit<ChooseColorPrompt, 'id'> = {
    kind: 'CHOOSE_COLOR',
    playerId: targetId,
    title: '反间：选择基准色',
    description: `${caster?.name ?? casterId} 发动【反间】，请选择一个颜色作为基准色。`,
    canPass: false,
    allowedColors: [...CHOOSABLE_COLORS],
    sourceEffectId: FANJIAN_SOURCE_ID,
  };
  helpers.suspendForPrompt(prompt, FANJIAN_COLOR_HANDLER_KEY, {
    fanjianCasterId: casterId,
    fanjianTargetId: targetId,
  });
}

/**
 * 反间 的 AFTER 钩子：目标所选颜色成为基准色后，展示牌堆顶牌；
 * 顶牌颜色与基准色不同（含多色牌）时，目标再摸 3 张。
 */
const fanjianRevealHook: EventHook = {
  id: 'zhouyu.fanjian:after-reveal',
  sourceId: FANJIAN_SOURCE_ID,
  phase: 'AFTER',
  eventTypes: ['REVEAL_TOP_DECK'],
  priority: 50,
  when(state, frame) {
    if (frame.event.type !== 'REVEAL_TOP_DECK') return false;
    if (frame.event.purpose !== 'fanjian') return false;
    if (frame.event.sourceEffectId !== FANJIAN_SOURCE_ID) return false;
    const chosen = state.turnState.custom.fanjianChosenColor;
    return isMonoColor(chosen);
  },
  run(state, frame, helpers) {
    const event = frame.event;
    if (event.type !== 'REVEAL_TOP_DECK') return;

    const revealed = event.revealedCards?.[0];
    if (!revealed) return;

    const chosen = state.turnState.custom.fanjianChosenColor;
    if (!isMonoColor(chosen)) return;

    // 多色牌（wild）永远不会等于基准单色，因此同样触发摸牌。
    if (revealed.baseColor === chosen) return;

    const casterFlag = state.turnState.custom.fanjianCasterId;
    const casterId = typeof casterFlag === 'string' ? casterFlag : event.playerId;

    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: event.playerId,
      count: FANJIAN_DRAW_COUNT,
      cause: 'skill',
      sourcePlayerId: casterId,
      sourceEffectId: FANJIAN_SOURCE_ID,
    });
  },
};

/** 反间：限定技，选择目标 → 其选择基准色 → 展示牌堆顶牌。 */
const fanjianSkill: SkillPlugin = {
  id: ZHOUYU_SKILL_FANJIAN,
  generalSlug: 'zhouyu',
  name: '反间',
  type: 'limited',
  desc: '限定技，选择目标角色，令其选择一个颜色成为基准色，然后展示牌堆顶牌，如果颜色与基准色不同则其摸3张牌。',
  hooks: [fanjianRevealHook],
  activeSkill: {
    skillId: ZHOUYU_SKILL_FANJIAN,
    name: '反间',
    desc: '限定技，选择目标角色，令其选择一个颜色成为基准色，然后展示牌堆顶牌，如果颜色与基准色不同则其摸3张牌。',
    isLimited: true,
    canActivate(state, playerId, helpers) {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;
      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.usedLimitedSkills.includes(ZHOUYU_SKILL_FANJIAN)) return false;
      if (!helpers.hasActiveSkill(playerId, ZHOUYU_SKILL_FANJIAN)) return false;
      return otherActivePlayerIds(state, playerId).length > 0;
    },
    onActivate(state, action, helpers) {
      const casterId = action.playerId;
      helpers.markLimitedSkillUsed(casterId, ZHOUYU_SKILL_FANJIAN);

      const presetTarget = action.targetIds?.[0];
      if (presetTarget && presetTarget !== casterId) {
        const target = findPlayer(state, presetTarget);
        if (target && !target.hasLeftGame) {
          suspendChooseColor(state, helpers, casterId, presetTarget);
          return;
        }
      }

      const eligible = otherActivePlayerIds(state, casterId);
      if (eligible.length === 0) return;

      const prompt: Omit<ChooseTargetPrompt, 'id'> = {
        kind: 'CHOOSE_TARGET',
        playerId: casterId,
        title: '反间：选择目标',
        description: '请选择一名其他角色作为【反间】的目标。',
        canPass: false,
        eligiblePlayerIds: eligible,
        minCount: 1,
        maxCount: 1,
        sourceEffectId: FANJIAN_SOURCE_ID,
      };
      helpers.suspendForPrompt(prompt, FANJIAN_TARGET_HANDLER_KEY, {
        fanjianCasterId: casterId,
      });
    },
  },
  continuations: [
    {
      key: FANJIAN_TARGET_HANDLER_KEY,
      handle(state, action, continuation, _frame: ResolutionFrame | undefined, helpers) {
        if (action.type !== 'RESPOND_TARGETS') return;
        const meta = continuation.meta ?? {};
        const casterId =
          typeof meta.fanjianCasterId === 'string' ? meta.fanjianCasterId : state.currentPlayerId;
        const targetId = action.targetIds[0];
        if (!targetId || targetId === casterId) return;
        const target = findPlayer(state, targetId);
        if (!target || target.hasLeftGame) return;
        suspendChooseColor(state, helpers, casterId, targetId);
      },
    },
    {
      key: FANJIAN_COLOR_HANDLER_KEY,
      handle(state, action, continuation, _frame: ResolutionFrame | undefined, helpers) {
        if (action.type !== 'RESPOND_COLOR') return;
        const meta = continuation.meta ?? {};
        const targetId =
          typeof meta.fanjianTargetId === 'string' ? meta.fanjianTargetId : action.playerId;
        const casterId =
          typeof meta.fanjianCasterId === 'string' ? meta.fanjianCasterId : state.currentPlayerId;
        if (action.playerId !== targetId) return;

        state.baseCard.effectiveColor = action.color;
        state.turnState.custom.fanjianChosenColor = action.color;
        state.turnState.custom.fanjianCasterId = casterId;
        state.turnState.custom.fanjianTargetId = targetId;

        helpers.addLog({
          type: 'skill',
          actorId: casterId,
          targetIds: [targetId],
          text: `【反间】选定基准色：${action.color}，展示牌堆顶牌`,
          effectSource: FANJIAN_SOURCE_ID,
        });

        // 发动主动技不结束出牌阶段：结算后回到周瑜的行动窗口。
        state.turnState.extraPlaysAllowed += 1;

        helpers.pushEvent({
          type: 'REVEAL_TOP_DECK',
          playerId: targetId,
          count: 1,
          purpose: 'fanjian',
          sourceEffectId: FANJIAN_SOURCE_ID,
        });
      },
    },
  ],
};

export const ZHOUYU_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['zhouyu']!,
  skills: [yingziSkill, fanjianSkill],
};
