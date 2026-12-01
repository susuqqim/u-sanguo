import { describe, expect, it } from 'vitest';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  type EngineRegistry,
  type EngineState,
  type ResolutionFrame,
} from '@u3k/engine';
import type { RulePack } from '@u3k/engine';

import { BASE_U3K_RULE_PACK, GENERAL_MAP, createCardInstance } from '../../../../index.js';
import { LUXUN_GENERAL } from '../luxun.js';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** A pack identical to `base-v1` except that Luxun is registered as a general. */
const LUXUN_RULE_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [LUXUN_GENERAL],
};

interface ScenarioOptions {
  /** Player id -> general slug (omit for a plain player). */
  generals?: Record<string, string | undefined>;
  /** Player id -> hand card definition ids. */
  hands: Record<string, string[]>;
  /** Cards remaining on top of the deck, in draw order. */
  deck?: string[];
  baseCard?: string;
}

interface Scenario {
  registry: EngineRegistry;
  state: EngineState;
}

/**
 * Boot a real UNO match with `skipInitialDeal`, inject deterministic hands, then
 * re-open the first player's turn so the TURN_ACTION prompt reflects them.
 */
function buildScenario(opts: ScenarioOptions): Scenario {
  const registry = composeRulePacks([LUXUN_RULE_PACK]);
  const playerIds = Object.keys(opts.hands);

  const baseCard = createCardInstance(opts.baseCard ?? 'wind_sha_red', 'base_card');
  const deck = (opts.deck ?? ['ice_sha_red', 'fire_sha_blue', 'water_sha_green']).map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'luxun_scenario',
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

function handUid(state: EngineState, playerId: string, defId: string): string {
  const card = state.players.find((player) => player.id === playerId)!.hand.find((entry) => entry.defId === defId);
  if (!card) throw new Error(`card ${defId} not in ${playerId}'s hand`);
  return card.uid;
}

// ---------------------------------------------------------------------------
// Plugin contract
// ---------------------------------------------------------------------------

describe('LUXUN_GENERAL plugin contract', () => {
  it('derives its info from GENERAL_MAP and registers both skills', () => {
    expect(LUXUN_GENERAL.info).toBe(GENERAL_MAP['luxun']);
    expect(LUXUN_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'luxun.lianying',
      'luxun.qianxun',
    ]);
    expect(LUXUN_GENERAL.skills.every((skill) => skill.generalSlug === 'luxun')).toBe(true);
  });

  it('wires 连营 as an L4 play-after-draw limit and 谦逊 as a BEFORE cancel hook', () => {
    const registry = composeRulePacks([LUXUN_RULE_PACK]);

    expect(
      registry.ruleModifiers.some(
        (modifier) =>
          modifier.sourceId === 'luxun.lianying' &&
          modifier.layer === 'L4_LIMITS' &&
          typeof modifier.canPlayAfterDraw === 'function',
      ),
    ).toBe(true);

    const qianxunHook = registry.hooks.find((hook) => hook.sourceId === 'luxun.qianxun');
    expect(qianxunHook).toBeDefined();
    expect(qianxunHook?.phase).toBe('BEFORE');
    expect(qianxunHook?.priority).toBe(5);
    expect(qianxunHook?.eventTypes).toEqual(['RESOLVE_TRICK']);
  });
});

// ---------------------------------------------------------------------------
// 连营
// ---------------------------------------------------------------------------

