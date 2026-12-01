import { describe, expect, it } from 'vitest';

import type {
  CardInstance,
  ChooseColorPrompt,
  ClientAction,
  GameLogEntry,
  GeneralInfo,
  PendingPrompt,
  PlayerId,
  RespondPreventWinPrompt,
  RulePolicy,
} from '@u3k/protocol';
import type {
  EngineHelpers,
  EngineState,
  EventHook,
  GameEvent,
  PlayerState,
  ResolutionFrame,
} from '@u3k/engine';

import { createCardInstance } from '../../../../assets/asset-loader.js';
import { DEFAULT_RULE_POLICY } from '../../policy.js';
import { UNO_MODE_PLUGIN } from '../uno-mode.js';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface SuspendedPrompt {
  prompt: Omit<PendingPrompt, 'id'>;
  handlerKey: string;
  meta: Record<string, unknown> | undefined;
}

interface HarnessOptions {
  players?: PlayerState[];
  deck?: CardInstance[];
  policy?: Partial<RulePolicy>;
}

function makeGeneral(skillIds: string[]): GeneralInfo {
  return {
    id: 'g',
    slug: 'general',
    serial: 'U.TEST 001',
    nameCn: '测试武将',
    titleCn: '测试',
    faction: 'shu',
    factionCn: '蜀',
    gender: 'M',
    isLord: false,
    skills: skillIds.map((id) => ({ id, name: id.split('.')[1] ?? id, type: 'limited', desc: '' })),
    assetPaths: { webp1x: '', webp2x: '', png2x: '', portraitWebp: '', artWebp: '' },
  };
}

function makePlayer(id: PlayerId, options: { seat?: number; hand?: CardInstance[]; skills?: string[] } = {}): PlayerState {
  return {
    id,
    name: `玩家${id}`,
    seatIndex: options.seat ?? 0,
    isBot: false,
    connected: true,
    general: options.skills ? makeGeneral(options.skills) : null,
    hand: options.hand ?? [],
    isChained: false,
    isFlipped: false,
    hasLightning: false,
    hasLeftGame: false,
    wushuangDeclared: false,
    wushuangVulnerable: false,
    wushuangMissedLastCycle: false,
    markers: {},
    usedLimitedSkills: [],
    lostSkills: [],
    identityRevealed: false,
    turnFlags: {},
    matchFlags: {},
  };
}

function createHarness(options: HarnessOptions = {}) {
  const players = options.players ?? [
    makePlayer('p1', { seat: 0 }),
    makePlayer('p2', { seat: 1 }),
  ];
  const state: EngineState = {
    matchId: 'uno-match',
    seed: 1,
    rngState: 1,
    mode: 'uno',
    policy: { ...DEFAULT_RULE_POLICY, ...options.policy },
    phase: 'setup',
    turnNumber: 1,
    direction: 'cw',
    currentPlayerId: players[0]?.id ?? 'p1',
    turnPhase: 'TURN_START',
    deck: options.deck ?? [],
    discardPile: [],
    baseCard: { card: null, effectiveColor: null, matchContent: true },
    challenge: null,
    players,
    turnState: {
      playedCardCount: 0,
      drewCardCount: 0,
      extraPlaysAllowed: 0,
      skipNextPlayerCount: 0,
      revealedHandsTo: {},
      custom: {},
    },
    stack: [],
    pendingPrompt: null,
    pendingContinuation: null,
    logs: [],
    winner: null,
    nextEventSeq: 1,
    nextPromptSeq: 1,
    nextLogSeq: 1,
  };

  const prompts: SuspendedPrompt[] = [];
  const logs: Array<Omit<GameLogEntry, 'seq' | 'timestamp'>> = [];
  const baseCalls: Array<{ card: CardInstance; color: string | null }> = [];

  const getPlayer = (id: PlayerId): PlayerState => {
    const found = state.players.find((player) => player.id === id);
    if (!found) throw new Error(`unknown player ${id}`);
    return found;
  };

  const helpers: EngineHelpers = {
    nextRandom: () => 0,
    randomInt: () => 0,
    shuffle: <T>(items: T[]) => [...items].reverse(),
    getPlayer,
    getActivePlayers: () => state.players.filter((player) => !player.hasLeftGame),
    getNextPlayerId: (fromPlayerId, steps = 1) => {
      const active = state.players
        .filter((player) => !player.hasLeftGame)
        .sort((a, b) => a.seatIndex - b.seatIndex);
      const dir = state.direction === 'cw' ? 1 : -1;
      const found = active.findIndex((player) => player.id === fromPlayerId);
      let pos = found < 0 ? 0 : found;
      for (let i = 0; i < steps; i += 1) {
        pos = ((pos + dir) % active.length + active.length) % active.length;
      }
      return active[pos]?.id ?? fromPlayerId;
    },
    queryCardView: (_playerId, card) => ({
      uid: card.uid,
      base: card,
      color: card.baseColor,
      slug: card.slug,
      asSlugs: [card.slug],
      kind: card.kind,
      element: card.element,
      tags: [...card.baseTags],
      appliedModifiers: [],
    }),
    canPlayCard: () => true,
    queryInteraction: () => null,
    isRuleEnabled: () => true,
    getRulePriority: (_ruleId, fallback) => fallback,
    pushEvent: () => 'evt-1',
    suspendForPrompt: (prompt, handlerKey, meta) => {
      prompts.push({ prompt, handlerKey, meta });
    },
    addLog: (entry) => {
      logs.push(entry);
    },
    drawRawCards: (count) => {
      const drawn = state.deck.splice(0, count);
      return drawn;
    },
    discardCard: (card) => {
      state.discardPile.push(card);
      for (const player of state.players) {
        player.hand = player.hand.filter((held) => held.uid !== card.uid);
      }
    },
    setBaseCard: (card, effectiveColor, matchContent = true, sourcePlayerId) => {
      baseCalls.push({ card, color: effectiveColor });
      state.baseCard = { card, effectiveColor, matchContent, sourcePlayerId };
    },
    hasActiveSkill: (playerId, skillId) => {
      const player = getPlayer(playerId);
      return (player.general?.skills ?? []).some((skill) => skill.id === skillId);
    },
    markLimitedSkillUsed: (playerId, skillId) => {
      getPlayer(playerId).usedLimitedSkills.push(skillId);
    },
  };

  return { state, helpers, prompts, logs, baseCalls };
}

