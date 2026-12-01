import { describe, expect, it } from 'vitest';

import type {
  CardInstance,
  CardTag,
  GeneralInfo,
  PlayerId,
  RulePolicy,
  ShaElement,
  TurnActionPrompt,
} from '@u3k/protocol';

import type { EngineRegistry, EngineState, PlayRuleModifier, PlayerState } from '../types.js';
import { projectStateForPlayer } from '../projection.js';
import {
  applyCatchWushuang,
  applyDeclareWushuang,
  canCatchWushuang,
  canDeclareWushuang,
  markMissedWushuangIfNeeded,
  shouldPenalizeLastCardForMissedWushuang,
  syncPlayerWushuangFlags,
  WUSHUANG_CATCH_PENALTY,
} from '../wushuang.js';

const ASSETS = { webp1x: '', webp2x: '', png2x: '' };
const GENERAL_ASSETS = { ...ASSETS, portraitWebp: '', artWebp: '' };

let cardSeq = 0;

function makeCard(overrides: Partial<CardInstance> = {}): CardInstance {
  cardSeq += 1;
  const slug = overrides.slug ?? 'sha';
  return {
    uid: `c${cardSeq}`,
    defId: slug,
    slug,
    nameCn: slug,
    baseColor: 'red',
    kind: 'basic',
    baseTags: ['basic'] as CardTag[],
    assetPaths: { ...ASSETS },
    ...overrides,
  };
}

function makeSha(overrides: Partial<CardInstance> = {}): CardInstance {
  return makeCard({ slug: 'sha', baseTags: ['basic', 'sha'] as CardTag[], ...overrides });
}

function makePolicy(overrides: Partial<RulePolicy> = {}): RulePolicy {
  return {
    presetName: 'official_balanced',
    initialBaseCardPolicy: 'redraw_until_normal_mono',
    nonColorWildBasePolicy: 'keep_previous_base',
    wuxieCanCounterWuxie: true,
    wuxieScope: 'trick_affecting_self',
    duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
    xueyiOverflowPolicy: 'discard_to_cap_immediately',
    jijiuTiming: 'own_turn_action',
    yijiOddSplitPolicy: 'balanced_diff_at_most_1',
    jinjiuAppliesInDuel: false,
    unoPreventWinWindow: 'reactive_chain_only',
    wuxieBouncesLastTrick: false,
    weimuMatchMode: 'effective',
    ...overrides,
  };
}

function makeGeneral(skillIds: string[] = []): GeneralInfo {
  return {
    id: 'g1',
    slug: 'generic',
    serial: '000',
    nameCn: '测试',
    titleCn: '',
    faction: 'shu',
    factionCn: '蜀',
    gender: 'M',
    isLord: false,
    skills: skillIds.map((id) => ({ id, name: id, type: 'normal', desc: '' })),
    assetPaths: { ...GENERAL_ASSETS },
  };
}

function makePlayer(id: PlayerId, seatIndex: number, overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: id,
    seatIndex,
    isBot: false,
    connected: true,
    general: null,
    hand: [],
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
    ...overrides,
  };
}

function makeState(overrides: Partial<EngineState> = {}): EngineState {
  return {
    matchId: 'm1',
    seed: 1,
    rngState: 1,
    mode: 'uno',
    policy: makePolicy(),
    phase: 'playing',
    turnNumber: 1,
    direction: 'cw',
    currentPlayerId: 'p1',
    turnPhase: 'ACTION',
    deck: [],
    discardPile: [],
    baseCard: { card: null, effectiveColor: null, matchContent: false },
    challenge: null,
    players: [makePlayer('p1', 0), makePlayer('p2', 1)],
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
    nextEventSeq: 0,
    nextPromptSeq: 0,
    nextLogSeq: 0,
    ...overrides,
  };
}

function makeRegistry(overrides: Partial<EngineRegistry> = {}): EngineRegistry {
  return {
    packIds: [],
    policy: makePolicy(),
    cards: new Map(),
    generals: new Map(),
    skills: new Map(),
    modes: new Map(),
    interactions: new Map(),
    cardModifiers: [],
    ruleModifiers: [],
    hooks: [],
    continuations: new Map(),
    buildDeck: () => [],
    ...overrides,
  };
}

