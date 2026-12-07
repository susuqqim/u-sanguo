import { describe, expect, it } from 'vitest';

import type { CardInstance, GeneralSlug, RulePolicy } from '@u3k/protocol';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  type EngineRegistry,
  type EngineState,
  type RulePackOverlay,
} from '../index.js';
import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../rules-pack/src/index.js';

interface SeatSpec {
  id: string;
  generalSlug?: GeneralSlug;
  hand: string[];
}

interface ScenarioOptions {
  seats: SeatSpec[];
  baseDefId?: string;
  deckPrefix?: string[];
  policyOverrides?: Partial<RulePolicy>;
  overlay?: RulePackOverlay;
  startingPlayerId?: string;
}

function buildScenario(options: ScenarioOptions): { registry: EngineRegistry; state: EngineState } {
  const registry = composeRulePacks([BASE_U3K_RULE_PACK], {
    policyOverrides: options.policyOverrides,
    overlay: options.overlay,
  });
  const deck: CardInstance[] = [
    createCardInstance(options.baseDefId ?? 'wind_sha_red', 'audit_base'),
    ...(options.deckPrefix ?? []).map((defId, index) =>
      createCardInstance(defId, `audit_top_${index}_${defId}`),
    ),
    ...Array.from({ length: 30 }, (_, index) =>
      createCardInstance(
        ['wind_sha_red', 'ice_sha_blue', 'earth_sha_yellow', 'water_sha_green'][index % 4]!,
        `audit_pad_${index}`,
      ),
    ),
  ];
  const state = createMatchState(registry, {
    matchId: 'engine-audit-regression',
    seed: 20260601,
    mode: 'uno',
    players: options.seats.map((seat) => ({
      id: seat.id,
      name: seat.id,
      isBot: false,
      generalSlug: seat.generalSlug,
    })),
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: options.startingPlayerId ?? options.seats[0]!.id,
  });
  for (const seat of options.seats) {
    const player = state.players.find((entry) => entry.id === seat.id)!;
    player.hand = seat.hand.map((defId, index) =>
      createCardInstance(defId, `${seat.id}_${index}_${defId}`),
    );
  }
  return { registry, state };
}

function playerOf(state: EngineState, id: string) {
  return state.players.find((entry) => entry.id === id)!;
}

function cardUid(state: EngineState, id: string, defId: string): string {
  const card = playerOf(state, id).hand.find((entry) => entry.defId === defId);
  if (!card) throw new Error(`missing ${defId} in ${id} hand`);
  return card.uid;
}

function expectOk(result: ReturnType<typeof dispatchAction>): EngineState {
  if (!result.ok) throw new Error(result.error);
  return result.state;
}

