import { describe, expect, it } from 'vitest';
import { composeRulePacks, createMatchState, dispatchAction, projectStateForPlayer } from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { ZHANGLIAO_GENERAL } from '../zhangliao.js';

const DECK_FACES = [
  'wind_sha_yellow',
  'earth_sha_yellow',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
  'wind_sha_blue',
  'earth_sha_green',
  'fire_sha_red',
  'water_sha_yellow',
  'ice_sha_blue',
  'thunder_sha_green',
];

const HANDS: Record<string, string[]> = {
  // 张辽持有南蛮入侵；p2 为第一名响应者；p3 宣告无双（手牌 1 张）。
  p1: ['nanmanruqin_wild', 'wind_sha_red'],
  p2: ['earth_sha_green', 'ice_sha_blue'],
  // p3 持有与南蛮所选颜色（red）不同的牌，可以合法 PASS 摸 1 张脱离无双。
  p3: ['earth_sha_green'],
};

function setup() {
  const registry = composeRulePacks([{ ...BASE_U3K_RULE_PACK, generals: [ZHANGLIAO_GENERAL] }]);
  const deck = DECK_FACES.map((id, index) => createCardInstance(id, `deck_${index}_${id}`));

  const state = createMatchState(registry, {
    matchId: 'zhangliao_tuxi',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'p1', name: '张辽', generalSlug: 'zhangliao' },
      { id: 'p2', name: '对手', generalSlug: 'guanyu' },
      { id: 'p3', name: '无双者', generalSlug: 'caocao' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  for (const player of state.players) {
    player.hand = (HANDS[player.id] ?? []).map((id, index) =>
      createCardInstance(id, `${player.id}_${index}_${id}`),
    );
    player.wushuangDeclared = false;
    player.wushuangVulnerable = false;
    player.wushuangMissedLastCycle = false;
  }

  return { registry, state };
}

describe('张辽【突袭】', () => {
  it('只向张辽揭示无双角色的手牌，且对方脱离无双后重新隐藏', () => {
    const { registry, state: s0 } = setup();

    // p3 宣告无双（手牌 1 张，满足宣告条件）。
    const declared = dispatchAction(s0, registry, { type: 'DECLARE_WUSHUANG', playerId: 'p3' });
    expect(declared.ok).toBe(true);
    expect(declared.state.players.find((p) => p.id === 'p3')?.wushuangDeclared).toBe(true);

    // 张辽打出【南蛮入侵】，先由 p2 响应（暂不揭示）。
    const s1 = declared.state;
    const nanmanUid = s1.players
      .find((p) => p.id === 'p1')!
      .hand.find((card) => card.slug === 'nanmanruqin')!.uid;
    const played = dispatchAction(s1, registry, {
      type: 'PLAY_CARD',
      playerId: 'p1',
      cardUid: nanmanUid,
      chosenColor: 'red',
      promptId: s1.pendingPrompt?.id,
    });
    expect(played.ok).toBe(true);
    expect(played.state.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    expect(played.state.pendingPrompt?.playerId).toBe('p2');

    // p2 放弃响应 → 摸牌事件触发【突袭】同步；结算顺延到 p3。
    const s2 = played.state;
    const p2Pass = dispatchAction(s2, registry, {
      type: 'PASS',
      playerId: 'p2',
      promptId: s2.pendingPrompt!.id,
    });
    expect(p2Pass.ok).toBe(true);

    const s3 = p2Pass.state;
    expect(s3.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
    expect(s3.pendingPrompt?.playerId).toBe('p3');
    expect(s3.players.find((p) => p.id === 'p3')?.wushuangDeclared).toBe(true);

    const p3Hand = s3.players.find((p) => p.id === 'p3')!.hand;
    expect(p3Hand).toHaveLength(1);

    // 张辽视角：可见 p3 手牌。
    const zhangliaoView = projectStateForPlayer(s3, 'p1');
    expect(zhangliaoView.players.find((p) => p.id === 'p3')?.visibleHand?.map((c) => c.uid)).toEqual(
      p3Hand.map((c) => c.uid),
    );

    // 第三人（p2）视角：完全不可见。
    const otherView = projectStateForPlayer(s3, 'p2');
    const p3AsSeenByP2 = otherView.players.find((p) => p.id === 'p3')!;
    expect(p3AsSeenByP2.visibleHand).toBeUndefined();
    expect(p3AsSeenByP2.handCount).toBe(1);

    // p3 放弃响应，摸 1 张脱离无双 → 张辽视角重新隐藏。
    const p3Pass = dispatchAction(s3, registry, {
      type: 'PASS',
      playerId: 'p3',
      promptId: s3.pendingPrompt!.id,
    });
    expect(p3Pass.ok).toBe(true);
    const s4 = p3Pass.state;
    expect(s4.players.find((p) => p.id === 'p3')?.wushuangDeclared).toBe(false);
    expect(s4.turnState.revealedHandsTo['p1'] ?? []).not.toContain('p3');

    const zhangliaoAfter = projectStateForPlayer(s4, 'p1');
    expect(zhangliaoAfter.players.find((p) => p.id === 'p3')?.visibleHand).toBeUndefined();
  });
});