function thresholdModifier(value: number): PlayRuleModifier {
  return {
    id: `wushuang-threshold-${value}`,
    sourceId: 'xiahouyuan.shensu',
    layer: 'L4_LIMITS',
    priority: 10,
    getWushuangThreshold: (_state, _playerId, current) => Math.max(current, value),
  };
}

function makeTurnPrompt(overrides: Partial<TurnActionPrompt> = {}): TurnActionPrompt {
  return {
    id: 'prompt-1',
    kind: 'TURN_ACTION',
    playerId: 'p2',
    title: '轮到你出牌：请打出【火杀】',
    description: '决胜局中只能打出【酒杀】',
    canPass: true,
    playableCardUids: ['secret-uid'],
    playableCombos: [],
    activatableSkills: [],
    canDraw: true,
    canDeclareWushuang: false,
    ...overrides,
  };
}

function playerOf(state: EngineState, id: PlayerId): PlayerState {
  const player = state.players.find((p) => p.id === id);
  if (!player) throw new Error(`missing player ${id}`);
  return player;
}

describe('syncPlayerWushuangFlags', () => {
  it('marks a single-card player vulnerable and reports the transition only once', () => {
    const card = makeSha();
    const state = makeState({
      players: [makePlayer('p1', 0, { hand: [card] }), makePlayer('p2', 1)],
    });
    const registry = makeRegistry();

    const first = syncPlayerWushuangFlags(state, registry, 'p1');
    expect(first).toEqual({ enteredVulnerable: true });
    expect(playerOf(state, 'p1').wushuangVulnerable).toBe(true);

    const second = syncPlayerWushuangFlags(state, registry, 'p1');
    expect(second).toEqual({ enteredVulnerable: false });
    expect(playerOf(state, 'p1').wushuangVulnerable).toBe(true);
  });

  it('resets every flag when the hand is empty', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, {
          hand: [],
          wushuangDeclared: true,
          wushuangVulnerable: true,
          wushuangMissedLastCycle: true,
        }),
        makePlayer('p2', 1),
      ],
    });

    expect(syncPlayerWushuangFlags(state, makeRegistry(), 'p1')).toEqual({ enteredVulnerable: false });
    const player = playerOf(state, 'p1');
    expect(player.wushuangDeclared).toBe(false);
    expect(player.wushuangVulnerable).toBe(false);
    expect(player.wushuangMissedLastCycle).toBe(false);
  });

  it('resets every flag when the hand exceeds the threshold', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, {
          hand: [makeSha(), makeSha()],
          wushuangDeclared: true,
          wushuangVulnerable: true,
          wushuangMissedLastCycle: true,
        }),
        makePlayer('p2', 1),
      ],
    });

    expect(syncPlayerWushuangFlags(state, makeRegistry(), 'p1')).toEqual({ enteredVulnerable: false });
    const player = playerOf(state, 'p1');
    expect(player.wushuangDeclared).toBe(false);
    expect(player.wushuangVulnerable).toBe(false);
    expect(player.wushuangMissedLastCycle).toBe(false);
  });

  it('honors a raised threshold (夏侯渊 神速 = 2)', () => {
    const twoCards = makeState({
      players: [makePlayer('p1', 0, { hand: [makeSha(), makeSha()] }), makePlayer('p2', 1)],
    });
    const registry = makeRegistry({ ruleModifiers: [thresholdModifier(2)] });

    expect(syncPlayerWushuangFlags(twoCards, registry, 'p1')).toEqual({ enteredVulnerable: true });
    expect(playerOf(twoCards, 'p1').wushuangVulnerable).toBe(true);

    // Three cards is above the raised threshold and resets again.
    const threeCards = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha(), makeSha(), makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1),
      ],
    });
    syncPlayerWushuangFlags(threeCards, registry, 'p1');
    expect(playerOf(threeCards, 'p1').wushuangVulnerable).toBe(false);
  });

  it('leaves a declared player untouched inside the threshold', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangDeclared: true }),
        makePlayer('p2', 1),
      ],
    });

    syncPlayerWushuangFlags(state, makeRegistry(), 'p1');
    const player = playerOf(state, 'p1');
    expect(player.wushuangDeclared).toBe(true);
    expect(player.wushuangVulnerable).toBe(false);
  });

  it('throws for an unknown player id', () => {
    expect(() => syncPlayerWushuangFlags(makeState(), makeRegistry(), 'nobody')).toThrow(
      'Player not found: nobody',
    );
  });
});

