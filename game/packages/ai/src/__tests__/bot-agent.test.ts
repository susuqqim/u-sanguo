import { describe, expect, it } from 'vitest';

import type {
  CardInstance,
  MaskedStateView,
  PendingPrompt,
  PlayerId,
  PlayerPublicView,
  RulePolicy,
} from '@u3k/protocol';
import { createCardInstance } from '@u3k/rules-pack';

import { chooseBotAction, chooseOutOfTurnBotAction } from '../bot-agent.js';
import { pickBestColor, pickBestTargets, scoreCardToPlay } from '../heuristics.js';

const POLICY: RulePolicy = {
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

function card(defId: string, uid: string): CardInstance {
  return createCardInstance(defId, uid);
}

interface PlayerOpts {
  hand?: CardInstance[];
  handCount?: number;
  seatIndex?: number;
  wushuangDeclared?: boolean;
  wushuangVulnerable?: boolean;
  hasLeftGame?: boolean;
}

function player(id: PlayerId, opts: PlayerOpts = {}): PlayerPublicView {
  const hand = opts.hand;
  const view: PlayerPublicView = {
    id,
    name: id,
    seatIndex: opts.seatIndex ?? 0,
    isBot: true,
    connected: true,
    general: null,
    handCount: opts.handCount ?? hand?.length ?? 0,
    isChained: false,
    isFlipped: false,
    hasLightning: false,
    hasLeftGame: opts.hasLeftGame ?? false,
    wushuangDeclared: opts.wushuangDeclared ?? false,
    wushuangVulnerable: opts.wushuangVulnerable ?? false,
    markers: {},
    usedLimitedSkills: [],
    lostSkills: [],
    identityRevealed: false,
  };
  if (hand) view.visibleHand = hand;
  return view;
}

function makeView(options: {
  viewerId: PlayerId;
  players: PlayerPublicView[];
  pendingPrompt?: PendingPrompt;
}): MaskedStateView {
  return {
    matchId: 'test',
    seed: 1,
    mode: 'uno',
    policy: POLICY,
    phase: 'playing',
    turnNumber: 3,
    direction: 'ccw',
    currentPlayerId: options.viewerId,
    deckCount: 40,
    discardCount: 4,
    topDiscard: null,
    baseCard: { card: null, effectiveColor: 'red', matchContent: true },
    challenge: null,
    viewerId: options.viewerId,
    players: options.players,
    pendingPrompt: options.pendingPrompt ?? null,
    waitingForPlayerId: options.pendingPrompt?.playerId ?? null,
    recentLogs: [],
    winner: null,
  };
}

function turnPrompt(overrides: Partial<Extract<PendingPrompt, { kind: 'TURN_ACTION' }>> = {}) {
  const prompt: Extract<PendingPrompt, { kind: 'TURN_ACTION' }> = {
    id: 'pm_turn',
    kind: 'TURN_ACTION',
    playerId: 'p1',
    title: '回合行动',
    description: '',
    canPass: true,
    playableCardUids: [],
    playableCombos: [],
    activatableSkills: [],
    canDraw: true,
    canDeclareWushuang: false,
    ...overrides,
  };
  return prompt;
}

describe('heuristics', () => {
  it('keeps wuxiekeji and shan below offensive cards', () => {
    const hand = [
      card('wuxiekeji_wild', 'w1'),
      card('shan_wild', 's1'),
      card('jiu_sha_red', 'j1'),
      card('fire_sha_red', 'f1'),
    ];
    const view = makeView({ viewerId: 'p1', players: [player('p1', { hand })] });

    const wuxie = scoreCardToPlay(view, hand[0]!, 'p1');
    const shan = scoreCardToPlay(view, hand[1]!, 'p1');
    const jiuSha = scoreCardToPlay(view, hand[2]!, 'p1');
    const sha = scoreCardToPlay(view, hand[3]!, 'p1');

    expect(wuxie).toBeLessThan(shan);
    expect(shan).toBeLessThan(sha);
    expect(sha).toBeLessThan(jiuSha);
  });

  it('boosts challenge cards when an opponent is close to winning', () => {
    const hand = [card('le_bu_si_shu_red', 'l1'), card('fire_sha_red', 'f1')];
    const calm = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand }), player('p2', { handCount: 5, seatIndex: 1 })],
    });
    const tense = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand }), player('p2', { handCount: 1, seatIndex: 1 })],
    });

    const calmDelta = scoreCardToPlay(calm, hand[0]!, 'p1') - scoreCardToPlay(calm, hand[1]!, 'p1');
    const tenseDelta = scoreCardToPlay(tense, hand[0]!, 'p1') - scoreCardToPlay(tense, hand[1]!, 'p1');
    expect(tenseDelta).toBeGreaterThan(calmDelta);
  });

  it('picks the most-held mono colour', () => {
    const hand = [
      card('fire_sha_red', 'r1'),
      card('water_sha_red', 'r2'),
      card('earth_sha_blue', 'b1'),
    ];
    const view = makeView({ viewerId: 'p1', players: [player('p1', { hand })] });

    expect(pickBestColor(view, 'p1', ['red', 'yellow', 'blue', 'green'])).toBe('red');
    expect(pickBestColor(view, 'p1', ['blue', 'green'])).toBe('blue');
  });

  it('ranks targets by fewest cards and never returns self', () => {
    const view = makeView({
      viewerId: 'p1',
      players: [
        player('p1', { handCount: 2 }),
        player('p2', { handCount: 5, seatIndex: 1 }),
        player('p3', { handCount: 1, seatIndex: 2 }),
        player('p4', { handCount: 3, seatIndex: 3 }),
      ],
    });

    expect(pickBestTargets(view, 'p1', ['p1', 'p2', 'p3', 'p4'], 2)).toEqual(['p3', 'p4']);
    expect(pickBestTargets(view, 'p1', ['p2', 'p3', 'p4'], 0)).toEqual([]);
  });
});

