import type { PlayerId } from '@u3k/protocol';

import type {
  CardViewModifier,
  EngineHelpers,
  EngineState,
  EventHook,
  GeneralPlugin,
  ResolutionFrame,
  SkillPlugin,
} from '../../../types.js';

import { GENERAL_MAP } from '../../../assets/asset-loader.js';

const YLW_SLUG = 'yanliangwenchou';
const SHUANGXIONG_SKILL_ID = 'yanliangwenchou.shuangxiong';

const JUE_DOU_SLUG = 'jue_dou';
const JIU_SHA_SLUG = 'jiu_sha';
const SHA_TAG = 'sha';

/** Per-turn flags set when the revealed colour matches the current base colour. */
const FLAG_USED = 'shuangxiongUsed';
const FLAG_COLOR = 'shuangxiongColor';
const FLAG_UNLIMITED_DUEL = 'shuangxiongUnlimitedDuel';

type RevealTopDeckEvent = Extract<ResolutionFrame['event'], { type: 'REVEAL_TOP_DECK' }>;
type PlayCardEvent = Extract<ResolutionFrame['event'], { type: 'PLAY_CARD' }>;

// ---------------------------------------------------------------------------
// 双雄：展示牌堆顶
// ---------------------------------------------------------------------------

/**
 * 【双雄】AFTER REVEAL_TOP_DECK:
 * - mismatch (or no base colour): draw 1 and end the turn without an extra window;
 * - match: this turn's same-colour 【杀】 alias 【决斗】/【酒杀】, duels are unlimited,
 *   and the skill is lost for the rest of the match.
 */
const SHUANGXIONG_REVEAL_HOOK: EventHook = {
  id: 'hook:yanliangwenchou.shuangxiong:reveal',
  sourceId: SHUANGXIONG_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['REVEAL_TOP_DECK'],
  priority: 30,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    if (frame.canceled) return false;
    const event = frame.event as RevealTopDeckEvent;
    if (event.type !== 'REVEAL_TOP_DECK') return false;
    if (event.purpose !== 'shuangxiong') return false;
    if (!event.revealedCards || event.revealedCards.length === 0) return false;
    return helpers.hasActiveSkill(event.playerId, SHUANGXIONG_SKILL_ID);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event as RevealTopDeckEvent;
    if (event.type !== 'REVEAL_TOP_DECK') return;

    const revealed = event.revealedCards?.[0];
    if (!revealed) return;

    const playerId = event.playerId;
    const player = helpers.getPlayer(playerId);
    const baseColor =
      state.baseCard.effectiveColor ?? state.baseCard.card?.baseColor ?? null;
    const matches = baseColor !== null && revealed.baseColor === baseColor;

    if (!matches) {
      state.turnState.custom['shuangxiongEndTurn'] = true;
      helpers.pushEvent({
        type: 'DRAW_CARDS',
        playerId,
        count: 1,
        cause: 'skill',
        sourcePlayerId: playerId,
        sourceEffectId: SHUANGXIONG_SKILL_ID,
      });
      helpers.addLog({
        type: 'skill',
        actorId: playerId,
        targetIds: [playerId],
        text: `颜良文丑【双雄】展示【${revealed.nameCn}】，颜色与基准牌不同，摸一张牌。`,
        effectSource: SHUANGXIONG_SKILL_ID,
      });
      return;
    }

    player.turnFlags[FLAG_COLOR] = revealed.baseColor;
    player.turnFlags[FLAG_UNLIMITED_DUEL] = true;
    if (!player.lostSkills.includes(SHUANGXIONG_SKILL_ID)) {
      player.lostSkills.push(SHUANGXIONG_SKILL_ID);
    }
    state.turnState.extraPlaysAllowed = Math.max(state.turnState.extraPlaysAllowed, 1);
    helpers.addLog({
      type: 'skill',
      actorId: playerId,
      targetIds: [playerId],
      text: `颜良文丑【双雄】展示【${revealed.nameCn}】，本回合该颜色【杀】视为【决斗】/【酒杀】。`,
      effectSource: SHUANGXIONG_SKILL_ID,
    });
  },
};

// ---------------------------------------------------------------------------
// 双雄：同色【杀】视同【决斗】/【酒杀】（L2_AS_CARD）
// ---------------------------------------------------------------------------

const SHUANGXIONG_AS_CARD_MODIFIER: CardViewModifier = {
  id: 'modifier:yanliangwenchou.shuangxiong:sha_as_duel',
  sourceId: SHUANGXIONG_SKILL_ID,
  layer: 'L2_AS_CARD',
  priority: 25,
  appliesTo(state: EngineState, ownerId: PlayerId, view): boolean {
    const owner = state.players.find((player) => player.id === ownerId);
    const color = owner?.turnFlags[FLAG_COLOR];
    if (typeof color !== 'string') return false;
    if (view.color !== color) return false;
    if (!view.tags.includes(SHA_TAG)) return false;
    if (view.slug === JIU_SHA_SLUG || view.asSlugs.includes(JIU_SHA_SLUG)) return false;
    return true;
  },
  transform(_state: EngineState, _ownerId: PlayerId, view) {
    return { ...view, asSlugs: [...view.asSlugs, JUE_DOU_SLUG, JIU_SHA_SLUG] };
  },
};

// ---------------------------------------------------------------------------
// 双雄：本回合可打出任意数量的【决斗】
// ---------------------------------------------------------------------------

