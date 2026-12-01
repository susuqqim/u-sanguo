import { describe, expect, it } from 'vitest';
import type { ChooseCardsPrompt, ChooseTargetPrompt, RulePolicy } from '@u3k/protocol';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  type DistributiveOmit,
  type EngineRegistry,
  type EngineState,
  type GameEvent,
  type RulePack,
  type RulePackOverlay,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, GENERAL_MAP, createCardInstance } from '../../../../index.js';
import { GUOJIA_GENERAL } from '../guojia.js';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** A pack identical to `base-v1` except that Guojia is registered as a general. */
const GUOJIA_RULE_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [GUOJIA_GENERAL],
};

interface ScenarioOptions {
  /** Player id -> general slug (omit for a plain player). */
  generals?: Record<string, string | undefined>;
  /** Player id -> hand card definition ids. */
  hands: Record<string, string[]>;
  /** Cards remaining on top of the deck, in draw order. */
  deck?: string[];
  baseCard?: string;
  policyOverrides?: Partial<RulePolicy>;
  overlay?: RulePackOverlay;
}

function buildScenario(opts: ScenarioOptions): { registry: EngineRegistry; state: EngineState } {
  const registry = composeRulePacks([GUOJIA_RULE_PACK], {
    policyOverrides: opts.policyOverrides,
    overlay: opts.overlay,
  });
  const playerIds = Object.keys(opts.hands);

  const baseCard = createCardInstance(opts.baseCard ?? 'wind_sha_red', 'base_card');
  const deck = (opts.deck ?? ['ice_sha_red', 'fire_sha_blue', 'water_sha_green']).map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'guojia_scenario',
    seed: 20261201,
    mode: 'uno',
    players: playerIds.map((id) => ({ id, name: id, generalSlug: opts.generals?.[id] })),
    customDeck: [baseCard, ...deck],
    skipInitialDeal: true,
    startingPlayerId: playerIds[0]!,
  });

  for (const playerId of playerIds) {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = (opts.hands[playerId] ?? []).map((defId, index) =>
      createCardInstance(defId, `${playerId}_${index}_${defId}`),
    );
  }

  // The setup turn already ran against the empty hands; restart it cleanly.
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent({ type: 'TURN_START', playerId: playerIds[0]! });
  drainStack(state, registry);

  return { registry, state };
}

/** Push a raw engine event from a clean stack and drain it. */
function fireEvent(
  registry: EngineRegistry,
  state: EngineState,
  event: EventPayload,
): EngineState {
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent(event);
  drainStack(state, registry);
  return state;
}

type EventPayload = DistributiveOmit<GameEvent, 'id'>;

function handDefIds(state: EngineState, playerId: string): string[] {
  return state.players.find((player) => player.id === playerId)!.hand.map((card) => card.defId);
}

function handUid(state: EngineState, playerId: string, defId: string): string {
  const card = state.players.find((player) => player.id === playerId)!.hand.find(
    (entry) => entry.defId === defId,
  );
  if (!card) throw new Error(`card ${defId} not in ${playerId}'s hand`);
  return card.uid;
}

// ---------------------------------------------------------------------------
// Plugin contract
// ---------------------------------------------------------------------------

