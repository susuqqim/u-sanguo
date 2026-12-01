import { describe, expect, it } from 'vitest';

import type {
  CardColor,
  CardInstance,
  RulePolicy,
} from '@u3k/protocol';

import type {
  CardPlugin,
  EngineRegistry,
  EngineState,
  EventHook,
  ModePlugin,
  RulePack,
} from '../types.js';
import { composeRulePacks } from '../registry.js';
import { syncPlayerWushuangFlags } from '../wushuang.js';
import {
  MAX_STACK_STEPS,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
} from '../pipeline.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TEST_POLICY: RulePolicy = {
  presetName: 'official_balanced',
  initialBaseCardPolicy: 'redraw_until_normal_mono',
  nonColorWildBasePolicy: 'keep_previous_base',
  wuxieCanCounterWuxie: true,
  wuxieScope: 'trick_affecting_self',
  duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
  xueyiOverflowPolicy: 'discard_to_cap_immediately',
  jijiuTiming: 'own_turn_action',
  yijiOddSplitPolicy: 'balanced_diff_at_most_1',
  jinjiuAppliesInDuel: true,
  unoPreventWinWindow: 'reactive_chain_only',
  wuxieBouncesLastTrick: false,
  weimuMatchMode: 'effective',
};

function makeCardPlugin(slug: string, overrides: Partial<CardPlugin> = {}): CardPlugin {
  return {
    slug,
    nameCn: slug,
    kind: 'basic',
    isWild: false,
    defaultTags: ['basic'],
    onPlay: () => undefined,
    ...overrides,
  };
}

function makeCardInstance(uid: string, slug: string, baseColor: CardColor = 'red'): CardInstance {
  return {
    uid,
    defId: slug,
    slug,
    nameCn: slug,
    baseColor,
    kind: 'basic',
    baseTags: ['basic', 'mono'],
    assetPaths: { webp1x: '', webp2x: '', png2x: '' },
  };
}

function makeDealMode(dealCount: number): ModePlugin {
  return {
    id: 'uno',
    nameCn: '测试模式',
    description: '按固定张数发牌',
    minPlayers: 2,
    maxPlayers: 8,
    setupMatch(state, helpers) {
      for (const player of state.players) {
        if (dealCount > 0) player.hand.push(...helpers.drawRawCards(dealCount));
      }
      state.phase = 'playing';
    },
  };
}

function buildRegistry(options: { dealCount?: number; extraHooks?: EventHook[] } = {}): EngineRegistry {
  const pack: RulePack = {
    id: 'pipeline-test-pack',
    version: '1.0.0',
    nameCn: '管线测试包',
    defaultPolicy: TEST_POLICY,
    cards: [makeCardPlugin('red_basic'), makeCardPlugin('shan'), makeCardPlugin('jiu_sha')],
    generals: [],
    modes: [makeDealMode(options.dealCount ?? 3)],
    interactions: [],
    globalHooks: options.extraHooks ?? [],
    buildDeck: () => [],
  };
  return composeRulePacks([pack]);
}

function createGame(
  registry: EngineRegistry,
  options: { players?: number; deckSize?: number; dealCount?: number } = {},
): EngineState {
  const playerCount = options.players ?? 3;
  const deckSize = options.deckSize ?? 30;
  const deck = Array.from({ length: deckSize }, (_, index) =>
    makeCardInstance(`deck-${index}`, 'red_basic'),
  );
  return createMatchState(registry, {
    matchId: 'match-1',
    seed: 20261201,
    mode: 'uno',
    startingPlayerId: 'p1',
    players: Array.from({ length: playerCount }, (_, index) => ({
      id: `p${index + 1}`,
      name: `玩家${index + 1}`,
    })),
    customDeck: deck,
  });
}

