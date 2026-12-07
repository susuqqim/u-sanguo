import type {
  ChooseColorPrompt,
  ChooseTargetPrompt,
  GameLogEntry,
  IdentityRole,
  MonoColor,
  PlayerId,
} from '@u3k/protocol';
import type { GameEvent, PlayerState } from '@u3k/engine';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  ModePlugin,
  ResolutionFrame,
} from '../../../types.js';

const LEAVE_COLOR_HANDLER_KEY = 'mode:identity_team:leave_color';
const LEAVE_NEXT_HANDLER_KEY = 'mode:identity_team:leave_next';
const INITIAL_COLOR_HANDLER_KEY = 'mode:identity_team:initial_color';

const DEFAULT_STARTING_HAND = 7;
const YINGZI_STARTING_HAND = 6;
const COLOR_CHOICES: MonoColor[] = ['red', 'yellow', 'blue', 'green'];

type CheckWinEvent = Extract<GameEvent, { type: 'CHECK_WIN' }>;
type ColorPromptPayload = Omit<ChooseColorPrompt, 'id'>;
type TargetPromptPayload = Omit<ChooseTargetPrompt, 'id'>;

function log(helpers: EngineHelpers, entry: Omit<GameLogEntry, 'seq' | 'timestamp'>): void {
  helpers.addLog(entry);
}

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

/**
 * Optional house-rule switches live in `policy.customFlags` until the policy
 * contract grows dedicated fields. `canFinishWithWildCard` defaults to true;
 * `canFinishWithCanceledTrick` defaults to the pack-wide `wuxieBouncesLastTrick`
 * switch: when it is on, a canceled last trick bounces back into hand and the
 * empty-hand leave is prevented (same semantics as `uno-mode`).
 */
function policyFlag(
  state: EngineState,
  key: 'canFinishWithWildCard' | 'canFinishWithCanceledTrick',
  fallback: boolean,
): boolean {
  const flags = state.policy.customFlags ?? {};
  const fromFlags = flags[key];
  if (typeof fromFlags === 'boolean') return fromFlags;
  const direct = (state.policy as unknown as Record<string, unknown>)[key];
  if (typeof direct === 'boolean') return direct;
  return fallback;
}

// ---------------------------------------------------------------------------
// Identity distribution
// ---------------------------------------------------------------------------

interface Distribution {
  lord: number;
  loyalist: number;
  rebel: number;
  spy: number;
}

/** Official seat-count table; 2-3 players degrade safely to a small roster. */
function distributionFor(playerCount: number): Distribution {
  switch (playerCount) {
    case 4:
      return { lord: 1, loyalist: 1, rebel: 1, spy: 1 };
    case 5:
      return { lord: 1, loyalist: 1, rebel: 2, spy: 1 };
    case 6:
      return { lord: 1, loyalist: 2, rebel: 2, spy: 1 };
    case 7:
      return { lord: 1, loyalist: 2, rebel: 3, spy: 1 };
    case 8:
      return { lord: 1, loyalist: 3, rebel: 3, spy: 1 };
    case 3:
      return { lord: 1, loyalist: 0, rebel: 1, spy: 1 };
    // 2-player identity always pairs 主公 (warm) with 内奸 (cold) per rulebook.
    case 2:
      return { lord: 1, loyalist: 0, rebel: 0, spy: 1 };
    default:
      return { lord: 1, loyalist: 0, rebel: 0, spy: 0 };
  }
}

function roleList(distribution: Distribution): IdentityRole[] {
  const roles: IdentityRole[] = ['zhugong'];
  for (let i = 0; i < distribution.loyalist; i += 1) roles.push('zhongchen');
  for (let i = 0; i < distribution.rebel; i += 1) roles.push('fanzei');
  for (let i = 0; i < distribution.spy; i += 1) roles.push('neijian');
  return roles.slice(0, distribution.lord + distribution.loyalist + distribution.rebel + distribution.spy);
}