describe('GUOJIA_GENERAL plugin contract', () => {
  it('derives its info from GENERAL_MAP and registers both skills', () => {
    expect(GUOJIA_GENERAL.info).toBe(GENERAL_MAP['guojia']);
    expect(GUOJIA_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'guojia.tiandu',
      'guojia.yiji',
    ]);
    expect(GUOJIA_GENERAL.skills.every((skill) => skill.generalSlug === 'guojia')).toBe(true);
  });

  it('wires 天妒 as an AFTER reveal hook and 遗计 as a limited AFTER draw hook', () => {
    const registry = composeRulePacks([GUOJIA_RULE_PACK]);

    const tianduHook = registry.hooks.find((hook) => hook.sourceId === 'guojia.tiandu');
    expect(tianduHook?.phase).toBe('AFTER');
    expect(tianduHook?.priority).toBe(25);
    expect(tianduHook?.eventTypes).toEqual(['REVEAL_TOP_DECK', 'LIGHTNING_JUDGE']);

    const yijiHook = registry.hooks.find((hook) => hook.sourceId === 'guojia.yiji');
    expect(yijiHook?.phase).toBe('AFTER');
    expect(yijiHook?.priority).toBe(10);
    expect(yijiHook?.eventTypes).toEqual(['DRAW_CARDS']);

    expect(registry.skills.get('guojia.yiji')?.type).toBe('limited');
    expect(registry.continuations.has('skill:guojia.tiandu:discard')).toBe(true);
    expect(registry.continuations.has('skill:guojia.yiji:confirm')).toBe(true);
    expect(registry.continuations.has('skill:guojia.yiji:keep')).toBe(true);
    expect(registry.continuations.has('skill:guojia.yiji:targets')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 天妒
// ---------------------------------------------------------------------------

describe('guojia.tiandu — 展示牌堆顶后弃置一张同色牌', () => {
  it('offers a matching-colour hand card and discards it on choice', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'guojia', p2: undefined },
      hands: { p1: ['fire_sha_red', 'water_sha_blue'], p2: ['ice_sha_green'] },
      deck: ['wind_sha_blue', 'earth_sha_yellow', 'thunder_sha_green'],
    });

    const revealedState = fireEvent(registry, state, {
      type: 'REVEAL_TOP_DECK',
      playerId: 'p1',
      count: 1,
      purpose: 'guanxing',
    });

    expect(revealedState.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    expect(revealedState.pendingPrompt?.playerId).toBe('p1');
    const prompt = revealedState.pendingPrompt as ChooseCardsPrompt;
    expect(prompt.eligibleCardUids).toEqual([handUid(revealedState, 'p1', 'water_sha_blue')]);

    const discarded = dispatchAction(revealedState, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: prompt.id,
      cardUids: [prompt.eligibleCardUids[0]!],
    });
    expect(discarded.ok).toBe(true);

    expect(handDefIds(discarded.state, 'p1')).toEqual(['fire_sha_red']);
    expect(discarded.state.discardPile.map((card) => card.defId)).toContain('water_sha_blue');
    expect(
      discarded.state.logs.some((log) => log.effectSource === 'guojia.tiandu'),
    ).toBe(true);
  });

  it('does not trigger when no hand card shares the revealed colour', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'guojia', p2: undefined },
      hands: { p1: ['fire_sha_red'], p2: ['ice_sha_green'] },
      deck: ['wind_sha_blue', 'earth_sha_yellow'],
    });

    const revealedState = fireEvent(registry, state, {
      type: 'REVEAL_TOP_DECK',
      playerId: 'p1',
      count: 1,
      purpose: 'guanxing',
    });

    expect(revealedState.pendingPrompt?.kind).not.toBe('CHOOSE_CARDS');
    expect(revealedState.logs.some((log) => log.effectSource === 'guojia.tiandu')).toBe(false);
    expect(handDefIds(revealedState, 'p1')).toEqual(['fire_sha_red']);
  });

  it('matches any hand card when the revealed card is wild', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'guojia', p2: undefined },
      hands: { p1: ['fire_sha_red'], p2: ['ice_sha_green'] },
      deck: ['shan_wild', 'earth_sha_yellow'],
    });

    const revealedState = fireEvent(registry, state, {
      type: 'REVEAL_TOP_DECK',
      playerId: 'p1',
      count: 1,
      purpose: 'guanxing',
    });

    const prompt = revealedState.pendingPrompt as ChooseCardsPrompt;
    expect(prompt.kind).toBe('CHOOSE_CARDS');
    expect(prompt.eligibleCardUids).toEqual([handUid(revealedState, 'p1', 'fire_sha_red')]);
  });
});

// ---------------------------------------------------------------------------
// 遗计
// ---------------------------------------------------------------------------

function triggerYijiDraw(registry: EngineRegistry, state: EngineState, count: number): EngineState {
  return fireEvent(registry, state, {
    type: 'DRAW_CARDS',
    playerId: 'p1',
    count,
    cause: 'skill',
  });
}

