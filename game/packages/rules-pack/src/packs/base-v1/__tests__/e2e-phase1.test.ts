import { describe, expect, it } from 'vitest';
import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  projectStateForPlayer,
  validateRegistry,
  type EngineState,
} from '@u3k/engine';
import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../index.js';

function makeCustomMatch(
  hands: Record<string, string[]>,
  baseDefId: string,
  deckDefIds: string[] = [
    'wind_sha_red',
    'earth_sha_yellow',
    'fire_sha_blue',
    'water_sha_green',
    'ice_sha_red',
    'thunder_sha_yellow',
    'wind_sha_blue',
    'earth_sha_green',
    'fire_sha_red',
    'water_sha_yellow',
  ],
  policyOverrides?: Partial<typeof BASE_U3K_RULE_PACK.defaultPolicy>,
) {
  const registry = composeRulePacks([BASE_U3K_RULE_PACK], { policyOverrides });
  const playerIds = Object.keys(hands);
  const deck = deckDefIds.map((id, i) => createCardInstance(id, `deck_${i}_${id}`));
  const state = createMatchState(registry, {
    matchId: 'e2e_test',
    seed: 2026,
    mode: 'uno',
    players: playerIds.map((id) => ({ id, name: id })),
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: playerIds[0],
  });

  // Override hands & base card cleanly for deterministic scenario testing
  for (const pid of playerIds) {
    const p = state.players.find((pl) => pl.id === pid)!;
    p.hand = (hands[pid] ?? []).map((id, i) => createCardInstance(id, `${pid}_${i}_${id}`));
    p.wushuangDeclared = false;
    p.wushuangVulnerable = false;
    p.wushuangMissedLastCycle = false;
  }
  const baseCard = createCardInstance(baseDefId, `base_${baseDefId}`);
  state.baseCard = {
    card: baseCard,
    effectiveColor: baseCard.baseColor === 'wild' ? 'red' : baseCard.baseColor,
    matchContent: true,
  };
  // Re-open TURN_ACTION prompt with updated hands
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];
  state.currentPlayerId = playerIds[0]!;
  // Trigger fresh turn start via state re-entry
  const restarted = createMatchState(registry, {
    matchId: 'e2e_test_fresh',
    seed: 2026,
    mode: 'uno',
    players: playerIds.map((id) => ({ id, name: id })),
    customDeck: [
      baseCard,
      ...deck,
    ],
    skipInitialDeal: true,
    startingPlayerId: playerIds[0],
  });
  for (const pid of playerIds) {
    const p = restarted.players.find((pl) => pl.id === pid)!;
    p.hand = (hands[pid] ?? []).map((id, i) => createCardInstance(id, `${pid}_${i}_${id}`));
  }
  // Ensure fresh prompt reflects actual hand
  const synced = JSON.parse(JSON.stringify(restarted)) as EngineState;
  if (synced.pendingPrompt?.kind === 'TURN_ACTION') {
    const p0 = synced.players[0]!;
    synced.pendingPrompt.playableCardUids = p0.hand.map((c) => c.uid);
  }
  return { registry, state: synced };
}