type Harness = ReturnType<typeof createHarness>;

function makeCheckWinEvent(
  overrides: Partial<Extract<GameEvent, { type: 'CHECK_WIN' }>> = {},
): Extract<GameEvent, { type: 'CHECK_WIN' }> {
  return {
    id: 'evt-check-win',
    type: 'CHECK_WIN',
    candidatePlayerId: 'p1',
    reason: 'empty_hand',
    ...overrides,
  };
}

function makeFrame(event: GameEvent): ResolutionFrame {
  return {
    frameId: 'frame-check-win',
    event,
    phase: 'APPLY',
    canceled: false,
    cursor: 0,
    locals: {},
    resolvedTriggerIds: [],
  };
}

function runPhase(harness: Harness, frame: ResolutionFrame, phase: ResolutionFrame['phase']): void {
  const hooks = (UNO_MODE_PLUGIN.hooks ?? []).filter(
    (hook: EventHook) => hook.phase === phase && hook.eventTypes.includes('CHECK_WIN'),
  );
  for (const hook of hooks) {
    if (hook.when(harness.state, frame, harness.helpers)) {
      hook.run(harness.state, frame, harness.helpers);
    }
  }
}

function runAllPhases(harness: Harness, frame: ResolutionFrame): void {
  for (const phase of ['BEFORE', 'RESPONSE', 'APPLY', 'AFTER'] as const) {
    runPhase(harness, frame, phase);
  }
}

function respond(
  harness: Harness,
  action: ClientAction,
  frame?: ResolutionFrame,
): void {
  const suspended = harness.prompts[harness.prompts.length - 1];
  if (!suspended) throw new Error('no suspended prompt');
  const continuation = (UNO_MODE_PLUGIN.continuations ?? []).find(
    (candidate) => candidate.key === suspended.handlerKey,
  );
  if (!continuation) throw new Error(`no continuation for ${suspended.handlerKey}`);
  continuation.handle(
    harness.state,
    action,
    { promptId: 'prompt-1', handlerKey: suspended.handlerKey, meta: suspended.meta },
    frame,
    harness.helpers,
  );
}

function deckOf(slugs: string[]): CardInstance[] {
  return slugs.map((slug, index) => createCardInstance(slug, `${slug}#${index}`));
}

// ---------------------------------------------------------------------------
// Plugin metadata & setup
// ---------------------------------------------------------------------------