function campOf(role: IdentityRole): 'warm' | 'cold' {
  return role === 'zhugong' || role === 'zhongchen' ? 'warm' : 'cold';
}

/** 主公 and 内奸 reveal at setup; 忠臣 / 反贼 stay hidden. */
function revealsAtSetup(role: IdentityRole): boolean {
  return role === 'zhugong' || role === 'neijian';
}

function assignIdentities(state: EngineState, helpers: EngineHelpers): PlayerState | undefined {
  const roles = roleList(distributionFor(state.players.length));
  const shuffledPlayers = helpers.shuffle(state.players);
  const shuffledRoles = helpers.shuffle(roles);

  for (const player of state.players) {
    player.identity = undefined;
    player.camp = undefined;
    player.identityRevealed = false;
  }

  let lord: PlayerState | undefined;
  shuffledPlayers.forEach((player, index) => {
    const role = shuffledRoles[index];
    if (!role) return;
    player.identity = role;
    player.camp = campOf(role);
    player.identityRevealed = revealsAtSetup(role);
    if (role === 'zhugong') lord = player;
  });
  return lord;
}

// ---------------------------------------------------------------------------
// Setup helpers
// ---------------------------------------------------------------------------

function hasYingzi(player: PlayerState): boolean {
  return (player.general?.skills ?? []).some(
    (skill) => skill.id === 'zhouyu.yingzi' || skill.id === 'yingzi' || skill.id.endsWith('.yingzi'),
  );
}

/**
 * `queryStartingHandSize` resolves L4 modifiers through the registry, which is
 * not reachable from `setupMatch(state, helpers)`. The helper extension keeps
 * the door open for engines that expose it; otherwise the only L4 starting-hand
 * modifier in base-v1 (周瑜【英姿】) is applied directly.
 */
function startingHandSize(helpers: EngineHelpers, player: PlayerState): number {
  const extended = helpers as EngineHelpers & {
    getStartingHandSize?: (playerId: PlayerId) => number | undefined;
  };
  if (typeof extended.getStartingHandSize === 'function') {
    const fromHelpers = extended.getStartingHandSize(player.id);
    if (typeof fromHelpers === 'number') return fromHelpers;
  }
  return hasYingzi(player) ? YINGZI_STARTING_HAND : DEFAULT_STARTING_HAND;
}

function dealStartingHands(state: EngineState, helpers: EngineHelpers): void {
  if (state.turnState.custom.skipDeal === true) return;
  for (const player of state.players) {
    if (player.matchFlags.skipDeal === true) continue;
    const drawn = helpers.drawRawCards(startingHandSize(helpers, player));
    player.hand.push(...drawn);
    log(helpers, { type: 'draw', actorId: player.id, text: `${player.name} 起手摸取 ${drawn.length} 张牌` });
  }
}

/**
 * Only normal mono basic faces are legal openings: elemental 杀 / 酒 / 桃.
 * Wilds, 决战/选色/闪电 tricks, 酒杀 and the disruptive mono tricks are rejected.
 */
const NON_OPENING_SLUGS: ReadonlySet<string> = new Set([
  'jiu_sha',
  'jue_dou',
  'le_bu_si_shu',
  'dou_zhuan_xing_yi',
  'tie_suo_lian_huan',
  'shandian',
]);

function isNormalMonoBasicCard(card: {
  baseColor: string;
  kind: string;
  slug: string;
  baseTags: string[];
}): boolean {
  if (card.baseColor === 'wild') return false;
  if (card.kind === 'trick') return false;
  if (NON_OPENING_SLUGS.has(card.slug)) return false;
  if (card.baseTags.includes('picks_color')) return false;
  if (card.baseTags.includes('starts_challenge')) return false;
  return true;
}

function baseColorOf(card: { baseColor: string }): MonoColor | null {
  return card.baseColor === 'wild' ? null : (card.baseColor as MonoColor);
}

