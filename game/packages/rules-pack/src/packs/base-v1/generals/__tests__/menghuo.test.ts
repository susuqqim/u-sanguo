import { describe, expect, it } from 'vitest';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  type EngineRegistry,
  type EngineState,
  type RulePack,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, GENERAL_MAP, createCardInstance } from '../../../../index.js';
import { MENGHUO_GENERAL } from '../menghuo.js';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** A pack identical to `base-v1` except that Menghuo is registered as a general. */
const MENGHUO_RULE_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [MENGHUO_GENERAL],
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
  const registry = composeRulePacks([MENGHUO_RULE_PACK]);
  const playerIds = Object.keys(opts.hands);

  const baseCard = createCardInstance(opts.baseCard ?? 'wind_sha_red', 'base_card');
  const deck = (opts.deck ?? ['ice_sha_red', 'fire_sha_blue', 'water_sha_green']).map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'menghuo_scenario',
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

describe('MENGHUO_GENERAL plugin contract', () => {
  it('derives its info from GENERAL_MAP and registers both skills', () => {
    expect(MENGHUO_GENERAL.info).toBe(GENERAL_MAP['menghuo']);
    expect(MENGHUO_GENERAL.skills.map((skill) => skill.id)).toEqual([
      'menghuo.huoshou',
      'menghuo.zaiqi',
    ]);
    expect(MENGHUO_GENERAL.skills.every((skill) => skill.generalSlug === 'menghuo')).toBe(true);
  });

  it('registers the 祸首 immunity/redirect hooks and the 再起 limited active skill', () => {
    const registry = composeRulePacks([MENGHUO_RULE_PACK]);
    const huoshou = registry.skills.get('menghuo.huoshou');
    const zaiqi = registry.skills.get('menghuo.zaiqi');

    expect(huoshou?.type).toBe('locked');
    expect(huoshou?.hooks?.map((hook) => `${hook.phase}:${hook.eventTypes.join(',')}`)).toEqual([
      'BEFORE:RESOLVE_TRICK',
      'AFTER:PLAY_CARD',
    ]);
    expect(huoshou?.hooks?.find((hook) => hook.phase === 'AFTER')?.priority).toBe(15);

    expect(zaiqi?.type).toBe('limited');
    expect(zaiqi?.activeSkill?.isLimited).toBe(true);
    expect(
      registry.hooks.some(
        (hook) => hook.sourceId === 'menghuo.zaiqi' && hook.eventTypes.includes('REVEAL_TOP_DECK'),
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 祸首
// ---------------------------------------------------------------------------

describe('menghuo.huoshou — 南蛮入侵对你无效，结算后从你开始出牌', () => {
  it('immunizes Menghuo, resolves everyone else, then forces the next turn to Menghuo', () => {
    const { registry, state } = buildScenario({
      generals: { p1: undefined, p2: 'menghuo', p3: undefined, p4: undefined },
      hands: {
        p1: ['nanmanruqin_wild', 'ice_sha_green'],
        p2: ['fire_sha_red'],
        p3: ['water_sha_blue'],
        p4: ['earth_sha_green'],
      },
      deck: ['wind_sha_blue', 'fire_sha_green', 'ice_sha_yellow', 'thunder_sha_blue'],
    });

    const p2HandBefore = state.players[1]!.hand.length;

    // p1 casts 南蛮入侵 and picks red as the base colour.
    const cast = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'nanmanruqin_wild'),
      chosenColor: 'red',
      promptId: state.pendingPrompt!.id,
    });
    expect(cast.ok).toBe(true);

    // Menghuo is skipped entirely: the first prompt goes to p3, not p2.
    expect(cast.state.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    expect(cast.state.pendingPrompt?.playerId).toBe('p3');
    expect(cast.state.players[1]!.hand).toHaveLength(p2HandBefore);
    expect(
      cast.state.logs.some(
        (log) => log.effectSource === 'menghuo.huoshou' && log.text.includes('不受'),
      ),
    ).toBe(true);

    // p3 answers and draws 1.
    const p3Pass = dispatchAction(cast.state, registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: cast.state.pendingPrompt!.id,
    });
    expect(p3Pass.ok).toBe(true);
    expect(p3Pass.state.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    expect(p3Pass.state.pendingPrompt?.playerId).toBe('p4');
    expect(p3Pass.state.players[2]!.hand).toHaveLength(2);

    // p4 answers and draws 1; then the 祸首 AFTER hook forces the next turn.
    const p4Pass = dispatchAction(p3Pass.state, registry, {
      type: 'PASS',
      playerId: 'p4',
      promptId: p3Pass.state.pendingPrompt!.id,
    });
    expect(p4Pass.ok).toBe(true);
    expect(p4Pass.state.players[3]!.hand).toHaveLength(2);
    expect(p4Pass.state.players[1]!.hand).toHaveLength(p2HandBefore);

    // The turn skips p5-nobody: it is Menghuo's turn even though he sits after p1.
    expect(p4Pass.state.currentPlayerId).toBe('p2');
    expect(p4Pass.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(p4Pass.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('leaves 南蛮入侵 unaffected when no Menghuo is on the table', () => {
    const { registry, state } = buildScenario({
      hands: {
        p1: ['nanmanruqin_wild', 'ice_sha_green'],
        p2: ['fire_sha_red'],
        p3: ['water_sha_blue'],
      },
      deck: ['wind_sha_blue', 'fire_sha_green', 'ice_sha_yellow'],
    });

    const cast = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'nanmanruqin_wild'),
      chosenColor: 'red',
      promptId: state.pendingPrompt!.id,
    });
    expect(cast.ok).toBe(true);
    // p2 is just a normal target: he must answer the 南蛮.
    expect(cast.state.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    expect(cast.state.pendingPrompt?.playerId).toBe('p2');
  });
});

// ---------------------------------------------------------------------------
// 再起
// ---------------------------------------------------------------------------

describe('menghuo.zaiqi — 展示牌堆顶一张牌，然后弃置所有同色牌', () => {
  it('discards every same-colour hand card and is limited to one use', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'menghuo', p2: undefined },
      hands: {
        p1: ['fire_sha_red', 'jue_dou_red', 'water_sha_blue'],
        p2: ['ice_sha_green'],
      },
      deck: ['wind_sha_red', 'earth_sha_green'],
      baseCard: 'wind_sha_yellow',
    });

    const result = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'menghuo.zaiqi',
      promptId: state.pendingPrompt!.id,
    });
    expect(result.ok).toBe(true);

    const menghuo = result.state.players[0]!;
    const discardDefIds = result.state.discardPile.map((card) => card.defId);

    // Only the blue card survives; both red hand cards were discarded.
    expect(menghuo.hand.map((card) => card.defId)).toEqual(['water_sha_blue']);
    expect(discardDefIds).toContain('fire_sha_red');
    expect(discardDefIds).toContain('jue_dou_red');
    // The revealed red top card was discarded as well (it never joined the hand).
    expect(discardDefIds).toContain('wind_sha_red');

    expect(menghuo.usedLimitedSkills).toContain('menghuo.zaiqi');
    expect(
      result.state.logs.some(
        (log) => log.effectSource === 'menghuo.zaiqi' && log.text.includes('弃置 2 张'),
      ),
    ).toBe(true);

    // Limited skill: it can never be activated again in this match.
    const helpers = createEngineHelpers(result.state, registry);
    const active = registry.skills.get('menghuo.zaiqi')!.activeSkill!;
    expect(active.canActivate(result.state, 'p1', helpers)).toBe(false);
  });

  it('discards nothing when no hand card matches the revealed colour', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'menghuo', p2: undefined },
      hands: {
        p1: ['fire_sha_red', 'jue_dou_red'],
        p2: ['ice_sha_green'],
      },
      deck: ['water_sha_blue', 'earth_sha_green'],
      baseCard: 'wind_sha_yellow',
    });

    const result = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'menghuo.zaiqi',
      promptId: state.pendingPrompt!.id,
    });
    expect(result.ok).toBe(true);

    // Revealed blue matches no hand card: the red hand is untouched.
    expect(result.state.players[0]!.hand.map((card) => card.defId)).toEqual([
      'fire_sha_red',
      'jue_dou_red',
    ]);
    expect(result.state.players[0]!.usedLimitedSkills).toContain('menghuo.zaiqi');
    expect(
      result.state.logs.some(
        (log) => log.effectSource === 'menghuo.zaiqi' && log.text.includes('弃置'),
      ),
    ).toBe(false);
  });

  it('cannot activate after playing or drawing, outside its turn, or during a duel', () => {
    const { registry, state } = buildScenario({
      generals: { p1: 'menghuo', p2: undefined },
      hands: { p1: ['fire_sha_red'], p2: ['ice_sha_green'] },
      deck: ['water_sha_blue'],
    });

    const helpers = createEngineHelpers(state, registry);
    const active = registry.skills.get('menghuo.zaiqi')!.activeSkill!;

    expect(active.canActivate(state, 'p1', helpers)).toBe(true);
    expect(active.canActivate(state, 'p2', helpers)).toBe(false);

    state.turnState.playedCardCount = 1;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.turnState.playedCardCount = 0;

    state.turnState.drewCardCount = 1;
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
    state.turnState.drewCardCount = 0;

    state.challenge = {
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'p2',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    };
    expect(active.canActivate(state, 'p1', helpers)).toBe(false);
  });
});
