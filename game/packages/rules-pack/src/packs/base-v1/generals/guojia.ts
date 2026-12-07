import type { CardInstance, CardUid, ChooseCardsPrompt, ChooseTargetPrompt, PlayerId, RespondYesNoPrompt } from '@u3k/protocol';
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

const TIANDU_SKILL_ID = 'guojia.tiandu';
const YIJI_SKILL_ID = 'guojia.yiji';

/** Interaction ids authored in `interactions.ts`; sandbox toggles flip these. */
const YIJI_RULE_ID = 'interact:guojia.yiji:replace_draw_distribute';

const TIANDU_DISCARD_HANDLER_KEY = 'skill:guojia.tiandu:discard';
const YIJI_CONFIRM_HANDLER_KEY = 'skill:guojia.yiji:confirm';
const YIJI_KEEP_HANDLER_KEY = 'skill:guojia.yiji:keep';
const YIJI_TARGETS_HANDLER_KEY = 'skill:guojia.yiji:targets';

const YIJI_KEEP_MIN = 2;
const YIJI_TARGET_COUNT = 2;
/** 2 kept + at least 1 card for each of the 2 targets. */
const YIJI_MIN_DRAW = YIJI_KEEP_MIN + YIJI_TARGET_COUNT;

type RevealTopDeckEvent = Extract<ResolutionFrame['event'], { type: 'REVEAL_TOP_DECK' }>;
type DrawCardsEvent = Extract<ResolutionFrame['event'], { type: 'DRAW_CARDS' }>;

type ChooseCardsPayload = Omit<ChooseCardsPrompt, 'id'>;
type ChooseTargetPayload = Omit<ChooseTargetPrompt, 'id'>;
type RespondYesNoPayload = Omit<RespondYesNoPrompt, 'id'>;
type DiscardCardsPayload = Omit<Extract<ResolutionFrame['event'], { type: 'DISCARD_CARDS' }>, 'id'>;
type TransferCardsPayload = Omit<Extract<ResolutionFrame['event'], { type: 'TRANSFER_CARDS' }>, 'id'>;

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function findPlayer(state: EngineState, playerId: PlayerId) {
  return state.players.find((player) => player.id === playerId);
}

/** Strings or string arrays may come back out of continuation `meta`. */
function readUidList(value: unknown): CardUid[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function isWildColor(color: string): boolean {
  return color === 'wild';
}

// ---------------------------------------------------------------------------
// 天妒：当你展示牌堆顶时，可以弃置一张同色牌
// ---------------------------------------------------------------------------

interface TianduApplyMeta {
  playerId: PlayerId;
  eligibleCardUids: CardUid[];
}

/**
 * AFTER hook on REVEAL_TOP_DECK: collect Guojia's hand cards whose effective
 * colour matches the revealed card(s). A wild reveal matches any hand card.
 */
function revealedCardsForTiandu(frame: ResolutionFrame): CardInstance[] {
  if (frame.event.type === 'REVEAL_TOP_DECK') {
    return frame.event.revealedCards ?? [];
  }
  if (frame.event.type === 'LIGHTNING_JUDGE') {
    const card = frame.locals.revealedCard as CardInstance | undefined;
    return card ? [card] : [];
  }
  return [];
}

const TIANDU_REVEAL_HOOK: EventHook = {
  id: 'skill:guojia.tiandu:after-reveal',
  sourceId: TIANDU_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['REVEAL_TOP_DECK', 'LIGHTNING_JUDGE'],
  priority: 25,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'REVEAL_TOP_DECK' && event.type !== 'LIGHTNING_JUDGE') return false;
    if (frame.canceled) return false;
    const revealed = revealedCardsForTiandu(frame);
    if (revealed.length === 0) return false;
    if (!helpers.hasActiveSkill(event.playerId, TIANDU_SKILL_ID)) return false;
    return tianduEligibleCardUids(state, event.playerId, revealed, helpers).length > 0;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'REVEAL_TOP_DECK' && event.type !== 'LIGHTNING_JUDGE') return;

    const revealed = revealedCardsForTiandu(frame);
    const eligibleCardUids = tianduEligibleCardUids(state, event.playerId, revealed, helpers);
    if (eligibleCardUids.length === 0) return;

    const player = findPlayer(state, event.playerId);
    helpers.addLog({
      type: 'skill',
      actorId: event.playerId,
      text: `${player?.name ?? event.playerId}【天妒】可弃置一张同色牌`,
      effectSource: TIANDU_SKILL_ID,
    });

    const prompt: ChooseCardsPayload = {
      kind: 'CHOOSE_CARDS',
      playerId: event.playerId,
      title: '天妒：弃置一张同色牌',
      description: '你可以弃置一张与展示牌同色的手牌，或不弃置。',
      canPass: true,
      sourceEventId: event.id,
      sourceEffectId: TIANDU_SKILL_ID,
      eligibleCardUids,
      minCount: 0,
      maxCount: 1,
      purpose: 'tiandu_discard',
    };
    const meta: TianduApplyMeta = { playerId: event.playerId, eligibleCardUids };
    helpers.suspendForPrompt(prompt, TIANDU_DISCARD_HANDLER_KEY, { ...meta });
  },
};