/** Redraws until the opening card is a normal mono basic; skipped cards are shuffled back. */
function openWithNormalMono(state: EngineState, helpers: EngineHelpers): void {
  const deck = state.deck;
  if (deck.length === 0) return;

  const found = deck.findIndex(isNormalMonoBasicCard);
  const index = found < 0 ? 0 : found;
  const skipped = deck.splice(0, index);
  const [base] = deck.splice(0, 1);
  if (!base) return;

  if (skipped.length > 0) {
    deck.push(...skipped);
    state.deck = helpers.shuffle(deck);
  }

  helpers.setBaseCard(base, baseColorOf(base), true);
  log(helpers, { type: 'system', text: `开局基准牌：${base.nameCn}（重翻至普通单色牌）` });
}

/** Opens on any card; a wild opening hands colour choice to the starting player. */
function openWithAnyCard(state: EngineState, helpers: EngineHelpers): void {
  const [base] = state.deck.splice(0, 1);
  if (!base) return;

  const color = baseColorOf(base);
  helpers.setBaseCard(base, color, true);
  log(helpers, { type: 'system', text: `开局基准牌：${base.nameCn}` });

  if (color !== null) return;

  const prompt: ColorPromptPayload = {
    kind: 'CHOOSE_COLOR',
    playerId: state.currentPlayerId,
    title: '选择开局基准色',
    description: '开局翻出多色牌，请为它指定基准色。',
    canPass: false,
    allowedColors: [...COLOR_CHOICES],
  };
  helpers.suspendForPrompt(prompt, INITIAL_COLOR_HANDLER_KEY, { baseCardUid: base.uid });
}

function setupMatch(state: EngineState, helpers: EngineHelpers): void {
  const lord = assignIdentities(state, helpers);
  if (lord) {
    state.currentPlayerId = lord.id;
    log(helpers, { type: 'system', text: `身份组队模式开始：主公为 ${lord.name}，由其先手` });
  }

  dealStartingHands(state, helpers);

  if (state.policy.initialBaseCardPolicy === 'allow_any_start_player_picks_color') {
    openWithAnyCard(state, helpers);
  } else {
    openWithNormalMono(state, helpers);
  }

  state.phase = 'playing';
  log(helpers, {
    type: 'system',
    text: `身份组队模式：${state.players.length} 名玩家，一方全员离场即获胜`,
  });
}

// ---------------------------------------------------------------------------
// CHECK_WIN: leave the match, then camp elimination
// ---------------------------------------------------------------------------

function isIdentityCheckWin(state: EngineState, frame: ResolutionFrame): boolean {
  return state.mode === 'identity_team' && frame.event.type === 'CHECK_WIN';
}

/** 主公 must take the very first turn even if the caller armed another starter. */
const lordFirstHook: EventHook = {
  id: 'mode:identity_team:lord_first',
  sourceId: 'mode:identity_team',
  phase: 'BEFORE',
  eventTypes: ['TURN_START'],
  priority: -100,
  when(state, frame) {
    if (state.mode !== 'identity_team' || state.turnNumber !== 0) return false;
    if (frame.event.type !== 'TURN_START') return false;
    const lord = state.players.find((player) => player.identity === 'zhugong');
    return lord !== undefined && frame.event.playerId !== lord.id;
  },
  run(state, frame) {
    const lord = state.players.find((player) => player.identity === 'zhugong');
    if (lord && frame.event.type === 'TURN_START') frame.event.playerId = lord.id;
  },
};