/**
 * After a 决斗 fully resolves (the 决战 chain is no longer active), open one
 * more action window as long as 颜良文丑 still holds a card that may serve as a
 * 决斗. Non-duel plays never extend the chain, and PASS ends the turn normally.
 */
const SHUANGXIONG_CONVERT_PLAY_HOOK: EventHook = {
  id: 'hook:yanliangwenchou.shuangxiong:convert_play',
  sourceId: SHUANGXIONG_SKILL_ID,
  phase: 'BEFORE',
  eventTypes: ['PLAY_CARD'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event as PlayCardEvent;
    if (event.type !== 'PLAY_CARD') return false;
    if (event.asSlug === JUE_DOU_SLUG || event.asSlug === JIU_SHA_SLUG) return false;
    const player = state.players.find((candidate) => candidate.id === event.playerId);
    const color = player?.turnFlags[FLAG_COLOR];
    if (typeof color !== 'string') return false;
    const card = event.cards[event.cards.length - 1];
    if (!card || card.slug === JIU_SHA_SLUG) return false;
    const viewColor = event.effectiveView?.color ?? card.baseColor;
    const tags = event.effectiveView?.tags ?? card.baseTags;
    return viewColor === color && tags.includes(SHA_TAG);
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event as PlayCardEvent;
    if (event.type !== 'PLAY_CARD') return;
    const targetSlug = state.challenge?.active ? JIU_SHA_SLUG : JUE_DOU_SLUG;
    event.asSlug = targetSlug;
    helpers.addLog({
      type: 'skill',
      actorId: event.playerId,
      text: `颜良文丑【双雄】将此【杀】视同【${targetSlug === JIU_SHA_SLUG ? '酒杀' : '决斗'}】打出。`,
      effectSource: SHUANGXIONG_SKILL_ID,
    });
  },
};

const SHUANGXIONG_UNLIMITED_DUEL_HOOK: EventHook = {
  id: 'hook:yanliangwenchou.shuangxiong:unlimited_duel',
  sourceId: SHUANGXIONG_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['PLAY_CARD'],
  priority: 25,
  when(state: EngineState, frame: ResolutionFrame): boolean {
    const event = frame.event as PlayCardEvent;
    if (event.type !== 'PLAY_CARD') return false;
    if (state.challenge?.active === true) return false;

    const player = state.players.find((candidate) => candidate.id === event.playerId);
    if (!player || player.turnFlags[FLAG_UNLIMITED_DUEL] !== true) return false;

    const lastCard = event.cards[event.cards.length - 1];
    return event.asSlug === JUE_DOU_SLUG || lastCard?.slug === JUE_DOU_SLUG;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event as PlayCardEvent;
    if (event.type !== 'PLAY_CARD') return;

    // A resolved 决斗 leaves `forcedNextPlayerId` pointing at the victim's next
    // seat. 双雄 keeps the turn with 颜良文丑, so that stale marker must not
    // hijack the eventual PASS / normal turn end.
    state.turnState.forcedNextPlayerId = undefined;

    const player = helpers.getPlayer(event.playerId);
    const hasAnotherDuel = player.hand.some((card) => {
      const view = helpers.queryCardView(player.id, card);
      return view.slug === JUE_DOU_SLUG || view.asSlugs.includes(JUE_DOU_SLUG);
    });
    if (!hasAnotherDuel) return;

    state.turnState.extraPlaysAllowed = Math.max(state.turnState.extraPlaysAllowed, 1);
  },
};

const SHUANGXIONG_SKILL: SkillPlugin = (() => {
  const meta = GENERAL_MAP[YLW_SLUG]!.skills.find(
    (skill) => skill.id === SHUANGXIONG_SKILL_ID,
  );
  if (!meta) throw new Error('[yanliangwenchou] missing skill meta for "双雄"');
  return {
    id: SHUANGXIONG_SKILL_ID,
    generalSlug: YLW_SLUG,
    name: meta.name,
    type: meta.type,
    desc: meta.desc,
    activeSkill: {
      skillId: SHUANGXIONG_SKILL_ID,
      name: meta.name,
      desc: meta.desc,
      canActivate(state: EngineState, playerId: PlayerId, helpers: EngineHelpers): boolean {
        if (state.phase !== 'playing') return false;
        if (state.currentPlayerId !== playerId) return false;
        if (state.challenge?.active === true) return false;
        if (state.turnState.playedCardCount !== 0) return false;
        if (!helpers.hasActiveSkill(playerId, SHUANGXIONG_SKILL_ID)) return false;
        return helpers.getPlayer(playerId).turnFlags[FLAG_USED] !== true;
      },
      onActivate(state: EngineState, action, helpers: EngineHelpers): void {
        const playerId = action.playerId;
        const player = helpers.getPlayer(playerId);
        player.turnFlags[FLAG_USED] = true;
        helpers.pushEvent({
          type: 'REVEAL_TOP_DECK',
          playerId,
          count: 1,
          purpose: 'shuangxiong',
          keepInHand: false,
          sourceEffectId: SHUANGXIONG_SKILL_ID,
        });
      },
    },
    cardModifiers: [SHUANGXIONG_AS_CARD_MODIFIER],
    hooks: [SHUANGXIONG_REVEAL_HOOK, SHUANGXIONG_UNLIMITED_DUEL_HOOK, SHUANGXIONG_CONVERT_PLAY_HOOK],
  };
})();

export const YANLIANGWENCHOU_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP[YLW_SLUG]!,
  skills: [SHUANGXIONG_SKILL],
};
