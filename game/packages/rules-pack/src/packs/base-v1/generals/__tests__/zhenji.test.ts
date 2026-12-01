import { describe, expect, it } from 'vitest';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  queryCardView,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, GENERAL_MAP, createCardInstance } from '../../../../index.js';
import { ZHENJI_GENERAL } from '../zhenji.js';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** A pack identical to `base-v1` except that Zhenji is registered as a general. */
const ZHENJI_RULE_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [ZHENJI_GENERAL],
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

function buildScenario(opts: ScenarioOptions): { registry: EngineRegistry; state: EngineState } {
  const registry = composeRulePacks([ZHENJI_RULE_PACK]);
  const playerIds = Object.keys(opts.hands);

  const baseCard = createCardInstance(opts.baseCard ?? 'wind_sha_red', 'base_card');
  const deck = (opts.deck ?? ['ice_sha_red', 'fire_sha_blue', 'water_sha_green']).map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'zhenji_scenario',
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
  const card = state.players.find((player) => player.id === playerId)!.hand.find(
    (entry) => entry.defId === defId,
  );
  if (!card) throw new Error(`card ${defId} not in ${playerId}'s hand`);
  return card.uid;
}

// ---------------------------------------------------------------------------
// Plugin contract
// ---------------------------------------------------------------------------

describe('ZHENJI_GENERAL plugin contract', () => {
  it('derives its info from GENERAL_MAP and registers both skills', () => {
    expect(ZHENJI_GENERAL.info).toBe(GENERAL_MAP['zhenji']);
    expect(ZHENJI_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'zhenji.qingguo',
      'zhenji.luoshen',
    ]);
    expect(ZHENJI_GENERAL.skills.every((skill) => skill.generalSlug === 'zhenji')).toBe(true);
  });

  it('registers 倾国 as an L2 modifier + BEFORE play hook and 洛神 as an active skill', () => {
    const registry = composeRulePacks([ZHENJI_RULE_PACK]);

    const qingguo = registry.skills.get('zhenji.qingguo');
    expect(qingguo?.cardModifiers?.[0]?.layer).toBe('L2_AS_CARD');
    expect(qingguo?.hooks?.[0]?.phase).toBe('BEFORE');

    const luoshen = registry.skills.get('zhenji.luoshen');
    expect(luoshen?.activeSkill?.skillId).toBe('zhenji.luoshen');
    expect(
      registry.hooks.some(
        (hook) => hook.sourceId === 'zhenji.luoshen' && hook.eventTypes.includes('REVEAL_TOP_DECK'),
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 倾国
// ---------------------------------------------------------------------------

describe('zhenji.qingguo — 你的【雷杀】可以当作【闪】', () => {
  it('aliases a 雷杀 view as 闪 only for Zhenji', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'zhenji', p2: undefined },
      hands: { p1: ['ice_sha_yellow'], p2: ['water_sha_blue'] },
    });

    const thunderSha = createCardInstance('thunder_sha_red', 'view_thunder_sha');

    const zhenjiView = queryCardView(state, registry, 'p1', thunderSha);
    expect(zhenjiView.slug).toBe('thunder_sha');
    expect(zhenjiView.asSlugs).toContain('shan');
    expect(zhenjiView.tags).toContain('shan');

    const otherView = queryCardView(state, registry, 'p2', thunderSha);
    expect(otherView.asSlugs).not.toContain('shan');
    expect(otherView.tags).not.toContain('shan');
  });

  it('resolves a 雷杀 as 闪 inside a duel: Zhenji dodges and the duel continues', () => {
    const { registry, state } = buildScenario({
      generals: { p1: undefined, p2: 'zhenji', p3: undefined },
      hands: {
        p1: ['jue_dou_red', 'ice_sha_green'],
        p2: ['thunder_sha_yellow', 'earth_sha_blue'],
        p3: ['water_sha_green'],
      },
    });

    // p1 casts 决斗 on Zhenji.
    const duel = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'jue_dou_red'),
      targetIds: ['p2'],
      promptId: state.pendingPrompt!.id,
    });
    expect(duel.ok).toBe(true);
    expect(duel.state.challenge?.kind).toBe('duel');
    expect(duel.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(duel.state.pendingPrompt?.playerId).toBe('p2');

    // Zhenji answers with 雷杀, which 倾国 turns into 闪.
    const dodge = dispatchAction(duel.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: handUid(duel.state, 'p2', 'thunder_sha_yellow'),
      promptId: duel.state.pendingPrompt!.id,
    });
    expect(dodge.ok).toBe(true);

    // 闪 saved Zhenji and passed the duel response to p1.
    expect(dodge.state.challenge?.active).toBe(true);
    expect(dodge.state.challenge?.duelResponderId).toBe('p1');
    expect(dodge.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(dodge.state.pendingPrompt?.playerId).toBe('p1');

    // It resolved as 闪, so the base card stays 决斗 rather than becoming 雷杀.
    expect(dodge.state.baseCard.card?.defId).toBe('jue_dou_red');
    expect(dodge.state.players[1]!.hand.map((card) => card.defId)).not.toContain('thunder_sha_yellow');
    expect(dodge.state.discardPile.map((card) => card.defId)).toContain('thunder_sha_yellow');
  });

  it('does not rewrite a 雷杀 played outside a challenge', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'zhenji', p2: undefined },
      hands: { p1: ['thunder_sha_red', 'ice_sha_green'], p2: ['water_sha_blue'] },
    });

    const played = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'thunder_sha_red'),
      promptId: state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);

    // Normal-turn 雷杀 keeps its own identity and rebases on its face.
    expect(played.state.challenge).toBeNull();
    expect(played.state.baseCard.card?.defId).toBe('thunder_sha_red');
  });
});