describe('Phase 1 E2E: Real Engine Pipeline + BASE_U3K_RULE_PACK', () => {
  it('validates BASE_U3K_RULE_PACK registry cleanly and boots a real 4-player UNO match', () => {
    const registry = composeRulePacks([BASE_U3K_RULE_PACK]);
    expect(validateRegistry(registry)).toEqual([]);
    expect(registry.cards.size).toBe(20);
    expect(registry.modes.has('uno')).toBe(true);

    const state = createMatchState(registry, {
      matchId: 'uno_real_1',
      seed: 42,
      mode: 'uno',
      players: [
        { id: 'p1', name: '玩家1' },
        { id: 'p2', name: '玩家2' },
        { id: 'p3', name: '玩家3' },
        { id: 'p4', name: '玩家4' },
      ],
    });

    expect(state.phase).toBe('playing');
    expect(state.players.every((p) => p.hand.length === 7)).toBe(true);
    expect(state.baseCard.card).not.toBeNull();
    expect(state.baseCard.effectiveColor).not.toBeNull();
    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(state.pendingPrompt?.playerId).toBe('p1');

    // Anti-cheat projection check
    const viewP2 = projectStateForPlayer(state, 'p2');
    expect(viewP2.players.find((p) => p.id === 'p1')?.visibleHand).toBeUndefined();
    expect(viewP2.players.find((p) => p.id === 'p2')?.visibleHand?.length).toBe(7);
    expect(viewP2.pendingPrompt).toBeNull();
    expect(viewP2.waitingForPlayerId).toBe('p1');
  });

  it('plays real challenge chain: jiu_sha (+2) -> shan (dodge) -> weijisifu (+4) -> shan rejected after weijisifu -> victim draws 6', () => {
    const { registry, state: s0 } = makeCustomMatch(
      {
        p1: ['jiu_sha_red', 'shan_wild', 'fire_sha_red'],
        p2: ['shan_wild', 'water_sha_blue'],
        p3: ['weijisifu_wild', 'earth_sha_green'],
      },
      'wind_sha_red',
    );

    // p1 plays jiu_sha_red -> penalty 2, p2 responds
    const r1 = dispatchAction(s0, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: s0.players[0]!.hand[0]!.uid,
      promptId: s0.pendingPrompt?.id,
    });
    expect(r1.ok).toBe(true);
    expect(r1.state.challenge?.active).toBe(true);
    expect(r1.state.challenge?.penalty).toBe(2);
    expect(r1.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(r1.state.pendingPrompt?.playerId).toBe('p2');

    // p2 dodges with shan -> penalty stays 2, moves to p3
    const r2 = dispatchAction(r1.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: r1.state.players[1]!.hand[0]!.uid,
      promptId: r1.state.pendingPrompt?.id,
    });
    expect(r2.ok).toBe(true);
    expect(r2.state.challenge?.penalty).toBe(2);
    expect(r2.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(r2.state.pendingPrompt?.playerId).toBe('p3');

    // p3 responds with weijisifu_wild -> asks CHOOSE_COLOR
    const r3 = dispatchAction(r2.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p3',
      cardUid: r2.state.players[2]!.hand[0]!.uid,
      promptId: r2.state.pendingPrompt?.id,
    });
    expect(r3.ok).toBe(true);
    expect(r3.state.pendingPrompt?.kind).toBe('CHOOSE_COLOR');
    expect(r3.state.pendingPrompt?.playerId).toBe('p3');

    // Serialize mid-prompt & resume!
    const roundTripped = JSON.parse(JSON.stringify(r3.state)) as EngineState;
    const r4 = dispatchAction(roundTripped, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p3',
      promptId: roundTripped.pendingPrompt!.id,
      color: 'blue',
    });
    expect(r4.ok).toBe(true);
    expect(r4.state.challenge?.penalty).toBe(6);
    expect(r4.state.challenge?.onlyWeijisifuAllowed).toBe(true);
    expect(r4.state.baseCard.effectiveColor).toBe('blue');
    expect(r4.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(r4.state.pendingPrompt?.playerId).toBe('p1');

    // After weijisifu, p1 CANNOT respond with shan (only weijisifu is allowed)!
    if (r4.state.pendingPrompt?.kind === 'RESPOND_CHALLENGE') {
      expect(r4.state.pendingPrompt.playableCardUids).toEqual([]);
    }
    const illegalShan = dispatchAction(r4.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: r4.state.players[0]!.hand[0]!.uid,
      promptId: r4.state.pendingPrompt?.id,
    });
    expect(illegalShan.ok).toBe(false);

    // p1 passes -> draws 6 cards and challenge ends!
    const p1Before = r4.state.players[0]!.hand.length;
    const r5 = dispatchAction(r4.state, registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: r4.state.pendingPrompt!.id,
    });
    expect(r5.ok).toBe(true);
    expect(r5.state.challenge).toBeNull();
    expect(r5.state.players[0]!.hand.length).toBe(p1Before + 6);
  });

  it('duel follows jiusha challenge rules: allows jiu_sha/shan/weijisifu, wuxie cancels weijisifu keeping duel alive, and after weijisifu only weijisifu is allowed', () => {
    const { registry, state: s0 } = makeCustomMatch(
      {
        p1: ['jue_dou_red', 'wuxiekeji_wild', 'shan_wild', 'fire_sha_red'],
        p2: ['shan_wild', 'weijisifu_wild', 'weijisifu_wild', 'water_sha_blue'],
        p3: ['earth_sha_green', 'wind_sha_red'],
      },
      'wind_sha_red',
    );

    // p1 plays jue_dou_red targeting p2 -> enters duel (penalty 2), p2 responds first
    const r1 = dispatchAction(s0, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: s0.players[0]!.hand[0]!.uid,
      targetIds: ['p2'],
      promptId: s0.pendingPrompt?.id,
    });
    expect(r1.ok).toBe(true);
    expect(r1.state.challenge?.kind).toBe('duel');
    expect(r1.state.challenge?.penalty).toBe(2);
    expect(r1.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(r1.state.pendingPrompt?.playerId).toBe('p2');
    // p2 can play shan AND weijisifu in duel!
    if (r1.state.pendingPrompt?.kind === 'RESPOND_CHALLENGE') {
      expect(r1.state.pendingPrompt.playableCardUids).toContain(r1.state.players[1]!.hand[0]!.uid);
      expect(r1.state.pendingPrompt.playableCardUids).toContain(r1.state.players[1]!.hand[1]!.uid);
    }

    // p2 responds with shan -> alternates cleanly to p1 (not bounced back to p2!)
    const r2 = dispatchAction(r1.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: r1.state.players[1]!.hand[0]!.uid,
      promptId: r1.state.pendingPrompt?.id,
    });
    expect(r2.ok).toBe(true);
    expect(r2.state.challenge?.duelResponderId).toBe('p1');
    expect(r2.state.pendingPrompt?.playerId).toBe('p1');

    // p1 responds with shan -> alternates back to p2
    const r3 = dispatchAction(r2.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: r2.state.players[0]!.hand[1]!.uid, // shan_wild
      promptId: r2.state.pendingPrompt?.id,
    });
    expect(r3.ok).toBe(true);
    expect(r3.state.challenge?.duelResponderId).toBe('p2');
    expect(r3.state.pendingPrompt?.playerId).toBe('p2');

    // p2 plays weijisifu -> picks green -> p1 gets RESPOND_WUXIE!
    const r4 = dispatchAction(r3.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: r3.state.players[1]!.hand[0]!.uid, // first weijisifu_wild
      promptId: r3.state.pendingPrompt?.id,
    });
    expect(r4.ok).toBe(true);
    expect(r4.state.pendingPrompt?.kind).toBe('CHOOSE_COLOR');

    const r5 = dispatchAction(r4.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p2',
      promptId: r4.state.pendingPrompt!.id,
      color: 'green',
    });
    expect(r5.ok).toBe(true);
    expect(r5.state.pendingPrompt?.kind).toBe('RESPOND_WUXIE');
    expect(r5.state.pendingPrompt?.playerId).toBe('p1');

    // p1 cancels p2's weijisifu with wuxiekeji -> as if p2 never played it, duel continues on p2!
    const r6 = dispatchAction(r5.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: r5.state.pendingPrompt!.id,
      cardUids: [r5.state.players[0]!.hand[0]!.uid], // wuxiekeji_wild
    });
    expect(r6.ok).toBe(true);
    expect(r6.state.challenge?.active).toBe(true);
    expect(r6.state.challenge?.kind).toBe('duel');
    expect(r6.state.challenge?.penalty).toBe(2); // NOT +4!
    expect(r6.state.challenge?.onlyWeijisifuAllowed).toBe(false); // NOT locked!
    expect(r6.state.challenge?.duelResponderId).toBe('p2'); // STILL p2!
    expect(r6.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(r6.state.pendingPrompt?.playerId).toBe('p2');

    // p2 now plays the second weijisifu (p1 has no more wuxie) -> penalty 6, locked to onlyWeijisifuAllowed, p1 responds
    const r7 = dispatchAction(r6.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: r6.state.players[1]!.hand[0]!.uid, // second weijisifu_wild
      promptId: r6.state.pendingPrompt?.id,
    });
    expect(r7.ok).toBe(true);
    const r8 = dispatchAction(r7.state, registry, {
      type: 'RESPOND_COLOR',
      playerId: 'p2',
      promptId: r7.state.pendingPrompt!.id,
      color: 'yellow',
    });
    expect(r8.ok).toBe(true);
    expect(r8.state.challenge?.penalty).toBe(6);
    expect(r8.state.challenge?.onlyWeijisifuAllowed).toBe(true);
    expect(r8.state.challenge?.duelResponderId).toBe('p1');
    expect(r8.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(r8.state.pendingPrompt?.playerId).toBe('p1');

    // p1 passes -> draws 6 cards, duel ends, next turn starts at p2 (victim's next seat)
    const p1Before = r8.state.players[0]!.hand.length;
    const r9 = dispatchAction(r8.state, registry, {
      type: 'PASS',
      playerId: 'p1',
      promptId: r8.state.pendingPrompt!.id,
    });
    expect(r9.ok).toBe(true);
    expect(r9.state.challenge).toBeNull();
    expect(r9.state.players[0]!.hand.length).toBe(p1Before + 6);
    expect(r9.state.currentPlayerId).toBe('p2');
  });

  it('plays le_bu_si_shu countered by wuxiekeji so next player is NOT skipped', () => {
    const { registry, state: s0 } = makeCustomMatch(
      {
        p1: ['le_bu_si_shu_red', 'fire_sha_red'],
        p2: ['wuxiekeji_wild', 'water_sha_red'],
        p3: ['earth_sha_red', 'wind_sha_red'],
      },
      'wind_sha_red',
    );

    const r1 = dispatchAction(s0, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: s0.players[0]!.hand[0]!.uid,
      promptId: s0.pendingPrompt?.id,
    });
    expect(r1.ok).toBe(true);
    expect(r1.state.pendingPrompt?.kind).toBe('RESPOND_WUXIE');
    expect(r1.state.pendingPrompt?.playerId).toBe('p2');

    const r2 = dispatchAction(r1.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: r1.state.players[1]!.hand[0]!.uid,
      promptId: r1.state.pendingPrompt?.id,
    });
    expect(r2.ok).toBe(true);
    // p2 countered le_bu_si_shu so it should now be p2's turn!
    expect(r2.state.currentPlayerId).toBe('p2');
    expect(r2.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(r2.state.pendingPrompt?.playerId).toBe('p2');
  });

  it('wins UNO when declaring wushuang and playing last matching card', () => {
    const { registry, state: s0 } = makeCustomMatch(
      {
        p1: ['fire_sha_red'],
        p2: ['water_sha_blue', 'earth_sha_green'],
      },
      'wind_sha_red',
    );

    // Declare wushuang first
    const rDecl = dispatchAction(s0, registry, {
      type: 'DECLARE_WUSHUANG',
      playerId: 'p1',
    });
    expect(rDecl.ok).toBe(true);
    expect(rDecl.state.players[0]!.wushuangDeclared).toBe(true);

    // Play last card
    const rWin = dispatchAction(rDecl.state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: rDecl.state.players[0]!.hand[0]!.uid,
      promptId: rDecl.state.pendingPrompt?.id,
    });
    expect(rWin.ok).toBe(true);
    expect(rWin.state.phase).toBe('finished');
    expect(rWin.state.winner?.winnerIds).toEqual(['p1']);
  });
});