describe('engine audit regression — server-side authority', () => {
  it('rejects non-matching PLAY_CARD and a direct wuxiekeji over a normal base card', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: ['fire_sha_red', 'wuxiekeji_wild'] },
        { id: 'p2', hand: ['ice_sha_blue'] },
      ],
      baseDefId: 'wind_sha_blue',
    });
    const badColor = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: cardUid(state, 'p1', 'fire_sha_red'),
      promptId: state.pendingPrompt!.id,
    });
    expect(badColor.ok).toBe(false);

    const wuxie = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: cardUid(state, 'p1', 'wuxiekeji_wild'),
      asSlug: 'tao',
      promptId: state.pendingPrompt!.id,
    });
    expect(wuxie.ok).toBe(false);
    expect(playerOf(state, 'p1').hand).toHaveLength(2);
  });

  it('rejects spoofed asSlug and arbitrary non-combo PLAY_COMBO pairs', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: ['fire_sha_red', 'ice_sha_blue', 'water_sha_green'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
      baseDefId: 'wind_sha_red',
    });
    const spoofed = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: cardUid(state, 'p1', 'fire_sha_red'),
      asSlug: 'jue_dou',
      promptId: state.pendingPrompt!.id,
    });
    expect(spoofed.ok).toBe(false);

    const combo = dispatchAction(state, registry, {
      type: 'PLAY_COMBO',
      playerId: 'p1',
      cardUids: [cardUid(state, 'p1', 'ice_sha_blue'), cardUid(state, 'p1', 'water_sha_green')],
      asSlug: 'jiu_sha',
      promptId: state.pendingPrompt!.id,
    });
    expect(combo.ok).toBe(false);
    expect(playerOf(state, 'p1').hand).toHaveLength(3);
  });

  it('sets challenge canPass=false while a legal response exists and rejects PASS', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: ['jue_dou_red'] },
        { id: 'p2', hand: ['shan_wild'] },
      ],
      baseDefId: 'wind_sha_red',
    });
    const attacking = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: cardUid(state, 'p1', 'jue_dou_red'),
      targetIds: ['p2'],
      promptId: state.pendingPrompt!.id,
    });
    const attacked = expectOk(attacking);
    expect(attacked.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (attacked.pendingPrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('challenge expected');
    expect(attacked.pendingPrompt.canPass).toBe(false);
    expect(attacked.pendingPrompt.playableCardUids).toContain(cardUid(attacked, 'p2', 'shan_wild'));

    const rejected = dispatchAction(attacked, registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: attacked.pendingPrompt.id,
    });
    expect(rejected.ok).toBe(false);

    const noResponse = buildScenario({
      seats: [
        { id: 'p1', hand: ['jue_dou_red'] },
        { id: 'p2', hand: ['earth_sha_yellow', 'ice_sha_blue'] },
      ],
      baseDefId: 'wind_sha_red',
    });
    const attack2 = expectOk(
      dispatchAction(noResponse.state, noResponse.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: cardUid(noResponse.state, 'p1', 'jue_dou_red'),
        targetIds: ['p2'],
        promptId: noResponse.state.pendingPrompt!.id,
      }),
    );
    expect(attack2.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (attack2.pendingPrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('challenge expected');
    expect(attack2.pendingPrompt.canPass).toBe(true);
    const passed = dispatchAction(attack2, noResponse.registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: attack2.pendingPrompt.id,
    });
    expect(passed.ok).toBe(true);
  });

  it('defers last-card CHECK_WIN until the challenge resolves, and prevents it when the challenger loses', () => {
    const winning = buildScenario({
      seats: [
        { id: 'p1', hand: ['jue_dou_red'] },
        { id: 'p2', hand: ['earth_sha_yellow', 'ice_sha_blue'] },
      ],
      baseDefId: 'wind_sha_red',
    });
    playerOf(winning.state, 'p1').wushuangDeclared = true;
    let state = expectOk(
      dispatchAction(winning.state, winning.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: cardUid(winning.state, 'p1', 'jue_dou_red'),
        targetIds: ['p2'],
        promptId: winning.state.pendingPrompt!.id,
      }),
    );
    expect(state.winner).toBeNull();
    expect(state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(state.logs.some((entry) => entry.text.includes('CHECK_WIN'))).toBe(false);
    state = expectOk(
      dispatchAction(state, winning.registry, {
        type: 'PASS',
        playerId: 'p2',
        promptId: state.pendingPrompt!.id,
      }),
    );
    expect(state.winner?.winnerIds).toEqual(['p1']);

    const prevented = buildScenario({
      seats: [
        { id: 'p1', hand: ['shan_wild'] },
        { id: 'p2', hand: ['jue_dou_red', 'jiu_sha_red'] },
      ],
      baseDefId: 'wind_sha_red',
      startingPlayerId: 'p2',
    });
    let p = expectOk(
      dispatchAction(prevented.state, prevented.registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: cardUid(prevented.state, 'p2', 'jue_dou_red'),
        targetIds: ['p1'],
        promptId: prevented.state.pendingPrompt!.id,
      }),
    );
    expect(playerOf(p, 'p1').hand).toHaveLength(1);
    p = expectOk(
      dispatchAction(p, prevented.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: cardUid(p, 'p1', 'shan_wild'),
        promptId: p.pendingPrompt!.id,
      }),
    );
    expect(playerOf(p, 'p1').hand).toHaveLength(0);
    expect(p.winner).toBeNull();
    // p2 retaliates with 酒杀; p1 has no answer and draws the duel penalty.
    p = expectOk(
      dispatchAction(p, prevented.registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: cardUid(p, 'p2', 'jiu_sha_red'),
        promptId: p.pendingPrompt!.id,
      }),
    );
    p = expectOk(
      dispatchAction(p, prevented.registry, {
        type: 'PASS',
        playerId: 'p1',
        promptId: p.pendingPrompt!.id,
      }),
    );
    expect(p.winner).toBeNull();
    expect(playerOf(p, 'p1').hand.length).toBeGreaterThan(0);
  });

  it('marks a multi-target trick fully canceled only when every target canceled', () => {
    const partial = buildScenario({
      seats: [
        { id: 'p1', hand: ['tie_suo_lian_huan_red'] },
        { id: 'p2', hand: ['wuxiekeji_wild'] },
        { id: 'p3', hand: ['earth_sha_yellow'] },
      ],
      baseDefId: 'wind_sha_red',
    });
    playerOf(partial.state, 'p1').wushuangDeclared = true;
    let s = expectOk(
      dispatchAction(partial.state, partial.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: cardUid(partial.state, 'p1', 'tie_suo_lian_huan_red'),
        targetIds: ['p2', 'p3'],
        promptId: partial.state.pendingPrompt!.id,
      }),
    );
    if (s.pendingPrompt?.kind === 'CHOOSE_TARGET') {
      s = expectOk(
        dispatchAction(s, partial.registry, {
          type: 'RESPOND_TARGETS',
          playerId: s.pendingPrompt.playerId,
          promptId: s.pendingPrompt.id,
          targetIds: ['p2'],
        }),
      );
    }
    expect(s.pendingPrompt?.kind).toBe('RESPOND_WUXIE');
    s = expectOk(
      dispatchAction(s, partial.registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: cardUid(s, 'p2', 'wuxiekeji_wild'),
        promptId: s.pendingPrompt!.id,
      }),
    );
    if (s.pendingPrompt) {
      s = expectOk(
        dispatchAction(s, partial.registry, {
          type: 'PASS',
          playerId: s.pendingPrompt.playerId,
          promptId: s.pendingPrompt.id,
        }),
      );
    }
    expect(playerOf(s, 'p2').isChained).toBe(false);
    expect(playerOf(s, 'p3').isChained).toBe(true);
    expect(s.winner?.winnerIds).toEqual(['p1']);
  });

  it('skips CardViewModifier and PlayRuleModifier when their interactionRuleId is disabled', () => {
    const enabled = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'zhenji', hand: ['thunder_sha_blue'] },
        { id: 'p2', hand: ['ice_sha_blue'] },
      ],
      baseDefId: 'wind_sha_red',
    });
    const enabledCard = enabled.state.players[0]!.hand[0]!;
    const enabledView = createEngineHelpers(enabled.state, enabled.registry).queryCardView(
      'p1',
      enabledCard,
    );
    expect(enabledView.asSlugs).toContain('shan');

    const disabled = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'zhenji', hand: ['thunder_sha_blue'] },
        { id: 'p2', hand: ['ice_sha_blue'] },
      ],
      baseDefId: 'wind_sha_red',
      overlay: {
        overlayId: 'audit:disable-qingguo',
        nameCn: 'audit',
        interactionOverrides: [{ id: 'interact:zhenji.qingguo:thunder_sha_as_shan', enabled: false }],
      },
    });
    const disabledView = createEngineHelpers(disabled.state, disabled.registry).queryCardView(
      'p1',
      disabled.state.players[0]!.hand[0]!,
    );
    expect(disabledView.asSlugs).not.toContain('shan');
  });
});