// ---------------------------------------------------------------------------
// 洛神
// ---------------------------------------------------------------------------

describe('zhenji.luoshen — 依次展示牌堆顶牌', () => {
  it('reveals 2 non-matching cards into hand, then plays the 3rd matching card', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'zhenji', p2: undefined },
      hands: { p1: ['ice_sha_yellow'], p2: ['water_sha_blue'] },
      deck: ['water_sha_blue', 'earth_sha_green', 'fire_sha_red'],
      baseCard: 'wind_sha_red',
    });

    const result = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'zhenji.luoshen',
      promptId: state.pendingPrompt!.id,
    });
    expect(result.ok).toBe(true);

    const zhenjiHand = result.state.players[0]!.hand.map((card) => card.defId);
    // The two non-matching reveals are in hand.
    expect(zhenjiHand).toContain('water_sha_blue');
    expect(zhenjiHand).toContain('earth_sha_green');
    // The matching 火杀 was played, not kept.
    expect(zhenjiHand).not.toContain('fire_sha_red');
    expect(result.state.players[0]!.hand).toHaveLength(3);

    // It was treated as a real play: base card updated and card in the discard pile.
    expect(result.state.baseCard.card?.defId).toBe('fire_sha_red');
    expect(result.state.baseCard.effectiveColor).toBe('red');
    expect(result.state.discardPile.map((card) => card.defId)).toContain('fire_sha_red');

    const revealLogs = result.state.logs.filter((log) => log.effectSource === 'zhenji.luoshen');
    expect(revealLogs.filter((log) => log.text.includes('置入手牌'))).toHaveLength(2);
    expect(revealLogs.some((log) => log.text.includes('视为打出'))).toBe(true);

    // The play consumed the turn: it passes on to the next player.
    expect(result.state.currentPlayerId).toBe('p2');
  });

  it('stops after 30 reveals when no top card is playable', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'zhenji', p2: undefined },
      hands: { p1: ['ice_sha_yellow'], p2: ['water_sha_blue'] },
      deck: Array.from({ length: 35 }, () => 'water_sha_blue'),
      baseCard: 'wind_sha_red',
    });

    const result = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'zhenji.luoshen',
      promptId: state.pendingPrompt!.id,
    });
    expect(result.ok).toBe(true);

    // Initial hand 1 + 30 revealed cards, and the safety valve stopped the loop.
    expect(result.state.players[0]!.hand).toHaveLength(31);
    expect(
      result.state.logs.some((log) => log.text.includes('已达展示上限 30 张')),
    ).toBe(true);
    expect(result.state.currentPlayerId).toBe('p2');
  });

  it('only activates during Zhenji\'s clean action window (no play/draw yet)', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'zhenji', p2: undefined },
      hands: { p1: ['ice_sha_yellow'], p2: ['water_sha_blue'] },
      deck: ['fire_sha_red'],
    });

    const helpers = createEngineHelpers(state, registry);
    const active = registry.skills.get('zhenji.luoshen')!.activeSkill!;

    expect(active.canActivate(state, 'p1', helpers)).toBe(true);
    expect(active.canActivate(state, 'p2', helpers)).toBe(false);

    state.turnState.drewCardCount = 1;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.turnState.drewCardCount = 0;

    state.turnState.playedCardCount = 1;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.turnState.playedCardCount = 0;

    state.players[0]!.turnFlags.luoshenUsed = true;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.players[0]!.turnFlags.luoshenUsed = false;

    state.deck = [];
    state.discardPile = [];
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
  });
});