function tianduEligibleCardUids(
  state: EngineState,
  playerId: PlayerId,
  revealed: CardInstance[],
  helpers: EngineHelpers,
): CardUid[] {
  const player = findPlayer(state, playerId);
  if (!player) return [];

  const hasWildReveal = revealed.some((card) => isWildColor(card.baseColor));

  if (hasWildReveal) return player.hand.map((card) => card.uid);

  const colors = new Set(
    revealed.map((card) => card.baseColor).filter((color): color is Exclude<typeof color, 'wild'> => !isWildColor(color)),
  );
  if (colors.size === 0) return [];

  return player.hand
    .filter((card) => {
      const view = helpers.queryCardView(player.id, card);
      return view.color !== 'wild' && colors.has(view.color);
    })
    .map((card) => card.uid);
}

const TIANDU_CONTINUATION: ContinuationHandler = {
  key: TIANDU_DISCARD_HANDLER_KEY,
  handle(state: EngineState, action, continuation, _frame, helpers: EngineHelpers): void {
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const playerId = isString(meta.playerId) ? meta.playerId : action.playerId;
    const eligible = readUidList(meta.eligibleCardUids);
    const player = findPlayer(state, playerId);
    if (!player) return;

    const uid = action.cardUids.find(
      (candidate) => eligible.includes(candidate) && player.hand.some((card) => card.uid === candidate),
    );
    if (!uid) return;

    const payload: DiscardCardsPayload = {
      type: 'DISCARD_CARDS',
      playerId,
      cardUids: [uid],
      cause: 'skill',
      sourcePlayerId: playerId,
      sourceEffectId: TIANDU_SKILL_ID,
    };
    helpers.pushEvent(payload);
  },
};

const TIANDU_SKILL: SkillPlugin = {
  id: TIANDU_SKILL_ID,
  generalSlug: 'guojia',
  name: '天妒',
  type: 'normal',
  desc: '当你展示牌堆顶时，可以弃置一张同色牌。',
  hooks: [TIANDU_REVEAL_HOOK],
  continuations: [TIANDU_CONTINUATION],
};

// ---------------------------------------------------------------------------
// 遗计：限定技，摸牌后保留至少两张，余牌均分给两名玩家
// ---------------------------------------------------------------------------

/**
 * The protocol names the two presets `balanced_diff_at_most_1` / `floor_remainder_kept`.
 * They encode, respectively, "odd remainder goes to the first target" and "odd
 * remainder is kept by Guojia" — the task's `allow_extra_to_first` / `keep_odd`.
 */
type YijiSplitMode = 'allow_extra_to_first' | 'keep_odd';

function yijiSplitMode(state: EngineState): YijiSplitMode {
  return state.policy.yijiOddSplitPolicy === 'balanced_diff_at_most_1'
    ? 'allow_extra_to_first'
    : 'keep_odd';
}

interface YijiMetaBase {
  playerId: PlayerId;
  drawnUids: CardUid[];
  otherPlayerIds: PlayerId[];
}

function otherAlivePlayerIds(state: EngineState, playerId: PlayerId): PlayerId[] {
  return state.players
    .filter((player) => !player.hasLeftGame && player.id !== playerId)
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((player) => player.id);
}

/** Cards actually drawn by this event that are still in the player's hand. */
function drawnUidsOf(state: EngineState, event: DrawCardsEvent): CardUid[] {
  const player = findPlayer(state, event.playerId);
  if (!player) return [];
  const held = new Set(player.hand.map((card) => card.uid));
  return (event.drawnCards ?? []).map((card) => card.uid).filter((uid) => held.has(uid));
}

function yijiTrigger(state: EngineState, event: DrawCardsEvent, helpers: EngineHelpers): YijiMetaBase | null {
  if (!helpers.isRuleEnabled(YIJI_RULE_ID)) return null;
  const playerId = event.playerId;
  if (!helpers.hasActiveSkill(playerId, YIJI_SKILL_ID)) return null;
  const player = findPlayer(state, playerId);
  if (!player || player.usedLimitedSkills.includes(YIJI_SKILL_ID)) return null;

  const drawnUids = drawnUidsOf(state, event);
  // 至少 4 张：保留 2 张后仍能保证两名玩家各得 1 张。
  if (drawnUids.length < YIJI_MIN_DRAW) return null;

  const otherPlayerIds = otherAlivePlayerIds(state, playerId);
  if (otherPlayerIds.length < YIJI_TARGET_COUNT) return null;

  return { playerId, drawnUids, otherPlayerIds };
}