describe('UNO_MODE_PLUGIN metadata', () => {
  it('declares the UNO free-for-all mode', () => {
    expect(UNO_MODE_PLUGIN.id).toBe('uno');
    expect(UNO_MODE_PLUGIN.nameCn).toBe('UNO 个人自由战');
    expect(UNO_MODE_PLUGIN.minPlayers).toBe(2);
    expect(UNO_MODE_PLUGIN.maxPlayers).toBe(8);
  });
});

describe('setupMatch', () => {
  it('clears identity fields on every player', () => {
    const p1 = makePlayer('p1', { seat: 0 });
    p1.identity = 'zhugong';
    p1.camp = 'warm';
    p1.identityRevealed = true;
    const p2 = makePlayer('p2', { seat: 1 });
    p2.identity = 'fanzei';
    p2.camp = 'cold';
    p2.identityRevealed = true;

    const harness = createHarness({ players: [p1, p2], deck: deckOf(Array(20).fill('tao_red')) });
    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    for (const player of [p1, p2]) {
      expect(player.identity).toBeUndefined();
      expect(player.camp).toBeUndefined();
      expect(player.identityRevealed).toBe(false);
    }
  });

  it('deals 7 cards per player and starts play', () => {
    const harness = createHarness({ deck: deckOf(Array(30).fill('tao_red')) });
    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    expect(harness.state.players.map((player) => player.hand.length)).toEqual([7, 7]);
    expect(harness.state.phase).toBe('playing');
    // 30 dealt down to 16, then one card becomes the opening base card.
    expect(harness.state.deck.length).toBe(15);
    expect(harness.state.baseCard.card).not.toBeNull();
    expect(harness.logs.some((entry) => entry.text.includes('UNO 个人自由战开始'))).toBe(true);
  });

  it('gives Zhouyu [Yingzi] a 6-card starting hand', () => {
    const yingzi = makePlayer('p1', { seat: 0, skills: ['zhouyu.yingzi'] });
    const other = makePlayer('p2', { seat: 1 });
    const harness = createHarness({ players: [yingzi, other], deck: deckOf(Array(30).fill('tao_red')) });

    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    expect(yingzi.hand).toHaveLength(6);
    expect(other.hand).toHaveLength(7);
  });

  it('skips dealing for players flagged with matchFlags.skipDeal', () => {
    const sandbox = makePlayer('p1', { seat: 0, hand: [createCardInstance('wind_sha_red')] });
    sandbox.matchFlags.skipDeal = true;
    const other = makePlayer('p2', { seat: 1 });
    const harness = createHarness({ players: [sandbox, other], deck: deckOf(Array(20).fill('tao_red')) });

    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    expect(sandbox.hand).toHaveLength(1);
    expect(other.hand).toHaveLength(7);
  });

  it('redraws until a normal monochrome card and shuffles skipped cards back (redraw_until_normal_mono)', () => {
    const p1 = makePlayer('p1', { seat: 0 });
    p1.matchFlags.skipDeal = true;
    const p2 = makePlayer('p2', { seat: 1 });
    p2.matchFlags.skipDeal = true;

    const special = [
      createCardInstance('weijisifu_wild'),
      createCardInstance('shandian_wild'),
      createCardInstance('wuzhongshengyou_wild'),
    ];
    const base = createCardInstance('wind_sha_red');
    const tail = createCardInstance('tao_blue');
    const harness = createHarness({
      players: [p1, p2],
      deck: [...special, base, tail],
      policy: { initialBaseCardPolicy: 'redraw_until_normal_mono' },
    });

    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    expect(harness.state.baseCard.card).toBe(base);
    expect(harness.state.baseCard.effectiveColor).toBe('red');
    expect(harness.baseCalls.at(-1)?.card).toBe(base);
    expect(harness.state.deck).toHaveLength(4);
    expect(new Set(harness.state.deck.map((card) => card.uid))).toEqual(
      new Set([...special.map((card) => card.uid), tail.uid]),
    );
  });

  it('falls back to the top card when no normal monochrome card exists', () => {
    const p1 = makePlayer('p1', { seat: 0 });
    p1.matchFlags.skipDeal = true;
    const wild = createCardInstance('weijisifu_wild');
    const harness = createHarness({
      players: [p1],
      deck: [wild, createCardInstance('shan_wild')],
      policy: { initialBaseCardPolicy: 'redraw_until_normal_mono' },
    });

    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    expect(harness.state.baseCard.card).toBe(wild);
    expect(harness.state.baseCard.effectiveColor).toBeNull();
  });

  it('opens on a monochrome card directly under allow_any_start_player_picks_color', () => {
    const p1 = makePlayer('p1', { seat: 0 });
    p1.matchFlags.skipDeal = true;
    const base = createCardInstance('earth_sha_green');
    const harness = createHarness({
      players: [p1],
      deck: [base],
      policy: { initialBaseCardPolicy: 'allow_any_start_player_picks_color' },
    });

    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    expect(harness.state.baseCard.card).toBe(base);
    expect(harness.state.baseCard.effectiveColor).toBe('green');
    expect(harness.prompts).toEqual([]);
  });

  it('asks the starting player for a colour when a wild card opens', () => {
    const p1 = makePlayer('p1', { seat: 0 });
    p1.matchFlags.skipDeal = true;
    const wild = createCardInstance('weijisifu_wild');
    const harness = createHarness({
      players: [p1],
      deck: [wild],
      policy: { initialBaseCardPolicy: 'allow_any_start_player_picks_color' },
    });

    UNO_MODE_PLUGIN.setupMatch(harness.state, harness.helpers);

    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.handlerKey).toBe('mode:uno:initial_color');
    const prompt = harness.prompts[0]?.prompt as ChooseColorPrompt;
    expect(prompt.kind).toBe('CHOOSE_COLOR');
    expect(prompt.playerId).toBe('p1');
    expect(prompt.canPass).toBe(false);
    expect(prompt.allowedColors).toEqual(['red', 'yellow', 'blue', 'green']);
    expect(harness.state.baseCard.effectiveColor).toBeNull();

    respond(harness, { type: 'RESPOND_COLOR', playerId: 'p1', promptId: 'prompt-1', color: 'blue' });

    expect(harness.state.baseCard.card).toBe(wild);
    expect(harness.state.baseCard.effectiveColor).toBe('blue');
  });
});