describe('canDeclareWushuang', () => {
  it('allows a single remaining card and rejects two cards at the default threshold', () => {
    const oneCard = makeState({
      players: [makePlayer('p1', 0, { hand: [makeSha()] }), makePlayer('p2', 1)],
    });
    expect(canDeclareWushuang(oneCard, makeRegistry(), 'p1')).toBe(true);

    const twoCards = makeState({
      players: [makePlayer('p1', 0, { hand: [makeSha(), makeSha()] }), makePlayer('p2', 1)],
    });
    expect(canDeclareWushuang(twoCards, makeRegistry(), 'p1')).toBe(false);
  });

  it('allows two cards once the threshold is raised', () => {
    const state = makeState({
      players: [makePlayer('p1', 0, { hand: [makeSha(), makeSha()] }), makePlayer('p2', 1)],
    });
    expect(canDeclareWushuang(state, makeRegistry({ ruleModifiers: [thresholdModifier(2)] }), 'p1')).toBe(
      true,
    );
  });

  it('rejects empty hands, left players and players who already declared', () => {
    const registry = makeRegistry();

    const empty = makeState({
      players: [makePlayer('p1', 0, { hand: [] }), makePlayer('p2', 1)],
    });
    expect(canDeclareWushuang(empty, registry, 'p1')).toBe(false);

    const left = makeState({
      players: [makePlayer('p1', 0, { hand: [makeSha()], hasLeftGame: true }), makePlayer('p2', 1)],
    });
    expect(canDeclareWushuang(left, registry, 'p1')).toBe(false);

    const declared = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangDeclared: true }),
        makePlayer('p2', 1),
      ],
    });
    expect(canDeclareWushuang(declared, registry, 'p1')).toBe(false);

    expect(canDeclareWushuang(makeState(), registry, 'unknown')).toBe(false);
  });

  it('allows 吕蒙 博图 with an all-杀 hand of distinct colors and elements', () => {
    const hand = [
      makeSha({ baseColor: 'red', element: 'fire' as ShaElement }),
      makeSha({ baseColor: 'blue', element: 'water' as ShaElement }),
    ];
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand, general: makeGeneral(['lvmeng.botu']) }),
        makePlayer('p2', 1),
      ],
    });

    expect(canDeclareWushuang(state, makeRegistry(), 'p1')).toBe(true);
  });

  it('does not apply 博图 without the skill', () => {
    const hand = [
      makeSha({ baseColor: 'red', element: 'fire' as ShaElement }),
      makeSha({ baseColor: 'blue', element: 'water' as ShaElement }),
    ];
    const state = makeState({
      players: [makePlayer('p1', 0, { hand }), makePlayer('p2', 1)],
    });

    expect(canDeclareWushuang(state, makeRegistry(), 'p1')).toBe(false);
  });

  it('rejects 博图 hands with duplicate colors, duplicate elements or non-杀 cards', () => {
    const registry = makeRegistry();
    const general = makeGeneral(['lvmeng.botu']);

    const duplicateColor = makeState({
      players: [
        makePlayer('p1', 0, {
          general,
          hand: [
            makeSha({ baseColor: 'red', element: 'fire' as ShaElement }),
            makeSha({ baseColor: 'red', element: 'water' as ShaElement }),
          ],
        }),
        makePlayer('p2', 1),
      ],
    });
    expect(canDeclareWushuang(duplicateColor, registry, 'p1')).toBe(false);

    const duplicateElement = makeState({
      players: [
        makePlayer('p1', 0, {
          general,
          hand: [
            makeSha({ baseColor: 'red', element: 'fire' as ShaElement }),
            makeSha({ baseColor: 'blue', element: 'fire' as ShaElement }),
          ],
        }),
        makePlayer('p2', 1),
      ],
    });
    expect(canDeclareWushuang(duplicateElement, registry, 'p1')).toBe(false);

    const nonSha = makeState({
      players: [
        makePlayer('p1', 0, {
          general,
          hand: [
            makeSha({ baseColor: 'red', element: 'fire' as ShaElement }),
            makeCard({ slug: 'shan', baseColor: 'blue', element: 'water' as ShaElement }),
          ],
        }),
        makePlayer('p2', 1),
      ],
    });
    expect(canDeclareWushuang(nonSha, registry, 'p1')).toBe(false);
  });
});

