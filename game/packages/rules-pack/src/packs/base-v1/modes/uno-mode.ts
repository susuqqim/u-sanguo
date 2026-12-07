import type {
  ChooseColorPrompt,
  GameLogEntry,
  MonoColor,
  PlayerId,
  RespondPreventWinPrompt,
} from '@u3k/protocol';
import type { GameEvent, PlayerState } from '@u3k/engine';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  ModePlugin,
  ResolutionFrame,
} from '../../../types.js';

const INITIAL_COLOR_HANDLER_KEY = 'mode:uno:initial_color';
const PREVENT_WIN_HANDLER_KEY = 'mode:uno:prevent_win';

const DEFAULT_STARTING_HAND = 7;
const YINGZI_STARTING_HAND = 6;
const COLOR_CHOICES: MonoColor[] = ['red', 'yellow', 'blue', 'green'];

/**
 * Limited skills that may jump the queue during the "seal the win" window
 * (rules §五2.6 ③: 刘备【仁德】/袁绍【乱击】/貂蝉【离间】).
 */
const INTERRUPT_SKILL_IDS = ['liubei.rende', 'yuanshao.luanji', 'diaochan.lijian'] as const;

type CheckWinEvent = Extract<GameEvent, { type: 'CHECK_WIN' }>;
type ColorPromptPayload = Omit<ChooseColorPrompt, 'id'>;
type PreventWinPromptPayload = Omit<RespondPreventWinPrompt, 'id'>;

function isUnoCheckWin(state: EngineState, frame: ResolutionFrame): boolean {
  return state.mode === 'uno' && frame.event.type === 'CHECK_WIN';
}

function findPlayer(state: EngineState, playerId: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId);
}

function log(helpers: EngineHelpers, entry: Omit<GameLogEntry, 'seq' | 'timestamp'>): void {
  helpers.addLog(entry);
}

/** 周瑜【英姿】 starts with 6 cards; everything else with 7. */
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

function hasYingzi(player: PlayerState): boolean {
  return (player.general?.skills ?? []).some(
    (skill) => skill.id === 'zhouyu.yingzi' || skill.id === 'yingzi' || skill.id.endsWith('.yingzi'),
  );
}

/**
 * Normal monochrome basics only (elemental 杀 / 酒 / 桃): no wilds, no 酒杀,
 * and no tricks — 决战 / 乐不思蜀 / 斗转星移 / 铁索连环 / 闪电 are all rejected.
 */
function isNormalOpeningCard(card: {
  baseColor: string;
  kind: string;
  slug: string;
  baseTags: string[];
}): boolean {
  if (card.baseColor === 'wild') return false;
  if (card.kind === 'trick') return false;
  if (card.slug === 'jiu_sha') return false;
  if (card.baseTags.includes('picks_color')) return false;
  if (card.baseTags.includes('starts_challenge')) return false;
  return true;
}

function baseColorOf(card: { baseColor: string }): MonoColor | null {
  return card.baseColor === 'wild' ? null : (card.baseColor as MonoColor);
}

function dealStartingHands(state: EngineState, helpers: EngineHelpers): void {
  if (state.turnState.custom.skipDeal === true) return;
  for (const player of state.players) {
    if (player.matchFlags.skipDeal === true) continue;
    const size = startingHandSize(helpers, player);
    const drawn = helpers.drawRawCards(size);
    player.hand.push(...drawn);
    log(helpers, {
      type: 'draw',
      actorId: player.id,
      text: `${player.name} 起手摸取 ${drawn.length} 张牌`,
    });
  }
}

function openWithNormalMono(state: EngineState, helpers: EngineHelpers): void {
  const deck = state.deck;
  if (deck.length === 0) return;

  const found = deck.findIndex(isNormalOpeningCard);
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
  for (const player of state.players) {
    player.identity = undefined;
    player.camp = undefined;
    player.identityRevealed = false;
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
    text: `UNO 个人自由战开始：${state.players.length} 名玩家，出尽手牌且无人能阻止者获胜`,
  });
}

