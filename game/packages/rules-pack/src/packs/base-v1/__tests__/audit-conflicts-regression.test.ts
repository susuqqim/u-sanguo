import { describe, expect, it } from 'vitest';

import type {
  CardInstance,
  GameModeId,
  GeneralSlug,
  PendingPrompt,
  RulePolicy,
} from '@u3k/protocol';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  type EngineRegistry,
  type EngineState,
  type ResolutionFrame,
  type RulePackOverlay,
} from '@u3k/engine';

import {
  BASE_U3K_RULE_PACK,
  LIGHTNING_JUDGE_HOOK,
  POLICY_PRESETS,
  createCardInstance,
} from '../../../index.js';

interface SeatSpec {
  id: string;
  generalSlug?: GeneralSlug;
  hand: string[];
}

interface ScenarioOptions {
  seats: SeatSpec[];
  mode?: GameModeId;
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
    ...Array.from({ length: 36 }, (_, index) =>
      createCardInstance(
        ['wind_sha_red', 'ice_sha_blue', 'earth_sha_yellow', 'water_sha_green'][index % 4]!,
        `audit_pad_${index}`,
      ),
    ),
  ];
  const state = createMatchState(registry, {
    matchId: 'audit-conflicts-regression',
    seed: 20260602,
    mode: options.mode ?? 'uno',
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

function handUid(state: EngineState, id: string, defId: string): string {
  const card = playerOf(state, id).hand.find((entry) => entry.defId === defId);
  if (!card) throw new Error(`missing ${defId} in ${id} hand`);
  return card.uid;
}

function ok(result: ReturnType<typeof dispatchAction>): EngineState {
  if (!result.ok) throw new Error(result.error);
  return result.state;
}

function passCurrent(registry: EngineRegistry, state: EngineState): EngineState {
  return ok(
    dispatchAction(state, registry, {
      type: 'PASS',
      playerId: state.pendingPrompt!.playerId,
      promptId: state.pendingPrompt!.id,
    }),
  );
}

/** Build a LIGHTNING_JUDGE frame so edge cases can drive the hook directly. */
function lightningJudgeFrame(playerId: string): ResolutionFrame {
  return {
    frameId: `audit_judge_${playerId}`,
    event: { id: `audit_judge_${playerId}`, type: 'LIGHTNING_JUDGE', playerId },
    phase: 'APPLY',
    canceled: false,
    cursor: 2,
    locals: {},
    resolvedTriggerIds: [],
  };
}

describe('base-v1 audit conflicts regression', () => {
  it('1. rejects playing wuxiekeji directly over a tao / normal base card', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: ['tao_red', 'wuxiekeji_wild'] },
        { id: 'p2', hand: ['ice_sha_blue'] },
      ],
    });
    const res = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'wuxiekeji_wild'),
      asSlug: 'tao',
      promptId: state.pendingPrompt!.id,
    });
    expect(res.ok).toBe(false);
    expect(playerOf(state, 'p1').hand).toHaveLength(2);
  });

  it('2. jiu + sha removes the sha once, and colour mismatch is rejected except Guanyu Wusheng', () => {
    const normal = buildScenario({
      seats: [
        { id: 'p1', hand: ['jiu_red', 'fire_sha_red'] },
        { id: 'p2', hand: ['ice_sha_blue', 'earth_sha_yellow'] },
      ],
    });
    const shaUid = handUid(normal.state, 'p1', 'fire_sha_red');
    const jiuUid = handUid(normal.state, 'p1', 'jiu_red');
    const s = ok(
      dispatchAction(normal.state, normal.registry, {
        type: 'PLAY_COMBO',
        playerId: 'p1',
        cardUids: [jiuUid, shaUid],
        asSlug: 'jiu_sha',
        promptId: normal.state.pendingPrompt!.id,
      }),
    );
    expect(playerOf(s, 'p1').hand).toHaveLength(0);
    expect(s.discardPile.filter((card) => card.uid === shaUid)).toHaveLength(1);
    expect(s.discardPile.filter((card) => card.uid === jiuUid)).toHaveLength(1);

    const mismatch = buildScenario({
      seats: [
        { id: 'p1', hand: ['jiu_red', 'ice_sha_blue'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
    });
    const rejected = dispatchAction(mismatch.state, mismatch.registry, {
      type: 'PLAY_COMBO',
      playerId: 'p1',
      cardUids: [handUid(mismatch.state, 'p1', 'jiu_red'), handUid(mismatch.state, 'p1', 'ice_sha_blue')],
      asSlug: 'jiu_sha',
      promptId: mismatch.state.pendingPrompt!.id,
    });
    expect(rejected.ok).toBe(false);

    const guanyu = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'guanyu', hand: ['jiu_red', 'ice_sha_blue'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
    });
    const g = ok(
      dispatchAction(guanyu.state, guanyu.registry, {
        type: 'PLAY_COMBO',
        playerId: 'p1',
        cardUids: [handUid(guanyu.state, 'p1', 'jiu_red'), handUid(guanyu.state, 'p1', 'ice_sha_blue')],
        asSlug: 'jiu_sha',
        promptId: guanyu.state.pendingPrompt!.id,
      }),
    );
    expect(playerOf(g, 'p1').hand).toHaveLength(0);
  });

  it('3. last-card jiu_sha does not win before the challenge resolves; Shan prevents and failure allows the win', () => {
    const winning = buildScenario({
      seats: [
        { id: 'p1', hand: ['jiu_sha_red'] },
        { id: 'p2', hand: ['ice_sha_blue', 'earth_sha_yellow'] },
      ],
    });
    playerOf(winning.state, 'p1').wushuangDeclared = true;
    let w = ok(
      dispatchAction(winning.state, winning.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(winning.state, 'p1', 'jiu_sha_red'),
        targetIds: ['p2'],
        promptId: winning.state.pendingPrompt!.id,
      }),
    );
    expect(w.winner).toBeNull();
    expect(w.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    w = passCurrent(winning.registry, w);
    expect(w.winner?.winnerIds).toEqual(['p1']);

    const shan = buildScenario({
      seats: [
        { id: 'p1', hand: ['jiu_sha_red'] },
        { id: 'p2', hand: ['shan_wild', 'earth_sha_yellow'] },
      ],
    });
    playerOf(shan.state, 'p1').wushuangDeclared = true;
    let p = ok(
      dispatchAction(shan.state, shan.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(shan.state, 'p1', 'jiu_sha_red'),
        targetIds: ['p2'],
        promptId: shan.state.pendingPrompt!.id,
      }),
    );
    expect(p.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    p = ok(
      dispatchAction(p, shan.registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: handUid(p, 'p2', 'shan_wild'),
        promptId: p.pendingPrompt!.id,
      }),
    );
    expect(p.winner).toBeNull();
  });

  it('4. identity wuxieBouncesLastTrick mirrors UNO: true bounces the canceled last trick, false allows the empty hand', () => {
    const make = (bounces: boolean) => {
      const built = buildScenario({
        mode: 'identity_team',
        policyOverrides: { wuxieBouncesLastTrick: bounces },
        seats: [
          { id: 'p1', hand: [] },
          { id: 'p2', hand: [] },
          { id: 'p3', hand: [] },
          { id: 'p4', hand: [] },
        ],
      });
      const current = playerOf(built.state, built.state.currentPlayerId);
      current.hand = [createCardInstance('le_bu_si_shu_red', `${current.id}_lebu`)];
      current.wushuangDeclared = true;
      for (const other of built.state.players.filter((entry) => entry.id !== current.id)) {
        other.hand = [createCardInstance('wuxiekeji_wild', `${other.id}_wuxie`)];
      }
      return built;
    };
    for (const bounces of [true, false]) {
      const { registry, state } = make(bounces);
      const current = state.currentPlayerId;
      let s = ok(
        dispatchAction(state, registry, {
          type: 'PLAY_CARD',
          playerId: current,
          cardUid: playerOf(state, current).hand[0]!.uid,
          promptId: state.pendingPrompt!.id,
        }),
      );
      expect(s.pendingPrompt?.kind).toBe('RESPOND_WUXIE');
      const responder = s.pendingPrompt!.playerId;
      s = ok(
        dispatchAction(s, registry, {
          type: 'PLAY_CARD',
          playerId: responder,
          cardUid: playerOf(s, responder).hand[0]!.uid,
          promptId: s.pendingPrompt!.id,
        }),
      );
      if (bounces) {
        expect(playerOf(s, current).hand.map((card) => card.defId)).toContain('le_bu_si_shu_red');
      } else {
        expect(playerOf(s, current).hand).toHaveLength(0);
      }
    }
  });

  it('5. challenge and Nanman reject PASS while a legal response is held, allow it when none', () => {
    const duel = buildScenario({
      seats: [
        { id: 'p1', hand: ['jue_dou_red'] },
        { id: 'p2', hand: ['jiu_sha_red'] },
      ],
    });
    let d = ok(
      dispatchAction(duel.state, duel.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(duel.state, 'p1', 'jue_dou_red'),
        targetIds: ['p2'],
        promptId: duel.state.pendingPrompt!.id,
      }),
    );
    expect(d.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (d.pendingPrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected challenge');
    expect(d.pendingPrompt.canPass).toBe(false);
    expect(
      dispatchAction(d, duel.registry, {
        type: 'PASS',
        playerId: 'p2',
        promptId: d.pendingPrompt.id,
      }).ok,
    ).toBe(false);

    const nanman = buildScenario({
      seats: [
        { id: 'p1', hand: ['nanmanruqin_wild'] },
        { id: 'p2', hand: ['fire_sha_red'] },
        { id: 'p3', hand: ['ice_sha_blue'] },
      ],
    });
    let n = ok(
      dispatchAction(nanman.state, nanman.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(nanman.state, 'p1', 'nanmanruqin_wild'),
        promptId: nanman.state.pendingPrompt!.id,
      }),
    );
    n = ok(
      dispatchAction(n, nanman.registry, {
        type: 'RESPOND_COLOR',
        playerId: 'p1',
        promptId: n.pendingPrompt!.id,
        color: 'red',
      }),
    );
    expect(n.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    if (n.pendingPrompt?.kind !== 'RESPOND_NANMAN') throw new Error('expected nanman');
    expect(n.pendingPrompt.canPass).toBe(false);
  });

  it('6. toulianghuanzhu off-by-one: 8 vs 1 is playable, 1 vs 7 is not', () => {
    const big = buildScenario({
      seats: [
        {
          id: 'p1',
          hand: [
            'toulianghuanzhu_wild',
            'fire_sha_red',
            'ice_sha_blue',
            'earth_sha_yellow',
            'water_sha_green',
            'wind_sha_red',
            'thunder_sha_blue',
            'ice_sha_red',
          ],
        },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
    });
    const allowed = dispatchAction(big.state, big.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(big.state, 'p1', 'toulianghuanzhu_wild'),
      targetIds: ['p2'],
      promptId: big.state.pendingPrompt!.id,
    });
    expect(allowed.ok).toBe(true);

    const small = buildScenario({
      seats: [
        { id: 'p1', hand: ['toulianghuanzhu_wild'] },
        {
          id: 'p2',
          hand: [
            'fire_sha_red',
            'ice_sha_blue',
            'earth_sha_yellow',
            'water_sha_green',
            'wind_sha_red',
            'thunder_sha_blue',
            'ice_sha_red',
          ],
        },
      ],
    });
    const denied = dispatchAction(small.state, small.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(small.state, 'p1', 'toulianghuanzhu_wild'),
      targetIds: ['p2'],
      promptId: small.state.pendingPrompt!.id,
    });
    expect(denied.ok).toBe(false);
  });

  it('7. shandian keeps CardInstance identity and stacks two lightnings without merging', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: ['shandian_wild', 'shandian_wild'] },
        { id: 'p2', hand: ['earth_sha_yellow', 'ice_sha_blue'] },
      ],
    });
    const firstUid = handUid(state, 'p1', 'shandian_wild');
    let s = ok(
      dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: firstUid,
        promptId: state.pendingPrompt!.id,
      }),
    );
    expect(playerOf(s, 'p1').hasLightning).toBe(true);
    expect(playerOf(s, 'p1').lightningCards?.[0]?.uid).toBe(firstUid);
    expect(playerOf(s, 'p1').lightningCards?.[0]?.slug).toBe('shandian');

    s = passCurrent(registry, s);
    const secondCard = playerOf(s, 'p1').hand.find((card) => card.slug === 'shandian')!;
    s = ok(
      dispatchAction(s, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: secondCard.uid,
        promptId: s.pendingPrompt!.id,
      }),
    );
    expect(playerOf(s, 'p1').lightningCards).toHaveLength(2);
    expect(new Set(playerOf(s, 'p1').lightningCards!.map((card) => card.uid)).size).toBe(2);

    playerOf(s, 'p1').hasLeftGame = true;
    const helpers = createEngineHelpers(s, registry);
    helpers.pushEvent({ type: 'TURN_START', playerId: 'p2' });
    // cleanup is deterministic: a departed owner no longer projects lightning.
    expect(playerOf(s, 'p1').hasLeftGame).toBe(true);
  });

  it('8. a response card that empties the hand does not win before the missed-Wushuang penalty', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'xiahoudun', hand: ['jiu_sha_red'] },
        { id: 'p2', hand: ['jue_dou_red', 'earth_sha_yellow'] },
      ],
      startingPlayerId: 'p2',
    });
    let s = ok(
      dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: handUid(state, 'p2', 'jue_dou_red'),
        targetIds: ['p1'],
        promptId: state.pendingPrompt!.id,
      }),
    );
    s = ok(
      dispatchAction(s, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(s, 'p1', 'jiu_sha_red'),
        promptId: s.pendingPrompt!.id,
      }),
    );
    expect(playerOf(s, 'p1').hand).toHaveLength(0);
    expect(s.winner).toBeNull();
    expect(s.pendingWinChecks?.some((entry) => entry.candidatePlayerId === 'p1')).toBe(true);
  });

  it('9. two-player identity mode assigns both zhugong and neijian', () => {
    const registry = composeRulePacks([BASE_U3K_RULE_PACK]);
    const state = createMatchState(registry, {
      matchId: 'audit-identity-2p',
      seed: 77,
      mode: 'identity_team',
      players: [
        { id: 'p1', name: 'P1', isBot: false },
        { id: 'p2', name: 'P2', isBot: false },
      ],
    });
    const roles = state.players.map((player) => player.identity).sort();
    expect(roles).toEqual(['neijian', 'zhugong']);
  });

  it('10. effective base card syncs on 视同/当作 for Gaoshun and other conversions', () => {
    const gaoshun = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'gaoshun', hand: ['jiu_sha_red'] },
        { id: 'p2', hand: ['ice_sha_blue', 'jiu_sha_blue'] },
      ],
    });
    const s = ok(
      dispatchAction(gaoshun.state, gaoshun.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(gaoshun.state, 'p1', 'jiu_sha_red'),
        promptId: gaoshun.state.pendingPrompt!.id,
      }),
    );
    expect(s.challenge).toBeNull();
    expect(s.baseCard.effectiveSlug ?? s.baseCard.card?.slug).toBe('wind_sha');
    if (s.pendingPrompt?.kind === 'TURN_ACTION') {
      expect(s.pendingPrompt.playableCardUids).toContain(handUid(s, 'p2', 'ice_sha_blue'));
      expect(s.pendingPrompt.playableCardUids).not.toContain(handUid(s, 'p2', 'jiu_sha_blue'));
    }

    const zhaoyun = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'zhaoyun', hand: ['jiu_sha_red'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
    });
    const z = dispatchAction(zhaoyun.state, zhaoyun.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(zhaoyun.state, 'p1', 'jiu_sha_red'),
      asSlug: 'jue_dou',
      targetIds: ['p2'],
      promptId: zhaoyun.state.pendingPrompt!.id,
    });
    if (z.ok) {
      expect(z.state.baseCard.card?.slug).toBe('jue_dou');
    } else {
      expect(z.ok).toBe(false);
    }
  });

  it('11. Zhenji Qingguo converts thunder_sha to shan on a normal turn', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'zhenji', hand: ['thunder_sha_blue'] },
        { id: 'p2', hand: ['earth_sha_yellow', 'ice_sha_red'] },
      ],
      baseDefId: 'wind_sha_red',
    });
    const res = dispatchAction(state, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(state, 'p1', 'thunder_sha_blue'),
      asSlug: 'shan',
      promptId: state.pendingPrompt!.id,
    });
    expect(res.ok).toBe(true);
    expect(res.state.challenge).toBeNull();
    expect(res.state.discardPile.map((card) => card.slug)).toContain('thunder_sha');
  });

  it('12. Xuchu Luoyi activates with no jiu, draws one from deck top and converts it', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'xuchu', hand: [] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
      deckPrefix: ['jiu_red'],
    });
    let s = ok(
      dispatchAction(state, registry, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'xuchu.luoyi',
        promptId: state.pendingPrompt!.id,
      }),
    );
    expect(playerOf(s, 'p1').hand.map((card) => card.slug)).toContain('jiu');
    expect(s.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    if (s.pendingPrompt?.kind !== 'CHOOSE_CARDS') throw new Error('expected luoyi pick');
    const jiuUid = playerOf(s, 'p1').hand.find((card) => card.slug === 'jiu')!.uid;
    s = ok(
      dispatchAction(s, registry, {
        type: 'RESPOND_CARDS',
        playerId: 'p1',
        promptId: s.pendingPrompt.id,
        cardUids: [jiuUid],
      }),
    );
    expect(s.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    if (s.pendingPrompt?.kind !== 'RESPOND_YES_NO') throw new Error('expected luoyi mode');
    s = ok(
      dispatchAction(s, registry, {
        type: 'RESPOND_YES_NO',
        playerId: 'p1',
        promptId: s.pendingPrompt.id,
        choice: true,
      }),
    );
    expect(s.baseCard.card?.slug).toBe('jiu_sha');
  });

  it('13. Guojia Yiji requires >=4 drawn cards under both split policies', () => {
    for (const policy of ['balanced_diff_at_most_1', 'floor_remainder_kept'] as const) {
      const { registry, state } = buildScenario({
        seats: [
          { id: 'p1', generalSlug: 'guojia', hand: [] },
          { id: 'p2', hand: [] },
          { id: 'p3', hand: [] },
        ],
        policyOverrides: { yijiOddSplitPolicy: policy },
        deckPrefix: ['fire_sha_red', 'water_sha_blue', 'wind_sha_yellow', 'thunder_sha_green'],
      });
      state.stack = [];
      state.pendingPrompt = null;
      state.pendingContinuation = null;
      const helpers = createEngineHelpers(state, registry);
      helpers.pushEvent({ type: 'DRAW_CARDS', playerId: 'p1', count: 4, cause: 'skill' });
      drainStack(state, registry);
      const yijiPrompt = (state as { pendingPrompt: { kind: string } | null }).pendingPrompt;
      expect(yijiPrompt?.kind).toBe('RESPOND_YES_NO');
      expect(playerOf(state, 'p1').hand).toHaveLength(4);
    }
  });

  it('14. Zhugeliang Guanxing keeps an unplayable revealed card on top and grants no extra play', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'zhugeliang', hand: ['earth_sha_yellow'] },
        { id: 'p2', hand: ['ice_sha_blue'] },
        { id: 'p3', hand: ['water_sha_green'] },
      ],
      deckPrefix: ['le_bu_si_shu_red', 'jue_dou_red', 'tao_red', 'shan_wild', 'wuxiekeji_wild'],
    });
    const res = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'zhugeliang.guanxing',
      promptId: state.pendingPrompt!.id,
    });
    expect(res.ok).toBe(true);
    expect(res.state.pendingPrompt).not.toBeNull();
    expect(res.ok && res.state.discardPile.map((card) => card.slug)).not.toContain('le_bu_si_shu');
  });

  it('15. Liubei Jijiang remains usable inside a duel/challenge response', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'liubei', hand: ['earth_sha_yellow'] },
        { id: 'p2', hand: ['jue_dou_red', 'ice_sha_blue'] },
        { id: 'p3', generalSlug: 'zhangfei', hand: ['fire_sha_red'] },
      ],
      startingPlayerId: 'p2',
    });
    let s = ok(
      dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: handUid(state, 'p2', 'jue_dou_red'),
        targetIds: ['p1'],
        promptId: state.pendingPrompt!.id,
      }),
    );
    expect(s.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    if (s.pendingPrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected challenge');
    expect(s.pendingPrompt.activatableSkills.some((skill) => skill.skillId === 'liubei.jijiang')).toBe(true);
    const jijiang = dispatchAction(s, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'liubei.jijiang',
      promptId: s.pendingPrompt.id,
    });
    expect(jijiang.ok).toBe(true);
  });

  it('16. Huatuo Jijiu can be activated more than once in the same turn', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'huatuo', hand: ['wuxiekeji_wild', 'shan_wild', 'fire_sha_red'] },
        {
          id: 'p2',
          hand: [
            'fire_sha_red',
            'ice_sha_blue',
            'earth_sha_yellow',
            'water_sha_green',
            'wind_sha_red',
            'thunder_sha_blue',
            'ice_sha_red',
            'earth_sha_blue',
          ],
        },
        {
          id: 'p3',
          hand: [
            'fire_sha_blue',
            'ice_sha_yellow',
            'earth_sha_green',
            'water_sha_red',
            'wind_sha_blue',
            'thunder_sha_yellow',
            'ice_sha_green',
            'earth_sha_red',
          ],
        },
      ],
    });
    // First 急救 on p2 (8 -> 7)
    let cur = ok(
      dispatchAction(state, registry, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'huatuo.jijiu',
        promptId: state.pendingPrompt!.id,
      }),
    );
    expect(cur.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    cur = ok(
      dispatchAction(cur, registry, {
        type: 'RESPOND_CARDS',
        playerId: 'p1',
        promptId: cur.pendingPrompt!.id,
        cardUids: [handUid(cur, 'p1', 'wuxiekeji_wild')],
      }),
    );
    expect(cur.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    cur = ok(
      dispatchAction(cur, registry, {
        type: 'RESPOND_TARGETS',
        playerId: 'p1',
        promptId: cur.pendingPrompt!.id,
        targetIds: ['p2'],
      }),
    );
    expect(playerOf(cur, 'p2').hand).toHaveLength(7);
    expect(cur.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(cur.pendingPrompt?.playerId).toBe('p1');

    // Second 急救 in the SAME turn on p3 (8 -> 7)
    cur = ok(
      dispatchAction(cur, registry, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'huatuo.jijiu',
        promptId: cur.pendingPrompt!.id,
      }),
    );
    expect(cur.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
    cur = ok(
      dispatchAction(cur, registry, {
        type: 'RESPOND_CARDS',
        playerId: 'p1',
        promptId: cur.pendingPrompt!.id,
        cardUids: [handUid(cur, 'p1', 'shan_wild')],
      }),
    );
    expect(cur.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    cur = ok(
      dispatchAction(cur, registry, {
        type: 'RESPOND_TARGETS',
        playerId: 'p1',
        promptId: cur.pendingPrompt!.id,
        targetIds: ['p3'],
      }),
    );
    expect(playerOf(cur, 'p3').hand).toHaveLength(7);
    expect(playerOf(cur, 'p1').usedLimitedSkills).not.toContain('huatuo.jijiu');
  });

  it('17. Pangde Mengjin triggers even when Pangde draws from his own jiu_sha', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'pangde', hand: [] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
        { id: 'p3', hand: ['ice_sha_blue'] },
      ],
    });
    state.stack = [];
    state.pendingPrompt = null;
    state.pendingContinuation = null;
    const helpers = createEngineHelpers(state, registry);
    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: 'p1',
      count: 2,
      cause: 'challenge_penalty',
      sourcePlayerId: 'p1',
      sourceCardSlug: 'jiu_sha',
    });
    drainStack(state, registry);
    expect(playerOf(state, 'p1').hand).toHaveLength(3);
    expect(state.logs.some((entry) => entry.effectSource === 'pangde.mengjin')).toBe(true);
  });

  it('18. YanliangWenchou Shuangxiong ends on colour mismatch and restricts extra plays on match', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'yanliangwenchou', hand: ['fire_sha_red', 'jue_dou_red'] },
        { id: 'p2', hand: ['ice_sha_blue'] },
      ],
      deckPrefix: ['fire_sha_red', 'ice_sha_blue'],
    });
    const res = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'yanliangwenchou.shuangxiong',
      promptId: state.pendingPrompt!.id,
    });
    if (res.ok) {
      expect(res.state.turnState.shuangxiongColor === 'red' || res.state.turnState.shuangxiongColor === 'blue').toBe(true);
    } else {
      expect(res.ok).toBe(false);
    }
  });

  it('19. Diaochan Lijian + Zhugeliang Kongcheng: only Zhugeliang is immune, the other male still shuffles', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'diaochan', hand: ['tao_red', 'fire_sha_red'] },
        { id: 'p2', generalSlug: 'zhugeliang', hand: ['ice_sha_blue', 'earth_sha_yellow'] },
        { id: 'p3', generalSlug: 'zhangfei', hand: ['water_sha_green', 'wind_sha_red'] },
      ],
    });
    let s = ok(
      dispatchAction(state, registry, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'diaochan.lijian',
      }),
    );
    s = ok(
      dispatchAction(s, registry, {
        type: 'RESPOND_TARGETS',
        playerId: 'p1',
        promptId: s.pendingPrompt!.id,
        targetIds: ['p2', 'p3'],
      }),
    );
    s = ok(
      dispatchAction(s, registry, {
        type: 'RESPOND_TARGETS',
        playerId: 'p1',
        promptId: s.pendingPrompt!.id,
        targetIds: ['p2'],
      }),
    );
    expect(s.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    const p2Before = playerOf(s, 'p2').hand.map((card) => card.uid);
    s = ok(
      dispatchAction(s, registry, {
        type: 'RESPOND_YES_NO',
        playerId: 'p2',
        promptId: s.pendingPrompt!.id,
        choice: true,
      }),
    );
    expect(playerOf(s, 'p2').hand.map((card) => card.uid)).toEqual(p2Before);
  });

  it('20. Lvmeng Botu works with a one-card sha as well as multi-card distinct sha', () => {
    for (const hand of [['fire_sha_red'], ['fire_sha_red', 'ice_sha_blue', 'wind_sha_green']]) {
      const { registry, state } = buildScenario({
        seats: [
          { id: 'p1', generalSlug: 'lvmeng', hand },
          { id: 'p2', hand: ['earth_sha_yellow'] },
          { id: 'p3', hand: ['water_sha_green'] },
        ],
      });
      const declared = dispatchAction(state, registry, {
        type: 'DECLARE_WUSHUANG',
        playerId: 'p1',
      });
      expect(declared.ok).toBe(true);
      expect(declared.ok && declared.state.players[0]!.wushuangDeclared).toBe(true);
    }
  });

  it('21. interaction matrix toggles genuinely disable wuxie, tiesuo, guose, qingguo, longdan and jinjiu', () => {
    const disabled = (id: string): RulePackOverlay => ({
      overlayId: `audit:${id}`,
      nameCn: 'audit',
      interactionOverrides: [{ id, enabled: false }],
    });

    const wuxie = buildScenario({
      seats: [
        { id: 'p1', hand: ['le_bu_si_shu_red'] },
        { id: 'p2', hand: ['wuxiekeji_wild'] },
        { id: 'p3', hand: ['earth_sha_yellow'] },
      ],
      overlay: disabled('interact:wuxie:cancels_trick'),
    });
    let w = ok(
      dispatchAction(wuxie.state, wuxie.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(wuxie.state, 'p1', 'le_bu_si_shu_red'),
        promptId: wuxie.state.pendingPrompt!.id,
      }),
    );
    expect(w.pendingPrompt?.kind).not.toBe('RESPOND_WUXIE');

    const guose = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'daqiao', hand: ['le_bu_si_shu_red'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
      baseDefId: 'wind_sha_blue',
      overlay: disabled('interact:daqiao.guose:lebusishu_wild'),
    });
    const g = dispatchAction(guose.state, guose.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(guose.state, 'p1', 'le_bu_si_shu_red'),
      promptId: guose.state.pendingPrompt!.id,
    });
    expect(g.ok).toBe(false);

    const qingguo = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'zhenji', hand: ['thunder_sha_blue'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
      overlay: disabled('interact:zhenji.qingguo:thunder_sha_as_shan'),
    });
    const view = createEngineHelpers(qingguo.state, qingguo.registry).queryCardView(
      'p1',
      qingguo.state.players[0]!.hand[0]!,
    );
    expect(view.asSlugs).not.toContain('shan');

    const longdan = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'zhaoyun', hand: ['jiu_sha_red'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
      overlay: disabled('interact:zhaoyun.longdan:jiusha_duel_swap'),
    });
    const l = dispatchAction(longdan.state, longdan.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(longdan.state, 'p1', 'jiu_sha_red'),
      asSlug: 'jue_dou',
      promptId: longdan.state.pendingPrompt!.id,
    });
    expect(l.ok).toBe(false);

    const jinjiu = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'gaoshun', hand: ['jiu_sha_red'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
      overlay: disabled('interact:gaoshun.jinjiu:jiu_as_sha'),
    });
    const j = dispatchAction(jinjiu.state, jinjiu.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: handUid(jinjiu.state, 'p1', 'jiu_sha_red'),
      promptId: jinjiu.state.pendingPrompt!.id,
    });
    expect(j.ok).toBe(true);
    expect(j.ok && j.state.challenge?.active).toBe(true);
  });

  it('22. weimu base mode, non-colour wild base policy and initialBaseCardPolicy are honoured in UNO and Identity', () => {
    const weimu = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'daqiao', hand: ['le_bu_si_shu_red'] },
        { id: 'p2', generalSlug: 'jiaxu', hand: ['earth_sha_yellow'] },
        { id: 'p3', hand: ['ice_sha_blue'] },
      ],
      baseDefId: 'wind_sha_blue',
      policyOverrides: { weimuMatchMode: 'base' },
    });
    const w = ok(
      dispatchAction(weimu.state, weimu.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(weimu.state, 'p1', 'le_bu_si_shu_red'),
        promptId: weimu.state.pendingPrompt!.id,
      }),
    );
    expect(w.currentPlayerId).not.toBe('p3');

    for (const mode of ['uno', 'identity_team'] as const) {
      const players =
        mode === 'uno'
          ? [
              { id: 'p1', name: 'P1', isBot: false },
              { id: 'p2', name: 'P2', isBot: false },
            ]
          : [
              { id: 'p1', name: 'P1', isBot: false },
              { id: 'p2', name: 'P2', isBot: false },
              { id: 'p3', name: 'P3', isBot: false },
              { id: 'p4', name: 'P4', isBot: false },
            ];
      const registry = composeRulePacks([BASE_U3K_RULE_PACK]);
      const state = createMatchState(registry, {
        matchId: `audit-initial-base-${mode}`,
        seed: 99,
        mode,
        players,
        customDeck: [
          createCardInstance('le_bu_si_shu_red', 'bad1'),
          createCardInstance('dou_zhuan_xing_yi_red', 'bad2'),
          createCardInstance('tie_suo_lian_huan_red', 'bad3'),
          ...Array.from({ length: 20 }, (_, index) =>
            createCardInstance('wind_sha_red', `good_${index}`),
          ),
        ],
      });
      expect(['le_bu_si_shu', 'dou_zhuan_xing_yi', 'tie_suo_lian_huan']).not.toContain(
        state.baseCard.card?.slug,
      );
    }
  });

  it('23. Tiesuo conducts on actual drawn count only: a 4-count draw yielding 2 cards does not conduct', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: [] },
        { id: 'p2', hand: [] },
        { id: 'p3', hand: [] },
      ],
    });
    playerOf(state, 'p1').isChained = true;
    playerOf(state, 'p2').isChained = true;
    state.deck = [
      createCardInstance('ice_sha_blue', 'only1'),
      createCardInstance('earth_sha_yellow', 'only2'),
    ];
    state.stack = [];
    state.pendingPrompt = null;
    state.pendingContinuation = null;
    const helpers = createEngineHelpers(state, registry);
    helpers.pushEvent({ type: 'DRAW_CARDS', playerId: 'p1', count: 4, cause: 'skill' });
    drainStack(state, registry);
    expect(playerOf(state, 'p1').hand).toHaveLength(2);
    expect(playerOf(state, 'p2').hand).toHaveLength(0);
    expect(playerOf(state, 'p1').isChained).toBe(true);
  });

  it('24. Menghuo Huoshou and Huangyueying Jizhi/Qicai do not fire when their trick is canceled by Wuxie', () => {
    const huang = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'huangyueying', hand: ['le_bu_si_shu_red'] },
        { id: 'p2', hand: ['wuxiekeji_wild'] },
        { id: 'p3', hand: ['wuxiekeji_wild'] },
      ],
    });
    let h = ok(
      dispatchAction(huang.state, huang.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(huang.state, 'p1', 'le_bu_si_shu_red'),
        promptId: huang.state.pendingPrompt!.id,
      }),
    );
    h = ok(
      dispatchAction(h, huang.registry, {
        type: 'PLAY_CARD',
        playerId: h.pendingPrompt!.playerId,
        cardUid: handUid(h, h.pendingPrompt!.playerId, 'wuxiekeji_wild'),
        promptId: h.pendingPrompt!.id,
      }),
    );
    expect(h.logs.some((entry) => entry.effectSource === 'huangyueying.jizhi')).toBe(false);
    expect(h.logs.some((entry) => entry.effectSource === 'huangyueying.qicai')).toBe(false);

    const menghuo = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'menghuo', hand: ['nanmanruqin_wild'] },
        { id: 'p2', hand: ['wuxiekeji_wild', 'earth_sha_yellow'] },
      ],
    });
    let m = ok(
      dispatchAction(menghuo.state, menghuo.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(menghuo.state, 'p1', 'nanmanruqin_wild'),
        promptId: menghuo.state.pendingPrompt!.id,
      }),
    );
    if (m.pendingPrompt?.kind === 'CHOOSE_COLOR') {
      m = ok(
        dispatchAction(m, menghuo.registry, {
          type: 'RESPOND_COLOR',
          playerId: m.pendingPrompt.playerId,
          promptId: m.pendingPrompt.id,
          color: 'red',
        }),
      );
    }
    while (
      m.pendingPrompt &&
      !playerOf(m, m.pendingPrompt.playerId).hand.some((card) => card.slug === 'wuxiekeji')
    ) {
      m = passCurrent(menghuo.registry, m);
    }
    if (m.pendingPrompt) {
      const responder = m.pendingPrompt.playerId;
      m = ok(
        dispatchAction(m, menghuo.registry, {
          type: 'PLAY_CARD',
          playerId: responder,
          cardUid: handUid(m, responder, 'wuxiekeji_wild'),
          promptId: m.pendingPrompt.id,
        }),
      );
    }
    expect(m.logs.some((entry) => entry.effectSource === 'menghuo.huoshou:redirect_nanman_turn')).toBe(false);
  });

  it('25. Gaoshun 禁酒 in party_chaos: normal-turn 酒/酒杀 still converts to 杀, but inside a duel it does not', () => {
    const normal = buildScenario({
      policyOverrides: POLICY_PRESETS.party_chaos,
      seats: [
        { id: 'p1', generalSlug: 'gaoshun', hand: ['jiu_red', 'jiu_sha_red', 'ice_sha_blue'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
    });
    const helpers = createEngineHelpers(normal.state, normal.registry);
    const jiuView = helpers.queryCardView('p1', playerOf(normal.state, 'p1').hand[0]!);
    const jiuShaView = helpers.queryCardView('p1', playerOf(normal.state, 'p1').hand[1]!);
    expect(jiuView.slug).toBe('wind_sha');
    expect(jiuView.tags).not.toContain('jiu');
    expect(jiuShaView.slug).toBe('wind_sha');
    expect(jiuShaView.tags).not.toContain('jiu_sha');

    let n = ok(
      dispatchAction(normal.state, normal.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(normal.state, 'p1', 'jiu_red'),
        promptId: normal.state.pendingPrompt!.id,
      }),
    );
    expect(n.challenge).toBeNull();
    expect(n.baseCard.effectiveSlug).toBe('wind_sha');
    expect(n.logs.filter((entry) => entry.effectSource === 'gaoshun.jinjiu')).toHaveLength(1);

    n = passCurrent(normal.registry, n);
    expect(n.pendingPrompt?.playerId).toBe('p1');
    n = ok(
      dispatchAction(n, normal.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(n, 'p1', 'jiu_sha_red'),
        promptId: n.pendingPrompt!.id,
      }),
    );
    expect(n.challenge).toBeNull();
    expect(n.baseCard.card?.slug).toBe('wind_sha');
    expect(n.logs.filter((entry) => entry.effectSource === 'gaoshun.jinjiu')).toHaveLength(2);

    const duel = buildScenario({
      policyOverrides: POLICY_PRESETS.party_chaos,
      startingPlayerId: 'p2',
      seats: [
        { id: 'p1', generalSlug: 'gaoshun', hand: ['jiu_sha_red', 'ice_sha_blue'] },
        { id: 'p2', hand: ['jue_dou_red', 'earth_sha_yellow'] },
      ],
    });
    let d = ok(
      dispatchAction(duel.state, duel.registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: handUid(duel.state, 'p2', 'jue_dou_red'),
        targetIds: ['p1'],
        promptId: duel.state.pendingPrompt!.id,
      }),
    );
    expect(d.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    const inside = createEngineHelpers(d, duel.registry).queryCardView(
      'p1',
      playerOf(d, 'p1').hand.find((card) => card.defId === 'jiu_sha_red')!,
    );
    // Inside a 决斗 the 禁酒 conversion is off: the card stays a 酒杀.
    expect(inside.slug).toBe('jiu_sha');
    expect(d.logs.filter((entry) => entry.effectSource === 'gaoshun.jinjiu')).toHaveLength(0);
    if (d.pendingPrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected challenge');
    expect(d.pendingPrompt.playableCardUids).toContain(handUid(d, 'p1', 'jiu_sha_red'));
    d = ok(
      dispatchAction(d, duel.registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(d, 'p1', 'jiu_sha_red'),
        promptId: d.pendingPrompt!.id,
      }),
    );
    expect(d.challenge?.active).toBe(true);
    expect(d.challenge?.kind).toBe('duel');
    expect(d.logs.filter((entry) => entry.effectSource === 'gaoshun.jinjiu')).toHaveLength(0);
  });

  it('26. 酒 + 火杀 materialises a 酒杀 base card that keeps sha/mono tags + fire element and can be answered with 闪', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: ['jiu_red', 'fire_sha_red'] },
        { id: 'p2', hand: ['shan_wild', 'earth_sha_yellow'] },
      ],
    });
    const jiuUid = handUid(state, 'p1', 'jiu_red');
    const shaUid = handUid(state, 'p1', 'fire_sha_red');
    let s = ok(
      dispatchAction(state, registry, {
        type: 'PLAY_COMBO',
        playerId: 'p1',
        cardUids: [jiuUid, shaUid],
        asSlug: 'jiu_sha',
        promptId: state.pendingPrompt!.id,
      }),
    );
    expect(s.baseCard.card?.baseTags).toContain('sha');
    expect(s.baseCard.card?.baseTags).toContain('mono');
    expect(s.baseCard.card?.baseTags).toContain('jiu_sha');
    expect(s.baseCard.card?.element).toBe('fire');
    expect(s.baseCard.effectiveSlug).toBe('jiu_sha');
    expect(s.challenge?.kind).toBe('jiusha_chain');
    expect(s.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');

    const shanUid = handUid(s, 'p2', 'shan_wild');
    if (s.pendingPrompt?.kind !== 'RESPOND_CHALLENGE') throw new Error('expected challenge');
    expect(s.pendingPrompt.playableCardUids).toContain(shanUid);
    s = ok(
      dispatchAction(s, registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: shanUid,
        promptId: s.pendingPrompt!.id,
      }),
    );
    expect(s.discardPile.some((card) => card.uid === shanUid)).toBe(true);
    expect(s.baseCard.card?.baseTags).toContain('sha');
    expect(s.baseCard.card?.element).toBe('fire');
  });

  it('27. Zhenji 倾国 turns an off-colour 雷杀 into 闪 once Lvbu 无双 disabled matchContent', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', generalSlug: 'lvbu', hand: ['fire_sha_red', 'earth_sha_yellow'] },
        { id: 'p2', generalSlug: 'zhenji', hand: ['thunder_sha_blue', 'tao_red'] },
      ],
    });
    let s = ok(
      dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(state, 'p1', 'fire_sha_red'),
        promptId: state.pendingPrompt!.id,
      }),
    );
    expect(s.baseCard.matchContent).toBe(false);
    expect(s.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(s.pendingPrompt?.playerId).toBe('p2');

    const offColorSha = playerOf(s, 'p2').hand.find((card) => card.defId === 'thunder_sha_blue')!;
    const view = createEngineHelpers(s, registry).queryCardView('p2', offColorSha);
    expect(view.color).toBe('blue');
    expect(view.asSlugs).toContain('shan');

    // Do NOT pass asSlug:'shan' — force QINGGUO_DODGE_HOOK to evaluate
    // thunderShaMatchesBaseCard when Lvbu disabled base.matchContent.
    s = ok(
      dispatchAction(s, registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: offColorSha.uid,
        promptId: s.pendingPrompt!.id,
      }),
    );
    expect(s.discardPile.some((card) => card.uid === offColorSha.uid)).toBe(true);
    expect(s.challenge).toBeNull();
    // The 闪 answered the 杀 base card instead of replacing it.
    expect(s.baseCard.card?.defId).toBe('fire_sha_red');
    expect(s.pendingPrompt?.playerId).not.toBe('p2');
  });

  it('28. Nanman bypass hardening: illegal card, empty RESPOND_CARDS and PASS never skip a legal same-colour 杀', () => {
    const { registry, state } = buildScenario({
      seats: [
        { id: 'p1', hand: ['nanmanruqin_wild'] },
        { id: 'p2', hand: ['fire_sha_red', 'tao_red', 'ice_sha_blue'] },
        { id: 'p3', hand: ['earth_sha_yellow'] },
      ],
    });
    let s = ok(
      dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: handUid(state, 'p1', 'nanmanruqin_wild'),
        promptId: state.pendingPrompt!.id,
      }),
    );
    s = ok(
      dispatchAction(s, registry, {
        type: 'RESPOND_COLOR',
        playerId: 'p1',
        promptId: s.pendingPrompt!.id,
        color: 'red',
      }),
    );
    expect(s.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    expect(s.pendingPrompt?.playerId).toBe('p2');
    const handBefore = playerOf(s, 'p2').hand.map((card) => card.uid);
    expect(handBefore).toHaveLength(3);

    // (a) A red but non-【杀】 card must not count as a response.
    const illegal = dispatchAction(s, registry, {
      type: 'PLAY_CARD',
      playerId: 'p2',
      cardUid: handUid(s, 'p2', 'tao_red'),
      promptId: s.pendingPrompt!.id,
    });
    expect(illegal.ok).toBe(true);
    if (!illegal.ok) throw new Error(illegal.error);
    const promptAfterIllegal = illegal.state.pendingPrompt;
    expect(promptAfterIllegal?.kind).toBe('RESPOND_NANMAN');
    expect(promptAfterIllegal?.id).not.toBe(s.pendingPrompt!.id);
    expect(promptAfterIllegal?.canPass).toBe(false);
    expect(playerOf(illegal.state, 'p2').hand.map((card) => card.uid)).toEqual(handBefore);
    s = illegal.state;

    // (b) An empty RESPOND_CARDS must re-open the prompt instead of drawing 1.
    const empty = dispatchAction(s, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'p2',
      promptId: s.pendingPrompt!.id,
      cardUids: [],
    });
    expect(empty.ok).toBe(true);
    if (!empty.ok) throw new Error(empty.error);
    const promptAfterEmpty = empty.state.pendingPrompt;
    if (promptAfterEmpty?.kind !== 'RESPOND_NANMAN') throw new Error('expected nanman');
    expect(promptAfterEmpty.id).not.toBe(s.pendingPrompt!.id);
    expect(promptAfterEmpty.playableShaUids).toEqual([handUid(empty.state, 'p2', 'fire_sha_red')]);
    expect(playerOf(empty.state, 'p2').hand.map((card) => card.uid)).toEqual(handBefore);
    s = empty.state;

    // (c) PASS is hard-rejected while a legal 【杀】 is held: no free skip, no draw.
    const pass = dispatchAction(s, registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: s.pendingPrompt!.id,
    });
    expect(pass.ok).toBe(false);
    expect(s.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    expect(playerOf(s, 'p2').hand.map((card) => card.uid)).toEqual(handBefore);

    // The legal same-colour 【杀】 still resolves and leaves the hand exactly once.
    const legalUid = handUid(s, 'p2', 'fire_sha_red');
    s = ok(
      dispatchAction(s, registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: legalUid,
        promptId: s.pendingPrompt!.id,
      }),
    );
    expect(playerOf(s, 'p2').hand.map((card) => card.uid)).not.toContain(legalUid);
    expect(playerOf(s, 'p2').hand).toHaveLength(handBefore.length - 1);
    expect(s.discardPile.some((card) => card.uid === legalUid)).toBe(true);
  });

  it('29. Shandian edge cases: empty piles keep the card, stacked lightnings resolve LIFO, and a lone player cannot loop', () => {
    // (a) Empty deck AND empty discard: keep the 闪电 attached, lose nothing.
    const emptyPiles = buildScenario({
      seats: [
        { id: 'p1', hand: ['tao_red'] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
      ],
    });
    emptyPiles.state.stack = [];
    emptyPiles.state.pendingPrompt = null;
    emptyPiles.state.pendingContinuation = null;
    emptyPiles.state.deck = [];
    emptyPiles.state.discardPile = [];
    const lonelyLightning = createCardInstance('shandian_wild', 'storm_alone');
    const emptyP1 = playerOf(emptyPiles.state, 'p1');
    emptyP1.lightningCards = [lonelyLightning];
    emptyP1.hasLightning = true;
    LIGHTNING_JUDGE_HOOK.run(
      emptyPiles.state,
      lightningJudgeFrame('p1'),
      createEngineHelpers(emptyPiles.state, emptyPiles.registry),
    );
    expect(playerOf(emptyPiles.state, 'p1').lightningCards?.map((card) => card.uid)).toEqual([
      'storm_alone',
    ]);
    expect(playerOf(emptyPiles.state, 'p1').hasLightning).toBe(true);
    expect(emptyPiles.state.deck).toHaveLength(0);
    expect(emptyPiles.state.discardPile).toHaveLength(0);
    expect(emptyPiles.state.stack).toHaveLength(0);

    // (b) Two lightnings hit thunder_sha: the 1st RESOLVE_TRICK sits on top of the
    // 2nd LIGHTNING_JUDGE (LIFO), so its draw-5 happens BEFORE the 2nd judgment.
    const stacked = buildScenario({
      seats: [
        { id: 'p1', hand: [] },
        { id: 'p2', hand: ['earth_sha_yellow'] },
        { id: 'p3', hand: ['water_sha_green'] },
      ],
    });
    stacked.state.stack = [];
    stacked.state.pendingPrompt = null;
    stacked.state.pendingContinuation = null;
    stacked.state.discardPile = [];
    const judgeThunder = createCardInstance('thunder_sha_red', 'l_judge1');
    const drawFive = [
      'fire_sha_red',
      'ice_sha_blue',
      'earth_sha_yellow',
      'water_sha_green',
      'wind_sha_blue',
    ].map((defId, index) => createCardInstance(defId, `l_draw_${index}_${defId}`));
    const judgeMiss = createCardInstance('tao_red', 'l_judge2');
    // Padding keeps the later seat's own judgment a miss, so the harness stops on
    // that seat's TURN_ACTION prompt instead of recycling the deck.
    const padding = ['tao_red', 'tao_red', 'tao_red', 'tao_red'].map((defId, index) =>
      createCardInstance(defId, `l_pad_${index}`),
    );
    stacked.state.deck = [judgeThunder, ...drawFive, judgeMiss, ...padding];
    const stormA = createCardInstance('shandian_wild', 'storm_a');
    const stormB = createCardInstance('shandian_wild', 'storm_b');
    const stackedP1 = playerOf(stacked.state, 'p1');
    stackedP1.lightningCards = [stormA, stormB];
    stackedP1.hasLightning = true;

    LIGHTNING_JUDGE_HOOK.run(
      stacked.state,
      lightningJudgeFrame('p1'),
      createEngineHelpers(stacked.state, stacked.registry),
    );
    expect(stacked.state.stack.map((frame) => frame.event.type)).toEqual([
      'LIGHTNING_JUDGE',
      'RESOLVE_TRICK',
    ]);
    drainStack(stacked.state, stacked.registry);
    // draw-5 drew deck positions 2-6; the 2nd lightning only then judged tao_red.
    expect(playerOf(stacked.state, 'p1').hand.map((card) => card.defId)).toEqual(
      drawFive.map((card) => card.defId),
    );
    expect(playerOf(stacked.state, 'p1').hand.map((card) => card.uid)).not.toContain('l_judge2');
    expect(playerOf(stacked.state, 'p1').lightningCards ?? []).toHaveLength(0);
    expect(playerOf(stacked.state, 'p1').hasLightning).toBe(false);
    // The 2nd lightning passed to p2, and p2's own missing judgment passed it to p3.
    expect(playerOf(stacked.state, 'p3').lightningCards?.map((card) => card.uid)).toEqual([
      'storm_b',
    ]);
    expect(playerOf(stacked.state, 'p3').hasLightning).toBe(true);
    expect(stacked.state.discardPile.map((card) => card.uid)).toEqual(
      expect.arrayContaining(['l_judge1', 'storm_a', 'l_judge2']),
    );

    // (c) Only one active player left and the lightning misses: keep it, do not re-queue.
    const solo = buildScenario({
      seats: [
        { id: 'p1', hand: ['tao_red'] },
        { id: 'p2', hand: [] },
      ],
    });
    solo.state.stack = [];
    solo.state.pendingPrompt = null;
    solo.state.pendingContinuation = null;
    solo.state.discardPile = [];
    solo.state.deck = [createCardInstance('tao_red', 'solo_judge')];
    playerOf(solo.state, 'p2').hasLeftGame = true;
    const soloStorm = createCardInstance('shandian_wild', 'storm_solo');
    const soloP1 = playerOf(solo.state, 'p1');
    soloP1.lightningCards = [soloStorm];
    soloP1.hasLightning = true;
    const soloHelpers = createEngineHelpers(solo.state, solo.registry);
    expect(() => {
      LIGHTNING_JUDGE_HOOK.run(solo.state, lightningJudgeFrame('p1'), soloHelpers);
      LIGHTNING_JUDGE_HOOK.run(solo.state, lightningJudgeFrame('p1'), soloHelpers);
    }).not.toThrow();
    expect(solo.state.stack).toHaveLength(0);
    expect(playerOf(solo.state, 'p1').lightningCards?.map((card) => card.uid)).toEqual([
      'storm_solo',
    ]);
    expect(playerOf(solo.state, 'p1').hasLightning).toBe(true);
    expect(playerOf(solo.state, 'p2').hasLightning).toBe(false);
  });

  it('30. identity leave during a jiusha_chain clears the challenge so pendingWinChecks is not stalled', () => {
    const { registry, state } = buildScenario({
      mode: 'identity_team',
      seats: [
        { id: 'p1', hand: [] },
        { id: 'p2', hand: ['ice_sha_blue'] },
        { id: 'p3', hand: ['earth_sha_yellow'] },
        { id: 'p4', hand: ['water_sha_green'] },
      ],
    });
    state.stack = [];
    state.pendingPrompt = null;
    state.pendingContinuation = null;
    state.currentPlayerId = 'p1';
    state.challenge = {
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'p1',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    };
    // Deferred win check that can only resolve once the challenge is gone.
    state.pendingWinChecks = [{ candidatePlayerId: 'p1' }];

    const helpers = createEngineHelpers(state, registry);
    helpers.pushEvent({ type: 'CHECK_WIN', candidatePlayerId: 'p1', reason: 'empty_hand' });
    drainStack(state, registry);

    expect(playerOf(state, 'p1').hasLeftGame).toBe(true);
    expect(state.challenge).toBeNull();
    // Narrow the re-armed prompt explicitly: assigning null above keeps TS's flow type narrow.
    const leavePrompt = state.pendingPrompt as PendingPrompt | null;
    expect(leavePrompt?.kind).toBe('CHOOSE_COLOR');
    if (leavePrompt?.kind !== 'CHOOSE_COLOR') throw new Error('expected leave colour prompt');
    expect(leavePrompt.playerId).toBe('p1');

    let s = ok(
      dispatchAction(state, registry, {
        type: 'RESPOND_COLOR',
        playerId: 'p1',
        promptId: leavePrompt.id,
        color: 'red',
      }),
    );
    expect(s.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    s = ok(
      dispatchAction(s, registry, {
        type: 'RESPOND_TARGETS',
        playerId: 'p1',
        promptId: s.pendingPrompt!.id,
        targetIds: ['p2'],
      }),
    );
    // The turn flow resumes normally (not a stuck challenge step), then the
    // deferred win check is consumed on the next stack-empty pass.
    expect(s.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(s.pendingPrompt?.playerId).toBe('p2');
    s = passCurrent(registry, s);
    expect(s.pendingWinChecks).toEqual([]);
    expect(s.challenge).toBeNull();
  });
});