const beforeCheckWinHook: EventHook = {
  id: 'mode:identity_team:check-win:before',
  sourceId: 'mode:identity_team',
  phase: 'BEFORE',
  eventTypes: ['CHECK_WIN'],
  priority: 10,
  when: isIdentityCheckWin,
  run(state, frame, helpers) {
    const event = frame.event;
    if (event.type !== 'CHECK_WIN') return;
    if (event.reason !== 'empty_hand') return;

    const candidate = findPlayer(state, event.candidatePlayerId);
    if (!candidate || candidate.hasLeftGame) return;

    if (candidate.hand.length > 0) {
      event.prevented = true;
      frame.canceled = true;
      log(helpers, {
        type: 'win',
        actorId: candidate.id,
        text: `${candidate.name} 的手牌已不为空（连锁反摸/罚摸），离场被阻止。`,
      });
      return;
    }

    const bouncesCanceledTrick = policyFlag(
      state,
      'canFinishWithCanceledTrick',
      state.policy.wuxieBouncesLastTrick,
    );
    if (event.lastTrickCanceled === true && bouncesCanceledTrick && event.lastPlayedCard) {
      const card = event.lastPlayedCard;
      state.discardPile = state.discardPile.filter((entry) => entry.uid !== card.uid);
      candidate.hand.push(card);
      event.prevented = true;
      frame.canceled = true;
      log(helpers, {
        type: 'win',
        actorId: candidate.id,
        text: '最后一张锦囊被无懈抵消并退回手牌，阻止离场！',
      });
      return;
    }

    const canFinishWithWildCard = policyFlag(state, 'canFinishWithWildCard', true);
    if (!canFinishWithWildCard && event.lastPlayedCard?.baseColor === 'wild') {
      event.prevented = true;
      frame.canceled = true;
      helpers.pushEvent({
        type: 'DRAW_CARDS',
        playerId: candidate.id,
        count: 2,
        cause: 'wushuang_penalty',
      });
      log(helpers, {
        type: 'win',
        actorId: candidate.id,
        text: `${candidate.name} 以多色牌收尾，按规则不得离场，罚摸 2 张。`,
      });
    }
  },
};

interface LeavePromptMeta {
  leavingPlayerId: PlayerId;
  chosenColor?: MonoColor;
  aliveIds?: PlayerId[];
}

/**
 * 闪电 attached to a leaving player must not vanish: hand them to the next
 * active player, or discard them when nobody is left to judge.
 */
function handOffLightning(state: EngineState, helpers: EngineHelpers, player: PlayerState): void {
  const attached = player.lightningCards ?? [];
  player.lightningCards = [];
  player.hasLightning = false;
  if (attached.length === 0) return;

  let cursor = player.id;
  for (let step = 0; step < state.players.length; step += 1) {
    cursor = helpers.getNextPlayerId(cursor);
    if (cursor === player.id) break;
    const next = findPlayer(state, cursor);
    if (!next || next.hasLeftGame) continue;
    next.lightningCards = [...(next.lightningCards ?? []), ...attached];
    next.hasLightning = true;
    log(helpers, {
      type: 'system',
      actorId: player.id,
      targetIds: [next.id],
      text: `${player.name} 离场，${attached.length} 张【闪电】转交给 ${next.name}。`,
    });
    return;
  }

  for (const card of attached) state.discardPile.push(card);
  log(helpers, {
    type: 'system',
    actorId: player.id,
    text: `${player.name} 离场且无其他在场角色，${attached.length} 张【闪电】弃置。`,
  });
}

function markLeft(state: EngineState, helpers: EngineHelpers, player: PlayerState): void {
  player.hasLeftGame = true;
  player.identityRevealed = true;
  handOffLightning(state, helpers, player);
  for (const card of player.hand) state.discardPile.push(card);
  player.hand = [];

  const challenge = state.challenge;
  if (
    challenge &&
    (challenge.duelParticipants?.includes(player.id) || challenge.duelResponderId === player.id)
  ) {
    state.challenge = null;
  } else if (challenge?.active && challenge.kind === 'jiusha_chain') {
    // A 决战/挑战 chain must never stall after a leave: drop it when the chain has
    // no second participant left, or when the leaving player is the active
    // responder (nobody would answer the pending 杀 then).
    const activeCount = state.players.filter((entry) => !entry.hasLeftGame).length;
    if (activeCount < 2 || state.currentPlayerId === player.id) {
      state.challenge = null;
    }
  }

  log(helpers, {
    type: 'win',
    actorId: player.id,
    text: `${player.name} 出尽手牌，亮明身份（${identityNameCn(player.identity)}）并离场。`,
  });
}

