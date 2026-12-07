import type { CardInstance, ChooseCardsPrompt, PlayerId, RespondYesNoPrompt } from '@u3k/protocol';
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

export const XUCHU_SKILL_LUOYI = 'xuchu.luoyi';

const LUOYI_SOURCE_ID = XUCHU_SKILL_LUOYI;
const LUOYI_PICK_JIU_HANDLER_KEY = 'skill:xuchu.luoyi:pick_jiu';
const LUOYI_MODE_HANDLER_KEY = 'skill:xuchu.luoyi:mode';

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

/** A card counts as 【酒】 by its effective slug (L1/L2 modifiers included). */
function isJiuCard(helpers: EngineHelpers, playerId: PlayerId, card: CardInstance): boolean {
  const view = helpers.queryCardView(playerId, card);
  return view.slug === 'jiu' || view.asSlugs.includes('jiu');
}

function findJiuCards(helpers: EngineHelpers, playerId: PlayerId): CardInstance[] {
  return helpers.getPlayer(playerId).hand.filter((card) => isJiuCard(helpers, playerId, card));
}

/**
 * 裸衣摸牌结算后，请许褚从手牌中选一张【酒】，再决定把它当作
 * 【酒杀】还是【决斗】使用。
 */
const luoyiDrawHook: EventHook = {
  id: 'xuchu.luoyi:after-draw',
  sourceId: LUOYI_SOURCE_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 40,
  when(_state: EngineState, frame: ResolutionFrame) {
    return frame.event.type === 'DRAW_CARDS' && frame.event.sourceEffectId === LUOYI_SOURCE_ID;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
    if (frame.event.type !== 'DRAW_CARDS') return;
    const playerId = frame.event.playerId;
    const player = findPlayer(state, playerId);
    if (!player) return;

    const jiuCards = findJiuCards(helpers, playerId);
    if (jiuCards.length === 0) {
      // 摸到非【酒】时，裸衣不再转化；确保许褚仍有正常的出牌机会，
      // 否则回合流程会在 playedCardCount === 0 时直接结束回合。
      helpers.addLog({
        type: 'skill',
        actorId: playerId,
        text: '许褚【裸衣】摸牌后手中无【酒】，本回合继续正常出牌',
        effectSource: LUOYI_SOURCE_ID,
      });
      if (state.turnState.playedCardCount === 0) {
        state.turnState.extraPlaysAllowed = Math.max(state.turnState.extraPlaysAllowed, 1);
      }
      return;
    }

    const prompt: Omit<ChooseCardsPrompt, 'id'> = {
      kind: 'CHOOSE_CARDS',
      playerId,
      title: '裸衣：选择【酒】',
      description: '选择一张【酒】，决定它当作【酒杀】还是【决斗】使用。',
      canPass: false,
      eligibleCardUids: jiuCards.map((card) => card.uid),
      minCount: 1,
      maxCount: 1,
      purpose: 'luoyi_pick_jiu',
      sourceEffectId: LUOYI_SOURCE_ID,
    };
    helpers.suspendForPrompt(prompt, LUOYI_PICK_JIU_HANDLER_KEY, { playerId });
  },
};

const luoyiPickJiuContinuation: ContinuationHandler = {
  key: LUOYI_PICK_JIU_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_CARDS' || action.cardUids.length === 0) return;

    const meta = continuation.meta ?? {};
    const playerId: PlayerId =
      typeof meta.playerId === 'string' ? meta.playerId : state.currentPlayerId;
    const uid = action.cardUids[0];
    if (!uid) return;

    const player = helpers.getPlayer(playerId);
    const jiu = player.hand.find((card) => card.uid === uid);
    if (!jiu || !isJiuCard(helpers, playerId, jiu)) return;

    const prompt: Omit<RespondYesNoPrompt, 'id'> = {
      kind: 'RESPOND_YES_NO',
      playerId,
      title: '裸衣：选择用法',
      description: '将这张【酒】当作【酒杀】使用，还是当作【决斗】使用？',
      canPass: false,
      yesLabel: '当作【酒杀】使用',
      noLabel: '当作【决斗】使用',
      sourceEffectId: LUOYI_SOURCE_ID,
    };
    helpers.suspendForPrompt(prompt, LUOYI_MODE_HANDLER_KEY, { playerId, jiuUid: uid });
  },
};

const luoyiModeContinuation: ContinuationHandler = {
  key: LUOYI_MODE_HANDLER_KEY,
  handle(state, action, continuation, _frame, helpers) {
    if (action.type !== 'RESPOND_YES_NO') return;

    const meta = continuation.meta ?? {};
    const playerId: PlayerId =
      typeof meta.playerId === 'string' ? meta.playerId : state.currentPlayerId;
    const uid = meta.jiuUid;
    if (typeof uid !== 'string') return;

    const card = helpers.getPlayer(playerId).hand.find((entry) => entry.uid === uid);
    if (!card) return;

    helpers.pushEvent({
      type: 'PLAY_CARD',
      playerId,
      cardUids: [card.uid],
      cards: [card],
      asSlug: action.choice === true ? 'jiu_sha' : 'jue_dou',
      countTowardsTurnPlay: true,
      sourceEffectId: LUOYI_SOURCE_ID,
      isVirtual: false,
    });
  },
};

/** 裸衣：摸一张牌，然后把一张【酒】当作【酒杀】/【决斗】使用。 */
const luoyiSkill: SkillPlugin = {
  id: LUOYI_SOURCE_ID,
  generalSlug: 'xuchu',
  name: '裸衣',
  type: 'normal',
  desc: '非“决战”状态时，你可以摸一张牌，然后将一张【酒】当作【酒杀】/【决斗】使用。',
  hooks: [luoyiDrawHook],
  activeSkill: {
    skillId: LUOYI_SOURCE_ID,
    name: '裸衣',
    desc: '非“决战”状态时，你可以摸一张牌，然后将一张【酒】当作【酒杀】/【决斗】使用。',
    canActivate(state, playerId, _helpers) {
      if (state.phase !== 'playing') return false;
      if (state.currentPlayerId !== playerId) return false;
      if (state.challenge?.active === true) return false;
      if (state.turnState.playedCardCount !== 0) return false;
      if (state.turnState.drewCardCount !== 0) return false;

      const player = findPlayer(state, playerId);
      if (!player || player.hasLeftGame) return false;
      if (player.turnFlags.luoyiUsed === true) return false;

      // 手牌无【酒】也可发动：先摸一张，摸到【酒】再转化。
      return true;
    },
    onActivate(state, action, helpers) {
      const player = helpers.getPlayer(action.playerId);
      player.turnFlags.luoyiUsed = true;

      helpers.pushEvent({
        type: 'DRAW_CARDS',
        playerId: action.playerId,
        count: 1,
        cause: 'skill',
        sourcePlayerId: action.playerId,
        sourceEffectId: LUOYI_SOURCE_ID,
      });
    },
  },
  continuations: [luoyiPickJiuContinuation, luoyiModeContinuation],
};

export const XUCHU_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['xuchu']!,
  skills: [luoyiSkill],
};