const YIJI_DRAW_HOOK: EventHook = {
  id: 'skill:guojia.yiji:after-draw',
  sourceId: YIJI_SKILL_ID,
  phase: 'AFTER',
  eventTypes: ['DRAW_CARDS'],
  priority: 10,
  when(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): boolean {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return false;
    if (frame.canceled) return false;
    return yijiTrigger(state, event, helpers) !== null;
  },
  run(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
    const event = frame.event;
    if (event.type !== 'DRAW_CARDS') return;

    const trigger = yijiTrigger(state, event, helpers);
    if (!trigger) return;

    const { playerId, drawnUids, otherPlayerIds } = trigger;
    const player = findPlayer(state, playerId);
    helpers.addLog({
      type: 'skill',
      actorId: playerId,
      text: `${player?.name ?? playerId} 摸牌后可发动限定技【遗计】`,
      effectSource: YIJI_SKILL_ID,
    });

    const prompt: RespondYesNoPayload = {
      kind: 'RESPOND_YES_NO',
      playerId,
      title: '遗计',
      description: '是否发动限定技【遗计】？保留至少两张摸到的牌，其余均分给两名玩家。',
      canPass: true,
      sourceEventId: event.id,
      sourceEffectId: YIJI_SKILL_ID,
      yesLabel: '发动',
      noLabel: '跳过',
      contextData: { drawnUids: [...drawnUids] },
    };
    helpers.suspendForPrompt(prompt, YIJI_CONFIRM_HANDLER_KEY, {
      ...trigger,
    } satisfies YijiMetaBase & Record<string, unknown>);
  },
};

const YIJI_CONFIRM_CONTINUATION: ContinuationHandler = {
  key: YIJI_CONFIRM_HANDLER_KEY,
  handle(state: EngineState, action, continuation, _frame, helpers: EngineHelpers): void {
    if (action.type !== 'RESPOND_YES_NO' || action.choice !== true) return;

    const meta = continuation.meta ?? {};
    const playerId = isString(meta.playerId) ? meta.playerId : action.playerId;
    const drawnUids = readUidList(meta.drawnUids);
    const otherPlayerIds = readUidList(meta.otherPlayerIds) as PlayerId[];
    if (drawnUids.length === 0 || otherPlayerIds.length < YIJI_TARGET_COUNT) return;

    helpers.markLimitedSkillUsed(playerId, YIJI_SKILL_ID);

    const player = findPlayer(state, playerId);
    helpers.addLog({
      type: 'skill',
      actorId: playerId,
      text: `${player?.name ?? playerId} 发动【遗计】`,
      effectSource: YIJI_SKILL_ID,
    });

    const mode = yijiSplitMode(state);
    // Always leave at least one card per target, so maxKeep can never exceed n-2.
    const maxKeep = drawnUids.length - YIJI_TARGET_COUNT;
    if (maxKeep < YIJI_KEEP_MIN) return;

    const prompt: ChooseCardsPayload = {
      kind: 'CHOOSE_CARDS',
      playerId,
      title: '遗计：选择保留的牌',
      description: `至少保留 ${YIJI_KEEP_MIN} 张，其余牌将平均分配给两名玩家。`,
      canPass: false,
      sourceEffectId: YIJI_SKILL_ID,
      eligibleCardUids: [...drawnUids],
      minCount: YIJI_KEEP_MIN,
      maxCount: maxKeep,
      purpose: 'yiji_keep',
    };
    const metaNext: YijiMetaBase & { mode: YijiSplitMode } = {
      playerId,
      drawnUids,
      otherPlayerIds,
      mode,
    };
    helpers.suspendForPrompt(prompt, YIJI_KEEP_HANDLER_KEY, { ...metaNext });
  },
};