function identityNameCn(identity: IdentityRole | undefined): string {
  switch (identity) {
    case 'zhugong':
      return '主公';
    case 'zhongchen':
      return '忠臣';
    case 'neijian':
      return '内奸';
    case 'fanzei':
      return '反贼';
    default:
      return '未知身份';
  }
}

function declareCampWin(
  state: EngineState,
  helpers: EngineHelpers,
  camp: 'warm' | 'cold',
  members: PlayerState[],
): void {
  state.winner = {
    mode: 'identity_team',
    winnerIds: members.map((player) => player.id),
    winningCamp: camp,
    reason: 'identity_camp',
  };
  state.phase = 'finished';
  log(helpers, {
    type: 'win',
    text: `${camp === 'warm' ? '暖色方' : '冷色方'}全员离场，${camp === 'warm' ? '暖色方' : '冷色方'}获胜！`,
  });
}

function askLeaveColor(state: EngineState, helpers: EngineHelpers, leaving: PlayerState): void {
  const prompt: ColorPromptPayload = {
    kind: 'CHOOSE_COLOR',
    playerId: leaving.id,
    title: '离场：指定基准色',
    description: '你已出尽手牌，请为基准牌指定新的颜色。',
    canPass: false,
    allowedColors: [...COLOR_CHOICES],
  };
  helpers.suspendForPrompt(prompt, LEAVE_COLOR_HANDLER_KEY, { leavingPlayerId: leaving.id });
}

function runCheckWin(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
  const event = frame.event;
  if (event.type !== 'CHECK_WIN') return;
  if (event.prevented || frame.canceled || state.winner !== null) return;

  const candidate = findPlayer(state, event.candidatePlayerId);
  if (!candidate || candidate.hasLeftGame) return;

  const canLeave =
    (event.reason === 'empty_hand' && candidate.hand.length === 0) ||
    event.reason === 'buqu' ||
    event.reason === 'botu';
  if (!canLeave) return;

  markLeft(state, helpers, candidate);

  const warmMembers = state.players.filter((player) => player.camp === 'warm');
  const coldMembers = state.players.filter((player) => player.camp === 'cold');
  const warmAllLeft = warmMembers.length > 0 && warmMembers.every((player) => player.hasLeftGame);
  const coldAllLeft = coldMembers.length > 0 && coldMembers.every((player) => player.hasLeftGame);

  if (warmAllLeft) {
    declareCampWin(state, helpers, 'warm', warmMembers);
    return;
  }
  if (coldAllLeft) {
    declareCampWin(state, helpers, 'cold', coldMembers);
    return;
  }

  const alive = state.players.filter((player) => !player.hasLeftGame);
  if (alive.length === 0) return;
  askLeaveColor(state, helpers, candidate);
}

const applyCheckWinHook: EventHook = {
  id: 'mode:identity_team:check-win:apply',
  sourceId: 'mode:identity_team',
  phase: 'APPLY',
  eventTypes: ['CHECK_WIN'],
  priority: 90,
  when: (state, frame) => isIdentityCheckWin(state, frame) && state.winner === null && !frame.canceled,
  run: runCheckWin,
};

const afterCheckWinHook: EventHook = {
  id: 'mode:identity_team:check-win:after',
  sourceId: 'mode:identity_team',
  phase: 'AFTER',
  eventTypes: ['CHECK_WIN'],
  priority: 90,
  when: (state, frame) => isIdentityCheckWin(state, frame) && state.winner === null && !frame.canceled,
  run: runCheckWin,
};

// ---------------------------------------------------------------------------
// Leaving player continues: colour then next player
// ---------------------------------------------------------------------------

function readLeaveMeta(meta: Record<string, unknown> | undefined): LeavePromptMeta | null {
  if (!meta || typeof meta.leavingPlayerId !== 'string') return null;
  const result: LeavePromptMeta = { leavingPlayerId: meta.leavingPlayerId };
  if (typeof meta.chosenColor === 'string') result.chosenColor = meta.chosenColor as MonoColor;
  if (Array.isArray(meta.aliveIds)) {
    result.aliveIds = meta.aliveIds.filter((id): id is PlayerId => typeof id === 'string');
  }
  return result;
}

