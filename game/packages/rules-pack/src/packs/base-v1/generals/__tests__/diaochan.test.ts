import { describe, expect, it } from 'vitest';

import type { ChooseTargetPrompt, RespondYesNoPrompt } from '@u3k/protocol';
import type { RulePack } from '@u3k/engine';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  validateRegistry,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance, GENERAL_MAP } from '../../../../index.js';
import { DIAOCHAN_GENERAL, DIAOCHAN_SKILL_LIJIAN } from '../diaochan.js';

const DIAOCHAN_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [DIAOCHAN_GENERAL],
};

const DECK_FACES = [
  'wind_sha_blue',
  'wind_sha_green',
  'wind_sha_yellow',
  'earth_sha_red',
  'earth_sha_blue',
  'earth_sha_green',
  'ice_sha_red',
  'ice_sha_blue',
  'fire_sha_red',
  'fire_sha_yellow',
  'water_sha_blue',
  'water_sha_green',
];

type Match = ReturnType<typeof setupMatch>;

function setupMatch(hands: Record<string, string[]>) {
  const registry = composeRulePacks([DIAOCHAN_PACK]);
  expect(validateRegistry(registry)).toEqual([]);

  const deck = [
    createCardInstance('wind_sha_red', 'base_card'),
    ...DECK_FACES.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`)),
  ];

  const state = createMatchState(registry, {
    matchId: 'diaochan-lijian',
    seed: 41,
    mode: 'uno',
    players: [
      { id: 'p1', name: '貂蝉', generalSlug: 'diaochan' },
      { id: 'p2', name: '男甲' },
      { id: 'p3', name: '男乙' },
      { id: 'p4', name: '女丙' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  // 男性/女性角色信息（测试内直接挂载武将信息以校验性别筛选）。
  state.players.find((player) => player.id === 'p2')!.general = GENERAL_MAP['guanyu']!;
  state.players.find((player) => player.id === 'p3')!.general = GENERAL_MAP['caocao']!;
  state.players.find((player) => player.id === 'p4')!.general = GENERAL_MAP['zhenji']!;

  for (const player of state.players) {
    player.hand = (hands[player.id] ?? []).map((defId, index) =>
      createCardInstance(defId, `${player.id}_${index}_${defId}`),
    );
  }

  return { registry, state };
}

function handUids(match: Match, playerId: string): string[] {
  return match.state.players.find((player) => player.id === playerId)!.hand.map((card) => card.uid);
}

function sortedUids(match: Match, playerId: string): string[] {
  return [...handUids(match, playerId)].sort();
}

function allHandUids(match: Match, playerIds: string[]): string[] {
  return playerIds.flatMap((id) => handUids(match, id)).sort();
}

function activateLijian(match: Match, state = match.state) {
  const action = {
    type: 'ACTIVATE_SKILL' as const,
    playerId: 'p1',
    skillId: DIAOCHAN_SKILL_LIJIAN,
    promptId: state.pendingPrompt!.id,
  };
  return dispatchAction(state, match.registry, action);
}

function pickTargets(match: Match, state: Match['state'], targetIds: string[]) {
  return dispatchAction(state, match.registry, {
    type: 'RESPOND_TARGETS',
    playerId: 'p1',
    promptId: state.pendingPrompt!.id,
    targetIds,
  });
}

function runLijian(match: Match, startFrom: string) {
  const activated = activateLijian(match);
  expect(activated.ok).toBe(true);
  expect(activated.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

  const twoPick = activated.state.pendingPrompt as ChooseTargetPrompt;
  expect(twoPick.playerId).toBe('p1');
  expect(twoPick.eligiblePlayerIds).toEqual(['p2', 'p3']);
  expect(twoPick.minCount).toBe(2);
  expect(twoPick.maxCount).toBe(2);

  const pickedTwo = pickTargets(match, activated.state, ['p2', 'p3']);
  expect(pickedTwo.ok).toBe(true);

  const firstPick = pickedTwo.state.pendingPrompt as ChooseTargetPrompt;
  expect(firstPick.kind).toBe('CHOOSE_TARGET');
  expect(firstPick.playerId).toBe('p1');
  expect([...firstPick.eligiblePlayerIds].sort()).toEqual(['p2', 'p3']);
  expect(firstPick.minCount).toBe(1);
  expect(firstPick.maxCount).toBe(1);

  const resolved = pickTargets(match, pickedTwo.state, [startFrom]);
  expect(resolved.ok).toBe(true);
  return resolved.state;
}

describe('貂蝉【离间】', () => {
  it('只能选择两名男性角色，奇数手牌从指定先手交替发牌（先手多 1 张）', () => {
    const hands = {
      p2: ['wind_sha_blue', 'earth_sha_green', 'fire_sha_red'],
      p3: ['ice_sha_blue', 'water_sha_yellow'],
      p4: ['thunder_sha_red', 'thunder_sha_green'],
    };
    const match = setupMatch(hands);
    const beforeP2 = sortedUids(match, 'p2');
    const beforeP3 = sortedUids(match, 'p3');
    const beforePool = [...beforeP2, ...beforeP3].sort();

    const state = runLijian(match, 'p3');
    const after = { ...match, state };

    expect(after.state.players[0]!.usedLimitedSkills).toContain(DIAOCHAN_SKILL_LIJIAN);

    // p3 为先手：5 张牌依次交替发放 → p3 得 3 张，p2 得 2 张。
    expect(handUids(after, 'p2')).toHaveLength(2);
    expect(handUids(after, 'p3')).toHaveLength(3);
    expect(allHandUids(after, ['p2', 'p3'])).toEqual(beforePool);

    // 未参与离间的女性角色手牌不受影响。
    expect(handUids(after, 'p4')).toEqual([
      'p4_0_thunder_sha_red',
      'p4_1_thunder_sha_green',
    ]);

    // 离间结算后进入结束阶段：貂蝉【闭月】询问是否获得牌堆顶牌。
    expect(after.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    expect(after.state.pendingPrompt?.playerId).toBe('p1');
  });

  it('偶数手牌时从指定先手交替发牌，双方各得一半', () => {
    const hands = {
      p2: ['wind_sha_blue', 'earth_sha_green'],
      p3: ['ice_sha_blue', 'water_sha_yellow'],
    };
    const match = setupMatch(hands);
    const beforePool = [...sortedUids(match, 'p2'), ...sortedUids(match, 'p3')].sort();

    const state = runLijian(match, 'p2');
    const after = { ...match, state };

    expect(handUids(after, 'p2')).toHaveLength(2);
    expect(handUids(after, 'p3')).toHaveLength(2);
    expect(allHandUids(after, ['p2', 'p3'])).toEqual(beforePool);
  });

  it('限定技只能发动一次，回合转回貂蝉后不可再次发动', () => {
    const hands = {
      p2: ['wind_sha_blue', 'earth_sha_green', 'fire_sha_red'],
      p3: ['ice_sha_blue', 'water_sha_yellow'],
    };
    const match = setupMatch(hands);
    let state = runLijian(match, 'p2');
    expect(state.players[0]!.usedLimitedSkills).toContain(DIAOCHAN_SKILL_LIJIAN);

    // 结束阶段的【闭月】选择放弃。
    expect(state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    const biyuePassed = dispatchAction(state, match.registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: state.pendingPrompt!.id,
      choice: false,
    });
    expect(biyuePassed.ok).toBe(true);
    state = biyuePassed.state;

    // 依次让 p2 / p3 / p4 结束回合，回合回到貂蝉。
    for (const playerId of ['p2', 'p3', 'p4']) {
      expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
      expect(state.pendingPrompt?.playerId).toBe(playerId);
      const passed = dispatchAction(state, match.registry, {
        type: 'PASS',
        playerId,
        promptId: state.pendingPrompt!.id,
      });
      expect(passed.ok).toBe(true);
      state = passed.state;
    }

    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(state.pendingPrompt?.playerId).toBe('p1');

    const again = activateLijian(match, state);
    expect(again.ok).toBe(false);
    expect(again.error).toContain(DIAOCHAN_SKILL_LIJIAN);
  });
});

describe('貂蝉【闭月】', () => {
  it('结束阶段可选择获得牌堆顶的牌', () => {
    const match = setupMatch({
      p1: ['fire_sha_red', 'wind_sha_blue'],
    });
    const topUid = match.state.deck[0]!.uid;
    const deckSize = match.state.deck.length;

    const played = dispatchAction(match.state, match.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: 'p1_0_fire_sha_red',
      promptId: match.state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    const prompt = played.state.pendingPrompt as RespondYesNoPrompt;
    expect(prompt.playerId).toBe('p1');
    expect(prompt.title).toContain('闭月');
    expect(prompt.contextData?.cardUid).toBe(topUid);

    const taken = dispatchAction(played.state, match.registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: prompt.id,
      choice: true,
    });
    expect(taken.ok).toBe(true);
    const after = taken.state;
    expect(after.players.find((player) => player.id === 'p1')!.hand.map((card) => card.uid)).toContain(
      topUid,
    );
    expect(after.deck).toHaveLength(deckSize - 1);
    expect(after.discardPile.map((card) => card.uid)).not.toContain(topUid);
    expect(after.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');
  });

  it('结束阶段可选择将牌堆顶的牌置入弃牌堆', () => {
    const match = setupMatch({
      p1: ['fire_sha_red', 'wind_sha_blue'],
    });
    const topUid = match.state.deck[0]!.uid;
    const deckSize = match.state.deck.length;

    const played = dispatchAction(match.state, match.registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: 'p1_0_fire_sha_red',
      promptId: match.state.pendingPrompt!.id,
    });
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.playerId).toBe('p1');

    const discarded = dispatchAction(played.state, match.registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p1',
      promptId: played.state.pendingPrompt!.id,
      choice: false,
    });
    expect(discarded.ok).toBe(true);
    const after = discarded.state;
    expect(after.deck).toHaveLength(deckSize - 1);
    expect(after.discardPile.map((card) => card.uid)).toContain(topUid);
    expect(after.players.find((player) => player.id === 'p1')!.hand.map((card) => card.uid)).not.toContain(
      topUid,
    );
    expect(after.pendingPrompt?.kind).not.toBe('RESPOND_YES_NO');
  });
});