// ---------------------------------------------------------------------------
// CHECK_WIN 阻止胜利窗口
// ---------------------------------------------------------------------------

describe('CHECK_WIN: empty hand', () => {
  it('declares the winner when the hand is empty and nobody intervenes', () => {
    const harness = createHarness();
    const frame = makeFrame(makeCheckWinEvent());

    runAllPhases(harness, frame);

    expect(harness.state.winner).toEqual({
      mode: 'uno',
      winnerIds: ['p1'],
      reason: '出尽全部手牌且无人能够阻止',
    });
    expect(harness.state.phase).toBe('finished');
    expect(harness.logs.some((entry) => entry.type === 'win')).toBe(true);
  });

  it('prevents the win when a chain effect refilled the hand', () => {
    const p1 = makePlayer('p1', { seat: 0, hand: [createCardInstance('tao_red')] });
    const harness = createHarness({ players: [p1] });
    const frame = makeFrame(makeCheckWinEvent());

    runAllPhases(harness, frame);

    expect(frame.event.type === 'CHECK_WIN' && frame.event.prevented).toBe(true);
    expect(frame.canceled).toBe(true);
    expect(harness.state.winner).toBeNull();
    expect(harness.state.phase).toBe('setup');
  });

  it('prevents the win for 不屈/博图 reasons only when the hand is empty', () => {
    const harness = createHarness();
    const frame = makeFrame(makeCheckWinEvent({ reason: 'buqu' }));

    runAllPhases(harness, frame);

    expect(harness.state.winner?.winnerIds).toEqual(['p1']);
    expect(harness.state.winner?.reason).toContain('不屈');
  });
});