export const IDENTITY_TEAM_MODE_PLUGIN: ModePlugin = {
  id: 'identity_team',
  nameCn: '身份组队模式',
  description: '主公/忠臣（暖色）对阵反贼/内奸（冷色）：一方全员出尽手牌离场即获胜。',
  minPlayers: 2,
  maxPlayers: 8,
  setupMatch,
  hooks: [lordFirstHook, beforeCheckWinHook, applyCheckWinHook, afterCheckWinHook],
  continuations: [
    {
      key: INITIAL_COLOR_HANDLER_KEY,
      handle(state, action, continuation, _frame, helpers) {
        if (action.type !== 'RESPOND_COLOR') return;
        const base = state.baseCard.card;
        if (!base) return;
        const expectedUid = continuation.meta?.baseCardUid;
        if (typeof expectedUid === 'string' && expectedUid !== base.uid) return;
        helpers.setBaseCard(base, action.color, true);
        log(helpers, {
          type: 'system',
          actorId: action.playerId,
          text: `开局基准色选定：${action.color}`,
        });
      },
    },
    {
      key: LEAVE_COLOR_HANDLER_KEY,
      handle(state, action, continuation, _frame, helpers) {
        if (action.type !== 'RESPOND_COLOR') return;
        const meta = readLeaveMeta(continuation.meta);
        if (!meta) return;
        if (action.playerId !== meta.leavingPlayerId) return;

        if (state.baseCard.card) {
          state.baseCard.effectiveColor = action.color;
        } else {
          state.baseCard = { card: null, effectiveColor: action.color, matchContent: true };
        }

        const aliveIds = state.players
          .filter((player) => !player.hasLeftGame)
          .map((player) => player.id);
        if (aliveIds.length === 0) return;

        const prompt: TargetPromptPayload = {
          kind: 'CHOOSE_TARGET',
          playerId: meta.leavingPlayerId,
          title: '离场：指定下位出牌者',
          description: '请指定一名仍在场的玩家开始下一个回合。',
          canPass: false,
          eligiblePlayerIds: aliveIds,
          minCount: 1,
          maxCount: 1,
        };
        helpers.suspendForPrompt(prompt, LEAVE_NEXT_HANDLER_KEY, {
          leavingPlayerId: meta.leavingPlayerId,
          chosenColor: action.color,
          aliveIds,
        });

        log(helpers, {
          type: 'system',
          actorId: action.playerId,
          text: `离场基准色选定：${action.color}`,
        });
      },
    },
    {
      key: LEAVE_NEXT_HANDLER_KEY,
      handle(state, action, continuation, _frame, helpers) {
        if (action.type !== 'RESPOND_TARGETS') return;
        const meta = readLeaveMeta(continuation.meta);
        if (!meta) return;
        if (action.playerId !== meta.leavingPlayerId) return;

        const targetId = action.targetIds[0];
        if (!targetId) return;
        const target = findPlayer(state, targetId);
        if (!target || target.hasLeftGame) return;
        if (meta.aliveIds && !meta.aliveIds.includes(targetId)) return;

        if (meta.chosenColor && state.baseCard.card) {
          state.baseCard.effectiveColor = meta.chosenColor;
        }
        state.turnState.forcedNextPlayerId = targetId;

        const current = findPlayer(state, state.currentPlayerId);
        if (!current || current.hasLeftGame || state.currentPlayerId === meta.leavingPlayerId) {
          helpers.pushEvent({ type: 'TURN_END', playerId: meta.leavingPlayerId });
        }

        log(helpers, {
          type: 'system',
          actorId: meta.leavingPlayerId,
          targetIds: [targetId],
          text: `指定 ${target.name} 进行下一个回合`,
        });
      },
    },
  ],
};