const YIJI_KEEP_CONTINUATION: ContinuationHandler = {
  key: YIJI_KEEP_HANDLER_KEY,
  handle(state: EngineState, action, continuation, _frame, helpers: EngineHelpers): void {
    if (action.type !== 'RESPOND_CARDS') return;

    const meta = continuation.meta ?? {};
    const playerId = isString(meta.playerId) ? meta.playerId : action.playerId;
    const drawnUids = readUidList(meta.drawnUids);
    const otherPlayerIds = readUidList(meta.otherPlayerIds) as PlayerId[];
    const mode: YijiSplitMode = meta.mode === 'keep_odd' ? 'keep_odd' : 'allow_extra_to_first';
    const player = findPlayer(state, playerId);
    if (!player) return;

    const kept = action.cardUids.filter(
      (uid, index, list) =>
        drawnUids.includes(uid) &&
        list.indexOf(uid) === index &&
        player.hand.some((card) => card.uid === uid),
    );
    const maxKeep = drawnUids.length - YIJI_TARGET_COUNT;
    if (kept.length < YIJI_KEEP_MIN) return;
    // Defensive clamp: never keep so many that a target would receive nothing.
    if (kept.length > maxKeep) kept.length = maxKeep;

    const remaining = drawnUids.filter((uid) => !kept.includes(uid));

    // keep_odd (floor_remainder_kept): an odd remainder cannot be split evenly,
    // so Guojia keeps one more until the remainder is even (and >= 2).
    if (mode === 'keep_odd' && remaining.length % 2 === 1) {
      const extra = remaining.shift();
      if (extra) kept.push(extra);
    }

    const giveUids = remaining.filter((uid) => player.hand.some((card) => card.uid === uid));
    // Both targets must always receive at least one card.
    if (giveUids.length < YIJI_TARGET_COUNT) return;

    const prompt: ChooseTargetPayload = {
      kind: 'CHOOSE_TARGET',
      playerId,
      title: '遗计：选择获得余牌的两名玩家',
      description: '余下的牌将平均分配给选中的两名其他角色。',
      canPass: false,
      sourceEffectId: YIJI_SKILL_ID,
      eligiblePlayerIds: [...otherPlayerIds],
      minCount: YIJI_TARGET_COUNT,
      maxCount: YIJI_TARGET_COUNT,
    };
    helpers.suspendForPrompt(prompt, YIJI_TARGETS_HANDLER_KEY, {
      playerId,
      giveUids,
      otherPlayerIds,
    });
  },
};

const YIJI_TARGETS_CONTINUATION: ContinuationHandler = {
  key: YIJI_TARGETS_HANDLER_KEY,
  handle(state: EngineState, action, continuation, _frame, helpers: EngineHelpers): void {
    if (action.type !== 'RESPOND_TARGETS') return;

    const meta = continuation.meta ?? {};
    const playerId = isString(meta.playerId) ? meta.playerId : action.playerId;
    const giveUids = readUidList(meta.giveUids);
    const candidates = readUidList(meta.otherPlayerIds) as PlayerId[];

    const targets: PlayerId[] = [];
    for (const targetId of action.targetIds) {
      if (targets.length >= YIJI_TARGET_COUNT) break;
      if (targetId === playerId) continue;
      if (!candidates.includes(targetId)) continue;
      if (targets.includes(targetId)) continue;
      targets.push(targetId);
    }
    if (targets.length < YIJI_TARGET_COUNT) return;
    if (giveUids.length < YIJI_TARGET_COUNT) return;

    const firstCount = Math.ceil(giveUids.length / 2);
    const splits: Array<{ targetId: PlayerId; cardUids: CardUid[] }> = [
      { targetId: targets[0]!, cardUids: giveUids.slice(0, firstCount) },
      { targetId: targets[1]!, cardUids: giveUids.slice(firstCount) },
    ];

    for (const split of splits) {
      if (split.cardUids.length === 0) return;
      const payload: TransferCardsPayload = {
        type: 'TRANSFER_CARDS',
        fromPlayerId: playerId,
        toPlayerId: split.targetId,
        cardUids: [...split.cardUids],
        cause: 'skill',
        sourcePlayerId: playerId,
        sourceEffectId: YIJI_SKILL_ID,
      };
      helpers.pushEvent(payload);
    }

    helpers.addLog({
      type: 'skill',
      actorId: playerId,
      text: `【遗计】将 ${giveUids.length} 张余牌分给 ${targets.join('、')}`,
      effectSource: YIJI_SKILL_ID,
    });
  },
};

const YIJI_SKILL: SkillPlugin = {
  id: YIJI_SKILL_ID,
  generalSlug: 'guojia',
  name: '遗计',
  type: 'limited',
  desc: '限定技，当你需要摸牌后，你可以至少保留其中的两张牌，然后将其余的牌平均分配给两名玩家。',
  hooks: [YIJI_DRAW_HOOK],
  continuations: [YIJI_CONFIRM_CONTINUATION, YIJI_KEEP_CONTINUATION, YIJI_TARGETS_CONTINUATION],
};

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const GUOJIA_GENERAL: GeneralPlugin = {
  info: GENERAL_MAP['guojia']!,
  skills: [TIANDU_SKILL, YIJI_SKILL],
};