/** Confirm 遗计, keep the first `keepCount` cards, and hand the rest to p2+p3. */
function runYiji(
  registry: EngineRegistry,
  state: EngineState,
  count: number,
  keepCount: number,
): EngineState {
  const drawn = triggerYijiDraw(registry, state, count);
  expect(drawn.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
  expect(drawn.pendingPrompt?.playerId).toBe('p1');

  const confirmed = dispatchAction(drawn, registry, {
    type: 'RESPOND_YES_NO',
    playerId: 'p1',
    promptId: drawn.pendingPrompt!.id,
    choice: true,
  });
  expect(confirmed.ok).toBe(true);
  expect(confirmed.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');

  const keepPrompt = confirmed.state.pendingPrompt as ChooseCardsPrompt;
  const keptUids = keepPrompt.eligibleCardUids.slice(0, keepCount);
  const kept = dispatchAction(confirmed.state, registry, {
    type: 'RESPOND_CARDS',
    playerId: 'p1',
    promptId: keepPrompt.id,
    cardUids: keptUids,
  });
  expect(kept.ok).toBe(true);
  expect(kept.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

  const targetPrompt = kept.state.pendingPrompt as ChooseTargetPrompt;
  const distributed = dispatchAction(kept.state, registry, {
    type: 'RESPOND_TARGETS',
    playerId: 'p1',
    promptId: targetPrompt.id,
    targetIds: ['p2', 'p3'],
  });
  expect(distributed.ok).toBe(true);
  return distributed.state;
}

describe('guojia.yiji — 摸牌后保留两张，其余均分给两名玩家', () => {
  it('keeps 2 of 4 drawn cards and gives one to each of two targets, once per match', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'guojia', p2: undefined, p3: undefined },
      hands: {
        p1: [],
        p2: ['ice_sha_green'],
        p3: ['earth_sha_yellow'],
      },
      deck: ['fire_sha_red', 'water_sha_blue', 'wind_sha_yellow', 'thunder_sha_green'],
    });

    const resolved = runYiji(registry, state, 4, 2);

    expect(handDefIds(resolved, 'p1')).toEqual(['fire_sha_red', 'water_sha_blue']);
    expect(handDefIds(resolved, 'p2')).toEqual(['ice_sha_green', 'wind_sha_yellow']);
    expect(handDefIds(resolved, 'p3')).toEqual(['earth_sha_yellow', 'thunder_sha_green']);
    expect(resolved.players[0]!.usedLimitedSkills).toContain('guojia.yiji');
    expect(
      resolved.logs.some((log) => log.effectSource === 'guojia.yiji' && log.text.includes('发动')),
    ).toBe(true);

    // A second big draw cannot fire 遗计 again.
    const again = triggerYijiDraw(registry, resolved, 4);
    expect(again.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');
    expect(
      again.logs.filter((log) => log.effectSource === 'guojia.yiji' && log.text.includes('可发动')),
    ).toHaveLength(1);
  });

  it('with balanced_diff_at_most_1 the odd remainder gives the first target the extra card', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'guojia', p2: undefined, p3: undefined },
      hands: { p1: [], p2: [], p3: [] },
      deck: ['fire_sha_red', 'water_sha_blue', 'wind_sha_yellow', 'thunder_sha_green', 'ice_sha_yellow'],
      policyOverrides: { yijiOddSplitPolicy: 'balanced_diff_at_most_1' },
    });

    const resolved = runYiji(registry, state, 5, 2);

    // Kept 2, remainder 3 -> first target 2, second target 1.
    expect(handDefIds(resolved, 'p1')).toEqual(['fire_sha_red', 'water_sha_blue']);
    expect(handDefIds(resolved, 'p2')).toEqual(['wind_sha_yellow', 'thunder_sha_green']);
    expect(handDefIds(resolved, 'p3')).toEqual(['ice_sha_yellow']);
  });

  it('with floor_remainder_kept the odd remainder is kept by Guojia (1 card each)', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'guojia', p2: undefined, p3: undefined },
      hands: { p1: [], p2: [], p3: [] },
      deck: ['fire_sha_red', 'water_sha_blue', 'wind_sha_yellow', 'thunder_sha_green', 'ice_sha_yellow'],
      policyOverrides: { yijiOddSplitPolicy: 'floor_remainder_kept' },
    });

    const resolved = runYiji(registry, state, 5, 2);

    // Kept 2, odd remainder 3 -> Guojia keeps 1 more, remaining 2 split evenly.
    expect(handDefIds(resolved, 'p1')).toEqual(['fire_sha_red', 'water_sha_blue', 'wind_sha_yellow']);
    expect(handDefIds(resolved, 'p2')).toEqual(['thunder_sha_green']);
    expect(handDefIds(resolved, 'p3')).toEqual(['ice_sha_yellow']);
  });

  it('does not trigger when the interaction rule is disabled', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'guojia', p2: undefined, p3: undefined },
      hands: { p1: [], p2: [], p3: [] },
      deck: ['fire_sha_red', 'water_sha_blue', 'wind_sha_yellow', 'thunder_sha_green'],
      overlay: {
        overlayId: 'test:disable-yiji',
        nameCn: '测试：关闭遗计联动',
        interactionOverrides: [
          { id: 'interact:guojia.yiji:replace_draw_distribute', enabled: false },
        ],
      },
    });

    const drawn = triggerYijiDraw(registry, state, 4);
    expect(drawn.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');
    expect(handDefIds(drawn, 'p1')).toHaveLength(4);
    expect(drawn.players[0]!.usedLimitedSkills).not.toContain('guojia.yiji');
  });

  it('requires at least 3 (balanced) / 4 (floor) drawn cards', () => {
    const balanced = buildScenario({
      generals: { p1: 'guojia', p2: undefined, p3: undefined },
      hands: { p1: [], p2: [], p3: [] },
      deck: ['fire_sha_red', 'water_sha_blue'],
      policyOverrides: { yijiOddSplitPolicy: 'balanced_diff_at_most_1' },
    });
    const balancedDraw = triggerYijiDraw(balanced.registry, balanced.state, 2);
    expect(balancedDraw.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');

    const floor = buildScenario({
      generals: { p1: 'guojia', p2: undefined, p3: undefined },
      hands: { p1: [], p2: [], p3: [] },
      deck: ['fire_sha_red', 'water_sha_blue', 'wind_sha_yellow'],
      policyOverrides: { yijiOddSplitPolicy: 'floor_remainder_kept' },
    });
    const floorDraw = triggerYijiDraw(floor.registry, floor.state, 3);
    expect(floorDraw.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');
  });
});