describe('canCatchWushuang', () => {
  it('allows catching a vulnerable, undeclared opponent holding exactly one card', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1),
      ],
    });

    expect(canCatchWushuang(state, 'p2', 'p1')).toBe(true);
  });

  it('rejects self-catching, declared targets, non-vulnerable targets and larger hands', () => {
    const vulnerable = (overrides: Partial<PlayerState> = {}) =>
      makeState({
        players: [
          makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true, ...overrides }),
          makePlayer('p2', 1),
        ],
      });

    expect(canCatchWushuang(vulnerable(), 'p1', 'p1')).toBe(false);
    expect(canCatchWushuang(vulnerable({ wushuangDeclared: true }), 'p2', 'p1')).toBe(false);
    expect(canCatchWushuang(vulnerable({ wushuangVulnerable: false }), 'p2', 'p1')).toBe(false);
    expect(
      canCatchWushuang(vulnerable({ hand: [makeSha(), makeSha()] }), 'p2', 'p1'),
    ).toBe(false);
  });

  it('rejects when either side has left the game', () => {
    const leftTarget = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true, hasLeftGame: true }),
        makePlayer('p2', 1),
      ],
    });
    expect(canCatchWushuang(leftTarget, 'p2', 'p1')).toBe(false);

    const leftCatcher = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1, { hasLeftGame: true }),
      ],
    });
    expect(canCatchWushuang(leftCatcher, 'p2', 'p1')).toBe(false);
  });

  it('rejects unknown players', () => {
    expect(canCatchWushuang(makeState(), 'ghost', 'p1')).toBe(false);
    expect(canCatchWushuang(makeState(), 'p1', 'ghost')).toBe(false);
  });
});

describe('applyDeclareWushuang', () => {
  it('marks the player declared and clears vulnerable/missed flags', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, {
          hand: [makeSha()],
          wushuangVulnerable: true,
          wushuangMissedLastCycle: true,
        }),
        makePlayer('p2', 1),
      ],
    });

    const result = applyDeclareWushuang(state, makeRegistry(), 'p1');
    expect(result).toEqual({ ok: true });

    const player = playerOf(state, 'p1');
    expect(player.wushuangDeclared).toBe(true);
    expect(player.wushuangVulnerable).toBe(false);
    expect(player.wushuangMissedLastCycle).toBe(false);
  });

  it('rejects an illegal declaration without mutating state', () => {
    const state = makeState({
      players: [makePlayer('p1', 0, { hand: [makeSha(), makeSha()] }), makePlayer('p2', 1)],
    });

    const result = applyDeclareWushuang(state, makeRegistry(), 'p1');
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    const player = playerOf(state, 'p1');
    expect(player.wushuangDeclared).toBe(false);
    expect(player.wushuangVulnerable).toBe(false);
  });
});

describe('applyCatchWushuang', () => {
  it('returns the 2-card penalty and clears vulnerability', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1),
      ],
    });

    const result = applyCatchWushuang(state, 'p2', 'p1');
    expect(result).toEqual({ ok: true, penaltyCount: WUSHUANG_CATCH_PENALTY });
    expect(result.penaltyCount).toBe(2);
    expect(playerOf(state, 'p1').wushuangVulnerable).toBe(false);
  });

  it('cannot catch the same target twice', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1),
      ],
    });

    expect(applyCatchWushuang(state, 'p2', 'p1').ok).toBe(true);
    const second = applyCatchWushuang(state, 'p2', 'p1');
    expect(second.ok).toBe(false);
    expect(second.error).toBeTruthy();
    expect(second.penaltyCount).toBe(0);
  });

  it('rejects an invalid catch without touching the target', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()] }),
        makePlayer('p2', 1),
      ],
    });

    const result = applyCatchWushuang(state, 'p2', 'p1');
    expect(result.ok).toBe(false);
    expect(result.penaltyCount).toBe(0);
    expect(playerOf(state, 'p1').wushuangVulnerable).toBe(false);
  });
});