function interruptSkillOf(
  helpers: EngineHelpers,
  player: PlayerState,
): { skillId: string; name: string; desc: string } | null {
  for (const skillId of INTERRUPT_SKILL_IDS) {
    if (!helpers.hasActiveSkill(player.id, skillId)) continue;
    if (player.usedLimitedSkills.includes(skillId)) continue;
    const meta = player.general?.skills.find(
      (skill) => skill.id === skillId || skillId.endsWith(`.${skill.id}`),
    );
    return { skillId, name: meta?.name ?? skillId, desc: meta?.desc ?? '' };
  }
  return null;
}

/** Turn-order walk starting after the winning candidate (direction aware). */
function playersAfter(state: EngineState, helpers: EngineHelpers, candidateId: PlayerId): PlayerState[] {
  const seen = new Set<PlayerId>([candidateId]);
  const ordered: PlayerState[] = [];
  let cursor = candidateId;
  for (let step = 0; step < state.players.length; step += 1) {
    cursor = helpers.getNextPlayerId(cursor);
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const player = findPlayer(state, cursor);
    if (!player || player.hasLeftGame) continue;
    ordered.push(player);
  }
  return ordered;
}

/**
 * Suspends a RESPOND_PREVENT_WIN for the next able interrupter after the
 * candidate. Returns true when a prompt was queued.
 */
function askNextPreventWin(
  state: EngineState,
  helpers: EngineHelpers,
  candidateId: PlayerId,
  askedPlayerIds: PlayerId[],
): boolean {
  const candidate = findPlayer(state, candidateId);
  if (!candidate) return false;

  for (const player of playersAfter(state, helpers, candidateId)) {
    if (askedPlayerIds.includes(player.id)) continue;
    const skill = interruptSkillOf(helpers, player);
    if (!skill) continue;

    const prompt: PreventWinPromptPayload = {
      kind: 'RESPOND_PREVENT_WIN',
      playerId: player.id,
      title: '阻止胜利？',
      description: `${candidate.name} 即将出尽手牌，你可以发动【${skill.name}】阻止其获胜。`,
      canPass: true,
      winningPlayerId: candidateId,
      activatableSkills: [skill],
      usableCardUids: player.hand.map((card) => card.uid),
    };
    helpers.suspendForPrompt(prompt, PREVENT_WIN_HANDLER_KEY, {
      candidateId,
      askingPlayerId: player.id,
      askedPlayerIds: [...askedPlayerIds, player.id],
    });
    return true;
  }
  return false;
}

function preventWin(frame: ResolutionFrame, event: CheckWinEvent): void {
  event.prevented = true;
  frame.canceled = true;
}

const beforeCheckWinHook: EventHook = {
  id: 'mode:uno:check-win:before',
  sourceId: 'mode:uno',
  phase: 'BEFORE',
  eventTypes: ['CHECK_WIN'],
  priority: 10,
  when: isUnoCheckWin,
  run(state, frame, helpers) {
    const event = frame.event;
    if (event.type !== 'CHECK_WIN') return;
    if (event.reason !== 'empty_hand') return;

    const candidate = findPlayer(state, event.candidatePlayerId);
    if (!candidate) return;

    if (candidate.hand.length > 0) {
      preventWin(frame, event);
      log(helpers, {
        type: 'win',
        actorId: candidate.id,
        text: `${candidate.name} 的手牌已不为空（连锁反摸/罚摸），出尽手牌胜利被打断。`,
      });
      return;
    }

    if (
      event.lastTrickCanceled === true &&
      state.policy.wuxieBouncesLastTrick === true &&
      event.lastPlayedCard
    ) {
      const card = event.lastPlayedCard;
      state.discardPile = state.discardPile.filter((entry) => entry.uid !== card.uid);
      candidate.hand.push(card);
      preventWin(frame, event);
      log(helpers, {
        type: 'win',
        actorId: candidate.id,
        text: '最后一张锦囊被无懈抵消并退回手牌，阻止胜利！',
      });
    }
  },
};