describe('chooseOutOfTurnBotAction', () => {
  it('declares wushuang with a single undeclared card', () => {
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { handCount: 1 }), player('p2', { handCount: 4, seatIndex: 1 })],
    });
    expect(chooseOutOfTurnBotAction(view, 'p1')).toEqual({
      type: 'DECLARE_WUSHUANG',
      playerId: 'p1',
    });
  });

  it('catches a vulnerable opponent on a single card', () => {
    const view = makeView({
      viewerId: 'p1',
      players: [
        player('p1', { handCount: 3 }),
        player('p2', { handCount: 1, seatIndex: 1, wushuangVulnerable: true }),
      ],
    });
    expect(chooseOutOfTurnBotAction(view, 'p1')).toEqual({
      type: 'CATCH_WUSHUANG',
      playerId: 'p1',
      targetId: 'p2',
    });
  });
});

describe('chooseBotAction prompts', () => {
  it('returns null when the pending prompt belongs to another player', () => {
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { handCount: 3 }), player('p2', { handCount: 4, seatIndex: 1 })],
      pendingPrompt: turnPrompt({ playerId: 'p2', id: 'pm_other' }),
    });
    expect(chooseBotAction(view, 'p1')).toBeNull();
  });

  it('plays the highest-value playable card in TURN_ACTION', () => {
    const hand = [card('tao_red', 't1'), card('jiu_sha_red', 'j1'), card('fire_sha_red', 'f1')];
    const prompt = turnPrompt({ playableCardUids: hand.map((c) => c.uid) });
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand }), player('p2', { handCount: 2, seatIndex: 1 })],
      pendingPrompt: prompt,
    });

    const action = chooseBotAction(view, 'p1');
    expect(action).toEqual({ type: 'PLAY_CARD', playerId: 'p1', cardUid: 'j1', promptId: 'pm_turn' });
  });

  it('draws in TURN_ACTION when no card is playable', () => {
    const hand = [card('tao_red', 't1'), card('fire_sha_red', 'f1')];
    const prompt = turnPrompt({ playableCardUids: [], canDraw: true });
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand }), player('p2', { handCount: 4, seatIndex: 1 })],
      pendingPrompt: prompt,
    });

    expect(chooseBotAction(view, 'p1')).toEqual({
      type: 'DRAW_CARD',
      playerId: 'p1',
      promptId: 'pm_turn',
    });
  });

  it('answers CHOOSE_COLOR with the most-held allowed colour', () => {
    const hand = [
      card('fire_sha_green', 'g1'),
      card('water_sha_green', 'g2'),
      card('earth_sha_blue', 'b1'),
    ];
    const prompt: PendingPrompt = {
      id: 'pm_color',
      kind: 'CHOOSE_COLOR',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: false,
      allowedColors: ['red', 'blue', 'green'],
    };
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand })],
      pendingPrompt: prompt,
    });

    expect(chooseBotAction(view, 'p1')).toEqual({
      type: 'RESPOND_COLOR',
      playerId: 'p1',
      promptId: 'pm_color',
      color: 'green',
    });
  });

  it('answers CHOOSE_TARGET with a legal target count and the lowest hand', () => {
    const prompt: PendingPrompt = {
      id: 'pm_target',
      kind: 'CHOOSE_TARGET',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: false,
      eligiblePlayerIds: ['p2', 'p3', 'p4'],
      minCount: 1,
      maxCount: 1,
    };
    const view = makeView({
      viewerId: 'p1',
      players: [
        player('p1', { handCount: 4 }),
        player('p2', { handCount: 5, seatIndex: 1 }),
        player('p3', { handCount: 2, seatIndex: 2 }),
        player('p4', { handCount: 3, seatIndex: 3 }),
      ],
      pendingPrompt: prompt,
    });

    expect(chooseBotAction(view, 'p1')).toEqual({
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: 'pm_target',
      targetIds: ['p3'],
    });
  });

  it('dumps every eligible same-colour card for tao_discard', () => {
    const prompt: PendingPrompt = {
      id: 'pm_cards',
      kind: 'CHOOSE_CARDS',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: true,
      eligibleCardUids: ['a', 'b', 'c'],
      minCount: 0,
      maxCount: 3,
      purpose: 'tao_discard',
    };
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { handCount: 4 })],
      pendingPrompt: prompt,
    });

    expect(chooseBotAction(view, 'p1')).toEqual({
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: 'pm_cards',
      cardUids: ['a', 'b', 'c'],
    });
  });

  it('plays wuxiekeji only for a trick that still harms the bot', () => {
    const hand = [card('wuxiekeji_wild', 'w1'), card('fire_sha_red', 'f1')];
    const harmful: PendingPrompt = {
      id: 'pm_wuxie',
      kind: 'RESPOND_WUXIE',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: true,
      targetTrickName: '决斗',
      targetPlayerId: 'p1',
      isCurrentlyCanceled: false,
      wuxieCardUids: ['w1'],
    };
    const canceled: PendingPrompt = { ...harmful, id: 'pm_wuxie2', isCurrentlyCanceled: true };
    const players = [player('p1', { hand }), player('p2', { handCount: 4, seatIndex: 1 })];

    const harmfulView = makeView({ viewerId: 'p1', players, pendingPrompt: harmful });
    expect(chooseBotAction(harmfulView, 'p1')).toEqual({
      type: 'RESPOND_CARDS',
      playerId: 'p1',
      promptId: 'pm_wuxie',
      cardUids: ['w1'],
    });

    const canceledView = makeView({ viewerId: 'p1', players, pendingPrompt: canceled });
    expect(chooseBotAction(canceledView, 'p1')).toEqual({
      type: 'PASS',
      playerId: 'p1',
      promptId: 'pm_wuxie2',
    });
  });

  it('answers RESPOND_NANMAN with a sha or passes', () => {
    const hand = [card('earth_sha_green', 's1'), card('tao_red', 't1')];
    const prompt: PendingPrompt = {
      id: 'pm_nanman',
      kind: 'RESPOND_NANMAN',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: true,
      requiredColor: 'green',
      playableShaUids: ['s1'],
      activatableSkills: [],
    };
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand })],
      pendingPrompt: prompt,
    });
    expect(chooseBotAction(view, 'p1')).toEqual({
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: 's1',
      promptId: 'pm_nanman',
    });

    const bare = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand })],
      pendingPrompt: { ...prompt, id: 'pm_nanman2', playableShaUids: [] },
    });
    expect(chooseBotAction(bare, 'p1')).toEqual({
      type: 'PASS',
      playerId: 'p1',
      promptId: 'pm_nanman2',
    });
  });

  it('prefers a playable combo during RESPOND_CHALLENGE', () => {
    const hand = [
      card('jiu_red', 'j1'),
      card('fire_sha_red', 'f1'),
      card('earth_sha_green', 'g1'),
    ];
    const prompt: PendingPrompt = {
      id: 'pm_challenge',
      kind: 'RESPOND_CHALLENGE',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: true,
      penalty: 2,
      playableCardUids: ['j1', 'f1'],
      playableCombos: [
        { comboId: 'jiu_sha:j1:f1', label: '酒杀', cardUids: ['j1', 'f1'], asSlug: 'jiu_sha' },
      ],
      activatableSkills: [],
    };
    const view = makeView({
      viewerId: 'p1',
      players: [player('p1', { hand })],
      pendingPrompt: prompt,
    });

    expect(chooseBotAction(view, 'p1')).toEqual({
      type: 'PLAY_COMBO',
      playerId: 'p1',
      promptId: 'pm_challenge',
      cardUids: ['j1', 'f1'],
      asSlug: 'jiu_sha',
    });
  });

  it('returns legal shapes for yes/no, reorder, substitute and prevent-win prompts', () => {
    const players = [player('p1', { handCount: 3 }), player('p2', { handCount: 4, seatIndex: 1 })];

    const yesNo: PendingPrompt = {
      id: 'pm_yes',
      kind: 'RESPOND_YES_NO',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: false,
      yesLabel: '是',
      noLabel: '否',
    };
    expect(chooseBotAction(makeView({ viewerId: 'p1', players, pendingPrompt: yesNo }), 'p1')).toEqual({
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: 'pm_yes',
      choice: true,
    });

    const reorder: PendingPrompt = {
      id: 'pm_order',
      kind: 'REORDER_CARDS',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: false,
      cards: [
        { uid: 'c1', nameCn: '甲', baseColor: 'red', assetWebp1x: '' },
        { uid: 'c2', nameCn: '乙', baseColor: 'blue', assetWebp1x: '' },
      ],
    };
    expect(chooseBotAction(makeView({ viewerId: 'p1', players, pendingPrompt: reorder }), 'p1')).toEqual({
      type: 'RESPOND_REORDER',
      playerId: 'p1',
      promptId: 'pm_order',
      orderedCardUids: ['c1', 'c2'],
    });

    const substitute: PendingPrompt = {
      id: 'pm_sub',
      kind: 'RESPOND_SUBSTITUTE',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: true,
      requesterId: 'p2',
      skillId: 'liubei.jijiang',
      requestedSlug: 'sha',
      eligibleCardUids: ['c1'],
    };
    expect(chooseBotAction(makeView({ viewerId: 'p1', players, pendingPrompt: substitute }), 'p1')).toEqual({
      type: 'PASS',
      playerId: 'p1',
      promptId: 'pm_sub',
    });

    const prevent: PendingPrompt = {
      id: 'pm_prevent',
      kind: 'RESPOND_PREVENT_WIN',
      playerId: 'p1',
      title: '',
      description: '',
      canPass: true,
      winningPlayerId: 'p2',
      activatableSkills: [{ skillId: 'liubei.rende', name: '仁德', desc: '' }],
      usableCardUids: ['c1', 'c2'],
    };
    expect(chooseBotAction(makeView({ viewerId: 'p1', players, pendingPrompt: prevent }), 'p1')).toEqual({
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      promptId: 'pm_prevent',
      skillId: 'liubei.rende',
      cardUids: ['c1', 'c2'],
    });
  });
});