describe('markMissedWushuangIfNeeded / shouldPenalizeLastCardForMissedWushuang', () => {
  it('marks the missed cycle for a vulnerable, undeclared player holding one card', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1),
      ],
    });

    markMissedWushuangIfNeeded(state, 'p1');
    expect(playerOf(state, 'p1').wushuangMissedLastCycle).toBe(true);
    expect(shouldPenalizeLastCardForMissedWushuang(playerOf(state, 'p1'))).toBe(true);
  });

  it('does not mark declared players or players holding more than one card', () => {
    const declared = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true, wushuangDeclared: true }),
        makePlayer('p2', 1),
      ],
    });
    markMissedWushuangIfNeeded(declared, 'p1');
    expect(playerOf(declared, 'p1').wushuangMissedLastCycle).toBe(false);

    const twoCards = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha(), makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1),
      ],
    });
    markMissedWushuangIfNeeded(twoCards, 'p1');
    expect(playerOf(twoCards, 'p1').wushuangMissedLastCycle).toBe(false);

    // Unknown players are ignored rather than throwing.
    expect(() => markMissedWushuangIfNeeded(twoCards, 'ghost')).not.toThrow();
  });

  it('penalizes a missed flag on its own and a live vulnerability', () => {
    const missedOnly = makePlayer('p1', 0, {
      hand: [makeSha()],
      wushuangMissedLastCycle: true,
    });
    expect(shouldPenalizeLastCardForMissedWushuang(missedOnly)).toBe(true);

    const vulnerableUndeclared = makePlayer('p2', 1, {
      hand: [makeSha()],
      wushuangVulnerable: true,
    });
    expect(shouldPenalizeLastCardForMissedWushuang(vulnerableUndeclared)).toBe(true);

    const declared = makePlayer('p3', 2, {
      hand: [makeSha()],
      wushuangDeclared: true,
    });
    expect(shouldPenalizeLastCardForMissedWushuang(declared)).toBe(false);

    expect(shouldPenalizeLastCardForMissedWushuang(makePlayer('p4', 3))).toBe(false);
  });

  it('stops penalizing after a legal declaration', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { hand: [makeSha()], wushuangVulnerable: true }),
        makePlayer('p2', 1),
      ],
    });
    markMissedWushuangIfNeeded(state, 'p1');
    expect(applyDeclareWushuang(state, makeRegistry(), 'p1').ok).toBe(true);
    expect(shouldPenalizeLastCardForMissedWushuang(playerOf(state, 'p1'))).toBe(false);
  });
});

describe('projectStateForPlayer hand privacy', () => {
  it('exposes the viewer their own hand as a shallow copy', () => {
    const own = makeSha();
    const state = makeState({
      players: [makePlayer('p1', 0, { hand: [own] }), makePlayer('p2', 1)],
    });

    const view = projectStateForPlayer(state, 'p1');
    const self = view.players.find((p) => p.id === 'p1')!;

    expect(self.visibleHand).toEqual([own]);
    expect(self.visibleHand).not.toBe(playerOf(state, 'p1').hand);
    expect(self.handCount).toBe(1);
  });

  it('never leaks an opponent hand or its card uids', () => {
    const hidden = makeSha();
    const state = makeState({
      players: [makePlayer('p1', 0), makePlayer('p2', 1, { hand: [hidden] })],
    });

    const view = projectStateForPlayer(state, 'p1');
    const opponent = view.players.find((p) => p.id === 'p2')!;

    expect(opponent.visibleHand).toBeUndefined();
    expect(opponent.handCount).toBe(1);
    expect(JSON.stringify(view)).not.toContain(hidden.uid);
  });

  it('reveals a hand only to the viewer named in turnState.revealedHandsTo (张辽 突袭)', () => {
    const revealed = makeSha();
    const state = makeState({
      players: [
        makePlayer('p1', 0),
        makePlayer('p2', 1),
        makePlayer('p3', 2, { hand: [revealed] }),
      ],
    });
    state.turnState.revealedHandsTo = { p2: ['p3'] };

    const asP2 = projectStateForPlayer(state, 'p2');
    expect(asP2.players.find((p) => p.id === 'p3')!.visibleHand).toEqual([revealed]);

    const asP1 = projectStateForPlayer(state, 'p1');
    expect(asP1.players.find((p) => p.id === 'p3')!.visibleHand).toBeUndefined();
  });

  it('reveals every hand in debug mode', () => {
    const hidden = makeSha();
    const state = makeState({
      players: [makePlayer('p1', 0), makePlayer('p2', 1, { hand: [hidden] })],
    });

    const view = projectStateForPlayer(state, 'p1', { includeDebug: true });
    expect(view.players.find((p) => p.id === 'p2')!.visibleHand).toEqual([hidden]);
  });
});