describe('luxun.lianying — 你可以在摸牌后出牌', () => {
  it('keeps the action window open after drawing a playable card', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'luxun', p2: undefined },
      hands: { p1: ['earth_sha_green'], p2: ['water_sha_blue'] },
      deck: ['fire_sha_red', 'ice_sha_blue', 'thunder_sha_green'],
    });

    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(state.pendingPrompt?.playerId).toBe('p1');

    const draw = dispatchAction(state, registry, {
      type: 'DRAW_CARD',
      playerId: 'p1',
      promptId: state.pendingPrompt!.id,
    });
    expect(draw.ok).toBe(true);
    expect(draw.state.turnState.drewCardCount).toBe(1);

    // The drawn red 杀 matches the red base card, and 连营 reopens the window.
    const drawn = draw.state.players[0]!.hand.find((card) => card.uid === 'deck_0_fire_sha_red');
    expect(drawn?.defId).toBe('fire_sha_red');
    expect(drawn?.baseColor).toBe('red');
    expect(draw.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(draw.state.pendingPrompt?.playerId).toBe('p1');
    expect(draw.state.pendingPrompt && 'playableCardUids' in draw.state.pendingPrompt
      ? draw.state.pendingPrompt.playableCardUids
      : [],
    ).toContain(drawn!.uid);

    // Passing from the reopened window ends the turn normally.
    const pass = dispatchAction(draw.state, registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: draw.state.pendingPrompt!.id,
    });
    expect(pass.ok).toBe(true);
    expect(pass.state.currentPlayerId).toBe('p2');
    expect(pass.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(pass.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('without 连营 a draw closes the turn instead of reopening the window', () => {
    const { registry, state } = buildScenario({
      hands: { p1: ['earth_sha_green'], p2: ['water_sha_blue'] },
      deck: ['fire_sha_red', 'ice_sha_blue', 'thunder_sha_green'],
    });

    const draw = dispatchAction(state, registry, {
      type: 'DRAW_CARD',
      playerId: 'p1',
      promptId: state.pendingPrompt!.id,
    });
    expect(draw.ok).toBe(true);
    expect(draw.state.currentPlayerId).toBe('p2');
    expect(draw.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(draw.state.pendingPrompt?.playerId).toBe('p2');
  });
});

// ---------------------------------------------------------------------------
// 谦逊
// ---------------------------------------------------------------------------

describe('luxun.qianxun — 你不受【乐不思蜀】影响', () => {
  it('cancels an incoming 乐不思蜀 so Luxun takes a normal turn', () => {
    const { registry, state } = buildScenario({
      generals: { p1: undefined, p2: 'luxun', p3: undefined },
      hands: {
        p1: ['le_bu_si_shu_red', 'ice_sha_green'],
        p2: ['earth_sha_green'],
        p3: ['water_sha_blue'],
      },
    });

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'le_bu_si_shu_red'),
      promptId: state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);

    // 谦逊 canceled the resolution: the next player is Luxun, not the seat after him.
    expect(played.state.currentPlayerId).toBe('p2');
    expect(played.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(played.state.pendingPrompt?.playerId).toBe('p2');
    expect(
      played.state.logs.some(
        (log) => log.effectSource === 'luxun.qianxun' && log.text.includes('谦逊'),
      ),
    ).toBe(true);
  });

  it('without 谦逊 the same 乐不思蜀 skips the next player', () => {
    const { registry, state } = buildScenario({
      hands: {
        p1: ['le_bu_si_shu_red', 'ice_sha_green'],
        p2: ['earth_sha_green'],
        p3: ['water_sha_blue'],
      },
    });

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'le_bu_si_shu_red'),
      promptId: state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);
    expect(played.state.currentPlayerId).toBe('p3');
    expect(played.state.pendingPrompt?.playerId).toBe('p3');
  });

  it('marks the frame canceled with cancelReason "luxun.qianxun" and only for 乐不思蜀', () => {
    const { registry, state } = buildScenario({
      generals: { p1: undefined, p2: 'luxun' },
      hands: { p1: ['earth_sha_green'], p2: ['water_sha_blue'] },
    });
    const helpers = createEngineHelpers(state, registry);
    const hook = LUXUN_GENERAL.skills.find((skill) => skill.id === 'luxun.qianxun')!.hooks![0]!;

    const trickCard = createCardInstance('le_bu_si_shu_red', 'frame_trick');
    const makeFrame = (trickSlug: string, targetId: string): ResolutionFrame => ({
      frameId: `frame_${trickSlug}_${targetId}`,
      event: {
        id: `ev_${trickSlug}_${targetId}`,
        type: 'RESOLVE_TRICK',
        trickSlug,
        trickCard,
        effectiveTags: [...trickCard.baseTags],
        baseTags: [...trickCard.baseTags],
        sourcePlayerId: 'p1',
        targetId,
      },
      phase: 'BEFORE',
      canceled: false,
      cursor: 0,
      locals: {},
      resolvedTriggerIds: [],
    });

    // 乐不思蜀 aimed at Luxun -> canceled.
    const luxunFrame = makeFrame('le_bu_si_shu', 'p2');
    expect(hook.when(state, luxunFrame, helpers)).toBe(true);
    hook.run(state, luxunFrame, helpers);
    expect(luxunFrame.canceled).toBe(true);
    expect(luxunFrame.cancelReason).toBe('luxun.qianxun');

    // Same trick aimed at a different player -> not cancelled.
    const bystanderFrame = makeFrame('le_bu_si_shu', 'p1');
    expect(hook.when(state, bystanderFrame, helpers)).toBe(false);

    // A different trick aimed at Luxun -> not cancelled.
    const duelFrame = makeFrame('jue_dou', 'p2');
    expect(hook.when(state, duelFrame, helpers)).toBe(false);
  });

  it('does not stop other monochrome tricks: 决斗 still starts a duel against Luxun', () => {
    const { registry, state } = buildScenario({
      generals: { p1: undefined, p2: 'luxun', p3: undefined },
      hands: {
        p1: ['jue_dou_red', 'ice_sha_green'],
        p2: ['earth_sha_green'],
        p3: ['water_sha_blue'],
      },
    });

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'jue_dou_red'),
      targetIds: ['p2'],
      promptId: state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);
    expect(played.state.challenge?.active).toBe(true);
    expect(played.state.challenge?.kind).toBe('duel');
    expect(played.state.challenge?.penalty).toBe(2);
    expect(played.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(played.state.pendingPrompt?.playerId).toBe('p2');
    expect(
      played.state.logs.some((log) => log.effectSource === 'luxun.qianxun'),
    ).toBe(false);
  });
});