const responseCheckWinHook: EventHook = {
  id: 'mode:uno:check-win:response',
  sourceId: 'mode:uno',
  phase: 'RESPONSE',
  eventTypes: ['CHECK_WIN'],
  priority: 20,
  when: (state, frame) => {
    if (!isUnoCheckWin(state, frame)) return false;
    const event = frame.event;
    return event.type === 'CHECK_WIN' && !event.prevented && !frame.canceled;
  },
  run(state, frame, helpers) {
    const event = frame.event;
    if (event.type !== 'CHECK_WIN') return;
    if (event.prevented || frame.canceled) return;
    if (event.reason !== 'empty_hand') return;
    if (state.policy.unoPreventWinWindow !== 'allow_active_interrupt_skills') return;
    askNextPreventWin(state, helpers, event.candidatePlayerId, []);
  },
};

function declareWin(state: EngineState, helpers: EngineHelpers, event: CheckWinEvent): void {
  const candidate = findPlayer(state, event.candidatePlayerId);
  if (!candidate) return;

  const reason =
    event.reason === 'buqu'
      ? '周泰【不屈】达成特殊胜利'
      : event.reason === 'botu'
        ? '吕蒙【博图】达成特殊胜利'
        : '出尽全部手牌且无人能够阻止';
  state.winner = { mode: 'uno', winnerIds: [candidate.id], reason };
  state.phase = 'finished';
  log(helpers, { type: 'win', actorId: candidate.id, text: `${candidate.name} 获胜：${reason}` });
}

function runCheckWinApply(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers): void {
  const event = frame.event;
  if (event.type !== 'CHECK_WIN') return;
  if (event.prevented || frame.canceled || state.winner !== null) return;
  const candidate = findPlayer(state, event.candidatePlayerId);
  if (!candidate) return;

  const wins =
    (event.reason === 'empty_hand' && candidate.hand.length === 0) ||
    event.reason === 'buqu' ||
    event.reason === 'botu';
  if (wins) declareWin(state, helpers, event);
}

const applyCheckWinHook: EventHook = {
  id: 'mode:uno:check-win:apply',
  sourceId: 'mode:uno',
  phase: 'APPLY',
  eventTypes: ['CHECK_WIN'],
  priority: 90,
  when: (state, frame) =>
    isUnoCheckWin(state, frame) && state.winner === null && !frame.canceled,
  run: runCheckWinApply,
};

const afterCheckWinHook: EventHook = {
  id: 'mode:uno:check-win:after',
  sourceId: 'mode:uno',
  phase: 'AFTER',
  eventTypes: ['CHECK_WIN'],
  priority: 90,
  when: (state, frame) =>
    isUnoCheckWin(state, frame) && state.winner === null && !frame.canceled,
  run: runCheckWinApply,
};

export const UNO_MODE_PLUGIN: ModePlugin = {
  id: 'uno',
  nameCn: 'UNO 个人自由战',
  description: '无身份个人自由战：出尽全部手牌且没有其他角色能够阻止者获胜。',
  minPlayers: 2,
  maxPlayers: 8,
  setupMatch,
  hooks: [beforeCheckWinHook, responseCheckWinHook, applyCheckWinHook, afterCheckWinHook],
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
      key: PREVENT_WIN_HANDLER_KEY,
      handle(state, action, continuation, frame, helpers) {
        const meta = continuation.meta ?? {};
        const candidateId =
          typeof meta.candidateId === 'string' ? meta.candidateId : state.currentPlayerId;
        const askingPlayerId = typeof meta.askingPlayerId === 'string' ? meta.askingPlayerId : undefined;
        if (askingPlayerId && action.playerId !== askingPlayerId) return;
        const asked = Array.isArray(meta.askedPlayerIds)
          ? meta.askedPlayerIds.filter((id): id is PlayerId => typeof id === 'string')
          : [];

        if (action.type === 'ACTIVATE_SKILL') {
          const event = frame?.event;
          if (event && event.type === 'CHECK_WIN') {
            event.prevented = true;
            if (frame) frame.canceled = true;
          }
          log(helpers, {
            type: 'skill',
            actorId: action.playerId,
            text: `${action.playerId} 发动 ${action.skillId} 阻止胜利`,
          });
          return;
        }

        if (action.type === 'PASS') {
          askNextPreventWin(state, helpers, candidateId, asked);
        }
      },
    },
  ],
};