describe('projectStateForPlayer identity masking', () => {
  it('hides unrevealed identities from opponents but shows the viewer their own', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0, { identity: 'zhugong', camp: 'warm' }),
        makePlayer('p2', 1, { identity: 'fanzei', camp: 'cold' }),
      ],
    });

    const view = projectStateForPlayer(state, 'p1');
    const self = view.players.find((p) => p.id === 'p1')!;
    const opponent = view.players.find((p) => p.id === 'p2')!;

    expect(self.identity).toBe('zhugong');
    expect(self.camp).toBe('warm');

    expect(opponent.identity).toBeUndefined();
    expect(opponent.camp).toBeUndefined();
    expect(opponent.identityRevealed).toBe(false);
    expect(JSON.stringify(opponent)).not.toContain('fanzei');
  });

  it('shows publicly revealed identities to everyone', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0),
        makePlayer('p2', 1, { identity: 'zhugong', camp: 'warm', identityRevealed: true }),
      ],
    });

    const view = projectStateForPlayer(state, 'p1');
    const revealed = view.players.find((p) => p.id === 'p2')!;

    expect(revealed.identityRevealed).toBe(true);
    expect(revealed.identity).toBe('zhugong');
    expect(revealed.camp).toBe('warm');
  });

  it('exposes identities in debug mode', () => {
    const state = makeState({
      players: [makePlayer('p1', 0), makePlayer('p2', 1, { identity: 'neijian', camp: 'cold' })],
    });

    const view = projectStateForPlayer(state, 'p1', { includeDebug: true });
    expect(view.players.find((p) => p.id === 'p2')!.identity).toBe('neijian');
    expect(view.players.find((p) => p.id === 'p2')!.camp).toBe('cold');
  });
});

describe('projectStateForPlayer pending prompt masking', () => {
  it('returns the full prompt only to its target', () => {
    const state = makeState({ pendingPrompt: makeTurnPrompt({ playerId: 'p2' }) });

    const asTarget = projectStateForPlayer(state, 'p2');
    expect(asTarget.pendingPrompt).not.toBeNull();
    expect(asTarget.pendingPrompt?.playerId).toBe('p2');
    expect(asTarget.waitingForPlayerId).toBe('p2');
    expect(asTarget.waitingSummary).toBeUndefined();

    const asOther = projectStateForPlayer(state, 'p1');
    expect(asOther.pendingPrompt).toBeNull();
    expect(asOther.waitingForPlayerId).toBe('p2');
    expect(asOther.waitingSummary).toBe('等待 p2（回合行动）');
    // The prompt title names a card; it must not leak to other viewers.
    expect(JSON.stringify(asOther)).not.toContain('火杀');
    expect(JSON.stringify(asOther)).not.toContain('secret-uid');
  });

  it('hides the prompt from anonymous viewers', () => {
    const state = makeState({ pendingPrompt: makeTurnPrompt({ playerId: 'p2' }) });

    const view = projectStateForPlayer(state, null);
    expect(view.pendingPrompt).toBeNull();
    expect(view.viewerId).toBeNull();
    expect(view.waitingForPlayerId).toBe('p2');
    expect(view.waitingSummary).toContain('p2');
  });

  it('returns the prompt to every viewer in debug mode', () => {
    const state = makeState({ pendingPrompt: makeTurnPrompt({ playerId: 'p2' }) });

    const view = projectStateForPlayer(state, 'p1', { includeDebug: true });
    expect(view.pendingPrompt).not.toBeNull();
    expect(view.pendingPrompt?.playerId).toBe('p2');
  });

  it('reports no waiting player when nothing is pending', () => {
    const view = projectStateForPlayer(makeState(), 'p1');
    expect(view.pendingPrompt).toBeNull();
    expect(view.waitingForPlayerId).toBeNull();
    expect(view.waitingSummary).toBeUndefined();
  });
});