describe('CHECK_WIN: last trick bounced by 无懈可击', () => {
  function setupBounce(wuxieBouncesLastTrick: boolean) {
    const p1 = makePlayer('p1', { seat: 0 });
    const trick = createCardInstance('le_bu_si_shu_red');
    const harness = createHarness({ players: [p1], policy: { wuxieBouncesLastTrick } });
    harness.state.discardPile = [createCardInstance('tao_red'), trick];

    const frame = makeFrame(
      makeCheckWinEvent({ lastTrickCanceled: true, lastPlayedCard: trick }),
    );
    return { harness, frame, p1, trick };
  }

  it('bounces the trick back to hand when the policy is enabled', () => {
    const { harness, frame, p1, trick } = setupBounce(true);

    runAllPhases(harness, frame);

    expect(frame.canceled).toBe(true);
    expect(frame.event.type === 'CHECK_WIN' && frame.event.prevented).toBe(true);
    expect(p1.hand.map((card) => card.uid)).toEqual([trick.uid]);
    expect(harness.state.discardPile.map((card) => card.uid)).toEqual(['tao_red']);
    expect(harness.state.winner).toBeNull();
    expect(harness.logs.some((entry) => entry.text.includes('最后一张锦囊被无懈抵消并退回手牌'))).toBe(true);
  });

  it('still wins when the policy is disabled', () => {
    const { harness, frame, p1 } = setupBounce(false);

    runAllPhases(harness, frame);

    expect(frame.canceled).toBe(false);
    expect(p1.hand).toHaveLength(0);
    expect(harness.state.winner?.winnerIds).toEqual(['p1']);
  });
});

describe('CHECK_WIN: active interrupt window', () => {
  function setupInterrupt(policy: RulePolicy['unoPreventWinWindow']) {
    const p1 = makePlayer('p1', { seat: 0 });
    const p2 = makePlayer('p2', { seat: 1, skills: ['liubei.rende'] });
    const p3 = makePlayer('p3', { seat: 2, skills: ['diaochan.lijian'] });
    const harness = createHarness({ players: [p1, p2, p3], policy: { unoPreventWinWindow: policy } });
    return { harness, p2, p3 };
  }

  it('asks eligible interrupters in turn order and lets them pass', () => {
    const { harness, p2, p3 } = setupInterrupt('allow_active_interrupt_skills');
    const frame = makeFrame(makeCheckWinEvent());

    runPhase(harness, frame, 'BEFORE');
    runPhase(harness, frame, 'RESPONSE');

    expect(harness.prompts).toHaveLength(1);
    const first = harness.prompts[0]?.prompt as RespondPreventWinPrompt;
    expect(first.kind).toBe('RESPOND_PREVENT_WIN');
    expect(first.playerId).toBe(p2.id);
    expect(first.winningPlayerId).toBe('p1');
    expect(first.activatableSkills.map((skill) => skill.skillId)).toEqual(['liubei.rende']);
    expect(first.canPass).toBe(true);

    respond(harness, { type: 'PASS', playerId: p2.id, promptId: 'prompt-1' }, frame);

    expect(harness.prompts).toHaveLength(2);
    expect((harness.prompts[1]?.prompt as RespondPreventWinPrompt).playerId).toBe(p3.id);

    respond(harness, { type: 'PASS', playerId: p3.id, promptId: 'prompt-1' }, frame);
    expect(harness.prompts).toHaveLength(2);

    runPhase(harness, frame, 'APPLY');
    expect(harness.state.winner?.winnerIds).toEqual(['p1']);
  });

  it('marks the win prevented when an interrupter activates a skill', () => {
    const { harness, p2 } = setupInterrupt('allow_active_interrupt_skills');
    const frame = makeFrame(makeCheckWinEvent());

    runPhase(harness, frame, 'BEFORE');
    runPhase(harness, frame, 'RESPONSE');

    respond(
      harness,
      { type: 'ACTIVATE_SKILL', playerId: p2.id, skillId: 'liubei.rende', promptId: 'prompt-1' },
      frame,
    );

    expect(frame.canceled).toBe(true);
    expect(frame.event.type === 'CHECK_WIN' && frame.event.prevented).toBe(true);

    runPhase(harness, frame, 'APPLY');
    expect(harness.state.winner).toBeNull();
  });

  it('skips a player who already used the interrupt skill', () => {
    const { harness, p2, p3 } = setupInterrupt('allow_active_interrupt_skills');
    p2.usedLimitedSkills.push('liubei.rende');
    const frame = makeFrame(makeCheckWinEvent());

    runPhase(harness, frame, 'BEFORE');
    runPhase(harness, frame, 'RESPONSE');

    expect(harness.prompts).toHaveLength(1);
    expect((harness.prompts[0]?.prompt as RespondPreventWinPrompt).playerId).toBe(p3.id);
  });

  it('opens no window under reactive_chain_only', () => {
    const { harness } = setupInterrupt('reactive_chain_only');
    const frame = makeFrame(makeCheckWinEvent());

    runAllPhases(harness, frame);

    expect(harness.prompts).toEqual([]);
    expect(harness.state.winner?.winnerIds).toEqual(['p1']);
  });
});