function clearPrompt(state: EngineState): void {
  state.pendingPrompt = null;
  state.pendingContinuation = null;
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

describe('createMatchState', () => {
  it('deals deterministically and opens the first turn action', () => {
    const registry = buildRegistry();
    const state = createGame(registry);

    expect(state.phase).toBe('playing');
    expect(state.rngState).toBe(state.seed >>> 0);
    expect(state.currentPlayerId).toBe('p1');
    expect(state.turnNumber).toBe(0);
    expect(state.players[0]!.hand).toHaveLength(3);
    expect(state.deck).toHaveLength(21);
    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(state.pendingPrompt?.playerId).toBe('p1');
  });

  it('rejects an unknown mode', () => {
    const registry = buildRegistry();
    expect(() =>
      createMatchState(registry, {
        matchId: 'x',
        seed: 1,
        mode: 'nope',
        players: [{ id: 'p1', name: 'P1' }],
      }),
    ).toThrow(/Unknown game mode/);
  });

  it('replays the same deal for the same seed without a custom deck', () => {
    const pack: RulePack = {
      id: 'seeded-pack',
      version: '1.0.0',
      nameCn: 'seeded',
      defaultPolicy: TEST_POLICY,
      cards: [],
      generals: [],
      modes: [makeDealMode(0)],
      interactions: [],
      buildDeck: () => Array.from({ length: 10 }, (_, i) => makeCardInstance(`d-${i}`, 'red_basic')),
    };
    const registry = composeRulePacks([pack]);
    const options = {
      matchId: 'seed',
      seed: 777,
      mode: 'uno',
      players: [
        { id: 'p1', name: 'P1' },
        { id: 'p2', name: 'P2' },
      ],
    };

    const first = createMatchState(registry, options);
    const second = createMatchState(registry, options);
    expect(first.deck.map((c) => c.uid)).toEqual(second.deck.map((c) => c.uid));
  });
});

describe('turn lifecycle', () => {
  it('plays a card, discards it and advances the turn', () => {
    const registry = buildRegistry();
    const state = createGame(registry);
    const cardUid = state.players[0]!.hand[0]!.uid;

    const result = dispatchAction(state, registry, { type: 'PLAY_CARD', playerId: 'p1', cardUid });

    expect(result.ok).toBe(true);
    expect(state.players[0]!.hand).toHaveLength(3); // original state untouched
    expect(result.state.players[0]!.hand).toHaveLength(2);
    expect(result.state.discardPile.map((card) => card.uid)).toContain(cardUid);
    expect(result.state.currentPlayerId).toBe('p2');
    expect(result.state.turnNumber).toBe(1);
    expect(result.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(result.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('draws one card and passes the turn', () => {
    const registry = buildRegistry();
    const state = createGame(registry);

    const result = dispatchAction(state, registry, { type: 'DRAW_CARD', playerId: 'p1' });

    expect(result.ok).toBe(true);
    expect(result.state.players[0]!.hand).toHaveLength(4);
    expect(result.state.deck).toHaveLength(20);
    expect(result.state.pendingPrompt?.playerId).toBe('p2');
    expect(result.state.turnNumber).toBe(1);
  });

  it('rejects an action for the wrong player and keeps the input state intact', () => {
    const registry = buildRegistry();
    const state = createGame(registry);
    const cardUid = state.players[0]!.hand[0]!.uid;

    const result = dispatchAction(state, registry, { type: 'PLAY_CARD', playerId: 'p2', cardUid });

    expect(result.ok).toBe(false);
    expect(result.state).toBe(state);
    expect(result.newLogs).toEqual([]);
    expect(state.pendingPrompt?.playerId).toBe('p1');
  });

  it('rejects a prompt id mismatch', () => {
    const registry = buildRegistry();
    const state = createGame(registry);
    const cardUid = state.players[0]!.hand[0]!.uid;

    const result = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid,
      promptId: 'pm_wrong',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Prompt id mismatch/);
  });

  it('uses a deterministic log clock derived from turn number and sequence', () => {
    const registry = buildRegistry();
    const state = createGame(registry);
    const helpers = createEngineHelpers(state, registry);

    helpers.addLog({ type: 'system', text: 'first' });
    helpers.addLog({ type: 'system', text: 'second' });

    expect(state.logs.map((entry) => [entry.seq, entry.timestamp])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Wushuang
// ---------------------------------------------------------------------------

describe('wushuang interactions', () => {
  it('catches an undeclared vulnerable player and forces the 2-card penalty', () => {
    const registry = buildRegistry({ dealCount: 1 });
    const state = createGame(registry);
    for (const player of state.players) syncPlayerWushuangFlags(state, registry, player.id);
    expect(state.players[0]!.wushuangVulnerable).toBe(true);

    clearPrompt(state);
    const result = dispatchAction(state, registry, {
      type: 'CATCH_WUSHUANG',
      playerId: 'p2',
      targetId: 'p1',
    });

    expect(result.ok).toBe(true);
    expect(result.state.players[0]!.hand).toHaveLength(3);
    expect(result.state.players[0]!.wushuangVulnerable).toBe(false);
    expect(result.state.winner).toBeNull();
  });

  it('does not let a missed-wushuang last card win and draws 2 instead', () => {
    const registry = buildRegistry({ dealCount: 1 });
    const state = createGame(registry);
    for (const player of state.players) syncPlayerWushuangFlags(state, registry, player.id);
    const cardUid = state.players[0]!.hand[0]!.uid;

    const result = dispatchAction(state, registry, { type: 'PLAY_CARD', playerId: 'p1', cardUid });

    expect(result.ok).toBe(true);
    expect(result.state.players[0]!.hand).toHaveLength(2);
    expect(result.state.winner).toBeNull();
    expect(result.state.phase).toBe('playing');
  });
});

// ---------------------------------------------------------------------------
// Challenge / duel
// ---------------------------------------------------------------------------

describe('challenge resolution', () => {
  it('alternates duel responders, accumulates exchanges and advances from the victim next seat', () => {
    const registry = buildRegistry();
    const state = createGame(registry);
    const p1 = state.players[0]!;
    const p2 = state.players[1]!;
    const p3 = state.players[2]!;

    p1.hand[0] = makeCardInstance('p1-shan', 'shan');
    p2.hand[0] = makeCardInstance('p2-shan', 'shan');

    state.challenge = {
      active: true,
      kind: 'duel',
      penalty: 1,
      sourcePlayerId: 'p1',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
      duelParticipants: ['p1', 'p2'],
      duelResponderId: 'p2',
    };

    clearPrompt(state);
    const helpers = createEngineHelpers(state, registry);
    helpers.pushEvent({ type: 'CHALLENGE_STEP', responderId: 'p2' });
    drainStack(state, registry);

    expect(state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(state.pendingPrompt?.playerId).toBe('p2');
    if (state.pendingPrompt?.kind === 'RESPOND_CHALLENGE') {
      expect(state.pendingPrompt.playableCardUids).toContain('p2-shan');
    }

    const first = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: 'p2-shan',
      asSlug: 'shan',
    });
    expect(first.ok).toBe(true);
    expect(first.state.challenge?.duelResponderId).toBe('p1');
    expect(first.state.pendingPrompt?.playerId).toBe('p1');

    const second = dispatchAction(first.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: 'p1-shan',
      asSlug: 'shan',
    });
    expect(second.ok).toBe(true);
    expect(second.state.challenge?.duelResponderId).toBe('p2');
    expect(second.state.pendingPrompt?.playerId).toBe('p2');

    const promptId = second.state.pendingPrompt?.id;
    const third = dispatchAction(second.state, registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: promptId ?? 'missing',
    });

    expect(third.ok).toBe(true);
    expect(third.state.challenge).toBeNull();
    expect(third.state.players[1]!.hand).toHaveLength(3); // played one (2 left) + 1 penalty
    expect(third.state.currentPlayerId).toBe(p3.id);
    expect(third.state.turnNumber).toBe(1);
    expect(third.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(third.state.pendingPrompt?.playerId).toBe(p3.id);
  });
});

// ---------------------------------------------------------------------------
// Serialization & safety
// ---------------------------------------------------------------------------

describe('determinism and safety', () => {
  it('produces identical results after a JSON round-trip of a suspended state', () => {
    const registry = buildRegistry();
    const state = createGame(registry);
    const restored = JSON.parse(JSON.stringify(state)) as EngineState;
    const cardUid = state.players[0]!.hand[0]!.uid;

    expect(restored.pendingPrompt?.kind).toBe('TURN_ACTION');

    const originalResult = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid,
    });
    const restoredResult = dispatchAction(restored, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid,
    });

    expect(originalResult.ok).toBe(true);
    expect(restoredResult.ok).toBe(true);
    expect(JSON.stringify(restoredResult.state)).toBe(JSON.stringify(originalResult.state));
  });

  it('trips the stack-overflow breaker when a hook keeps pushing events', () => {
    const loopHook: EventHook = {
      id: 'test:loop',
      sourceId: 'test',
      phase: 'BEFORE',
      eventTypes: ['PLAY_CARD'],
      priority: 0,
      when: () => true,
      run(state, frame, helpers) {
        const event = frame.event;
        if (event.type !== 'PLAY_CARD') return;
        helpers.pushEvent({
          type: 'PLAY_CARD',
          playerId: event.playerId,
          cardUids: [],
          cards: [],
          asSlug: 'red_basic',
        });
      },
    };

    const registry = buildRegistry({ extraHooks: [loopHook] });
    const state = createGame(registry);
    clearPrompt(state);

    const helpers = createEngineHelpers(state, registry);
    helpers.pushEvent({
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUids: [],
      cards: [],
      asSlug: 'red_basic',
    });

    expect(MAX_STACK_STEPS).toBe(256);
    expect(() => drainStack(state, registry, 40)).toThrow('Resolution stack overflow');
  });

  it('requires drawing 1 card when ending a turn without responding, unless allowFreePass is set', () => {
    const registry = buildRegistry();
    const state = createGame(registry);
    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    if (state.pendingPrompt?.kind !== 'TURN_ACTION') throw new Error('expected TURN_ACTION');

    // Fresh turn cannot pass for free; must respond or draw 1 card
    expect(state.pendingPrompt.canPass).toBe(false);
    expect(state.pendingPrompt.canDraw).toBe(true);

    const p1HandBefore = state.players[0]!.hand.length;
    const passed = dispatchAction(state, registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: state.pendingPrompt.id,
    });
    expect(passed.ok).toBe(true);
    expect(passed.state.players[0]!.hand.length).toBe(p1HandBefore + 1);
    expect(passed.state.currentPlayerId).toBe('p2');

    // When a special effect sets allowFreePass = true, PASS ends turn without drawing
    const p2HandBefore = passed.state.players[1]!.hand.length;
    passed.state.turnState.custom.allowFreePass = true;
    const freePassed = dispatchAction(passed.state, registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: passed.state.pendingPrompt!.id,
    });
    expect(freePassed.ok).toBe(true);
    expect(freePassed.state.players[1]!.hand.length).toBe(p2HandBefore);
  });
});