describe('projectStateForPlayer piles, base card and logs', () => {
  it('reports deck/discard counts and the top discard without leaking the deck', () => {
    const deckCard = makeSha();
    const discarded = [makeSha(), makeSha()];
    const state = makeState({
      deck: [deckCard],
      discardPile: discarded,
      baseCard: { card: discarded[1]!, effectiveColor: 'blue', matchContent: true },
    });

    const view = projectStateForPlayer(state, 'p1');
    expect(view.deckCount).toBe(1);
    expect(view.discardCount).toBe(2);
    expect(view.topDiscard).toEqual(discarded[1]);
    expect(view.baseCard).toEqual({ card: discarded[1], effectiveColor: 'blue', matchContent: true });
    expect('deck' in view).toBe(false);
    expect(JSON.stringify(view)).not.toContain(deckCard.uid);
  });

  it('reports null topDiscard for an empty discard pile', () => {
    expect(projectStateForPlayer(makeState(), 'p1').topDiscard).toBeNull();
  });

  it('returns the last 50 logs by default and honors recentLogLimit', () => {
    const logs = Array.from({ length: 60 }, (_, i) => ({
      seq: i,
      timestamp: i,
      type: 'system' as const,
      text: `log-${i}`,
    }));
    const state = makeState({ logs });

    const defaultView = projectStateForPlayer(state, 'p1');
    expect(defaultView.recentLogs).toHaveLength(50);
    expect(defaultView.recentLogs[0]!.text).toBe('log-10');
    expect(defaultView.recentLogs.at(-1)!.text).toBe('log-59');

    const limited = projectStateForPlayer(state, 'p1', { recentLogLimit: 3 });
    expect(limited.recentLogs.map((l) => l.text)).toEqual(['log-57', 'log-58', 'log-59']);

    const none = projectStateForPlayer(state, 'p1', { recentLogLimit: 0 });
    expect(none.recentLogs).toEqual([]);
  });

  it('does not alias player arrays or markers to the live state', () => {
    const marker = makeSha();
    const state = makeState({
      players: [
        makePlayer('p1', 0, {
          hand: [makeSha()],
          usedLimitedSkills: ['a.limited'],
          lostSkills: ['b.skill'],
          markers: { jiusha: [marker] },
        }),
        makePlayer('p2', 1),
      ],
      challenge: {
        active: true,
        kind: 'duel',
        penalty: 1,
        sourcePlayerId: 'p2',
        lastCardSlug: 'jiu_sha',
        onlyWeijisifuAllowed: false,
        duelParticipants: ['p1', 'p2'],
      },
    });

    const view = projectStateForPlayer(state, 'p1');
    const self = view.players.find((p) => p.id === 'p1')!;

    self.visibleHand!.push(makeSha());
    self.usedLimitedSkills.push('c.other');
    self.lostSkills.push('d.other');
    self.markers['jiusha']!.push(makeSha());
    view.challenge!.duelParticipants!.push('p3');

    const live = playerOf(state, 'p1');
    expect(live.hand).toHaveLength(1);
    expect(live.usedLimitedSkills).toEqual(['a.limited']);
    expect(live.lostSkills).toEqual(['b.skill']);
    expect(live.markers['jiusha']).toHaveLength(1);
    expect(state.challenge!.duelParticipants).toEqual(['p1', 'p2']);
  });
});

describe('projectStateForPlayer wushuang visibility', () => {
  it('shares wushuang flags with everyone (they are public information)', () => {
    const state = makeState({
      players: [
        makePlayer('p1', 0),
        makePlayer('p2', 1, { hand: [makeSha()], wushuangVulnerable: true }),
      ],
    });

    const view = projectStateForPlayer(state, 'p1');
    const target = view.players.find((p) => p.id === 'p2')!;
    expect(target.wushuangVulnerable).toBe(true);
    expect(target.wushuangDeclared).toBe(false);
    expect(target.visibleHand).toBeUndefined();
  });
});
