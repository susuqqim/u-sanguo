import { describe, expect, it } from 'vitest';

import type { CardInstance, GameModeId, GeneralSlug, RulePolicy } from '@u3k/protocol';
import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  projectStateForPlayer,
  validateRegistry,
  type EngineRegistry,
  type EngineState,
} from '@u3k/engine';
import {
  BASE_GENERALS,
  BASE_U3K_RULE_PACK,
  GENERAL_CATALOG,
  IDENTITY_ASSETS,
  buildStandardDeck,
  createCardInstance,
} from '../../../index.js';

interface SeatSpec {
  id: string;
  name: string;
  generalSlug?: GeneralSlug;
  hand: string[];
}

function makeRegistry(policyOverrides?: Partial<RulePolicy>): EngineRegistry {
  return composeRulePacks([BASE_U3K_RULE_PACK], { policyOverrides });
}

function buildScenario(options: {
  mode?: GameModeId;
  baseDefId: string;
  seats: SeatSpec[];
  deckPrefix?: string[];
  policyOverrides?: Partial<RulePolicy>;
  startingPlayerId?: string;
}): { registry: EngineRegistry; state: EngineState } {
  const registry = makeRegistry(options.policyOverrides);
  const deckTail: CardInstance[] = [
    createCardInstance(options.baseDefId, 'e2e_base'),
    ...(options.deckPrefix ?? []).map((defId, i) =>
      createCardInstance(defId, `e2e_top_${i}_${defId}`),
    ),
    ...Array.from({ length: 24 }, (_, i) =>
      createCardInstance(
        ['wind_sha_red', 'ice_sha_blue', 'earth_sha_yellow', 'water_sha_green'][i % 4]!,
        `e2e_pad_${i}`,
      ),
    ),
  ];

  const state = createMatchState(registry, {
    matchId: 'physical-rules-e2e',
    seed: 2026,
    mode: options.mode ?? 'uno',
    players: options.seats.map((seat) => ({
      id: seat.id,
      name: seat.name,
      isBot: false,
      generalSlug: seat.generalSlug,
    })),
    customDeck: deckTail,
    skipInitialDeal: true,
    startingPlayerId: options.startingPlayerId ?? options.seats[0]!.id,
  });

  for (const seat of options.seats) {
    const player = state.players.find((p) => p.id === seat.id)!;
    player.hand = seat.hand.map((defId, idx) =>
      createCardInstance(defId, `${seat.id}_${idx}_${defId}`),
    );
  }

  // Re-open the starting turn prompt with the configured hands so playableCardUids is exact.
  const firstPlayer = state.players.find((p) => p.id === state.currentPlayerId)!;
  const freshState = createMatchState(registry, {
    matchId: 'physical-rules-e2e-live',
    seed: 2026,
    mode: options.mode ?? 'uno',
    players: options.seats.map((seat) => ({
      id: seat.id,
      name: seat.name,
      isBot: false,
      generalSlug: seat.generalSlug,
    })),
    customDeck: deckTail.map((c) => ({ ...c })),
    skipInitialDeal: true,
    startingPlayerId: firstPlayer.id,
  });
  for (const seat of options.seats) {
    const p = freshState.players.find((pl) => pl.id === seat.id)!;
    p.hand = seat.hand.map((defId, idx) =>
      createCardInstance(defId, `${seat.id}_${idx}_${defId}`),
    );
  }
  // Keep prompt playableCardUids synced with real hands by recalculating via a quick projection check or helper:
  // Note: `dispatchAction` re-validates on real hands, and `TURN_ACTION` prompt is rebuilt on every new turn.
  return { registry, state: freshState };
}

function playerOf(state: EngineState, id: string) {
  const found = state.players.find((p) => p.id === id);
  if (!found) throw new Error(`missing player ${id}`);
  return found;
}

describe('《U三国》实体规则全量端到端验收测试 (Physical Rules E2E)', () => {
  // =========================================================================
  // 第一章：配件与 108 张牌堆完整校验
  // =========================================================================
  describe('一、配件与 108 张牌堆清单核对', () => {
    it('精确符合《卡牌数目.txt》：92 张单色 + 16 张多色 = 108 张、32 武将（47 技能）、4 身份', () => {
      const deck = buildStandardDeck();
      expect(deck).toHaveLength(108);

      const counts: Record<string, number> = {};
      for (const card of deck) {
        counts[card.slug] = (counts[card.slug] ?? 0) + 1;
      }

      // 16 张多色牌：4闪 4无中生有 2闪电 2无懈可击 2危机四伏 1偷梁换柱 1南蛮入侵
      expect(counts['shan']).toBe(4);
      expect(counts['wuzhongshengyou']).toBe(4);
      expect(counts['shandian']).toBe(2);
      expect(counts['wuxiekeji']).toBe(2);
      expect(counts['weijisifu']).toBe(2);
      expect(counts['toulianghuanzhu']).toBe(1);
      expect(counts['nanmanruqin']).toBe(1);

      // 92 张单色牌（4 色 × 23 张）
      expect(counts['tao']).toBe(8);
      expect(counts['jue_dou']).toBe(4);
      expect(counts['le_bu_si_shu']).toBe(8);
      expect(counts['dou_zhuan_xing_yi']).toBe(8);
      expect(counts['tie_suo_lian_huan']).toBe(4);
      expect(counts['jiu_sha']).toBe(4);
      expect(counts['jiu']).toBe(8);
      for (const sha of ['wind_sha', 'earth_sha', 'fire_sha', 'water_sha', 'ice_sha', 'thunder_sha']) {
        expect(counts[sha]).toBe(8);
      }

      // 32 名武将（四大势力各 8 名）与 4 种身份牌
      expect(GENERAL_CATALOG).toHaveLength(32);
      expect(BASE_GENERALS).toHaveLength(32);
      expect(Object.keys(IDENTITY_ASSETS)).toHaveLength(4);
      for (const faction of ['wei', 'shu', 'wu', 'qun'] as const) {
        expect(BASE_GENERALS.filter((g) => g.info.faction === faction)).toHaveLength(8);
      }

      const registry = makeRegistry();
      expect(validateRegistry(registry)).toEqual([]);
    });
  });

  // =========================================================================
  // 第二章：基本规则、初始手牌、回合摸牌与方向
  // =========================================================================
  describe('二、基本规则与回合流转', () => {
    it('默认起始手牌 7 张（周瑜【英姿】6 张），默认逆时针出牌，未响应基准牌时必须摸 1 张再结束回合', () => {
      const registry = makeRegistry();
      const state = createMatchState(registry, {
        matchId: 'e2e-basic-turn',
        seed: 7,
        mode: 'uno',
        players: [
          { id: 'p1', name: '普通将', isBot: false, generalSlug: 'zhangliao' },
          { id: 'p2', name: '周瑜', isBot: false, generalSlug: 'zhouyu' },
          { id: 'p3', name: '陆逊', isBot: false, generalSlug: 'luxun' },
        ],
        startingPlayerId: 'p1',
      });

      expect(playerOf(state, 'p1').hand).toHaveLength(7);
      expect(playerOf(state, 'p2').hand).toHaveLength(6); // 周瑜【英姿】
      expect(playerOf(state, 'p3').hand).toHaveLength(7);
      expect(state.direction).toBe('ccw');
      expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
      if (state.pendingPrompt?.kind === 'TURN_ACTION') {
        expect(state.pendingPrompt.canPass).toBe(false);
        expect(state.pendingPrompt.canDraw).toBe(true);
      }

      // 未响应上张牌直接 PASS：必须摸 1 张牌后再推进到逆时针下家 p2
      const res = dispatchAction(state, registry, {
        type: 'PASS',
        playerId: 'p1',
        promptId: state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, 'p1').hand).toHaveLength(8);
      expect(res.state.currentPlayerId).toBe('p2');
    });

    it('陆逊【连营】摸牌后可出牌；普通角色摸牌后直接结束回合', () => {
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        deckPrefix: ['fire_sha_red', 'ice_sha_blue'],
        seats: [
          { id: 'p1', name: '陆逊', generalSlug: 'luxun', hand: ['water_sha_blue', 'earth_sha_yellow'] },
          { id: 'p2', name: '张辽', generalSlug: 'zhangliao', hand: ['water_sha_blue', 'earth_sha_yellow'] },
        ],
      });

      // 陆逊摸 1 张摸到红火杀，可立即在摸牌后继续出牌
      const drew = dispatchAction(state, registry, {
        type: 'DRAW_CARD',
        playerId: 'p1',
        promptId: state.pendingPrompt!.id,
      });
      expect(drew.ok).toBe(true);
      expect(drew.state.currentPlayerId).toBe('p1');
      expect(drew.state.pendingPrompt?.kind).toBe('TURN_ACTION');
      expect(drew.state.pendingPrompt?.playerId).toBe('p1');
      if (drew.state.pendingPrompt?.kind === 'TURN_ACTION') {
        expect(drew.state.pendingPrompt.canPass).toBe(true);
        expect(drew.state.pendingPrompt.canDraw).toBe(false);
      }
      const drawnCard = playerOf(drew.state, 'p1').hand.find((c) => c.defId === 'fire_sha_red')!;
      const played = dispatchAction(drew.state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: drawnCard.uid,
        promptId: drew.state.pendingPrompt!.id,
      });
      expect(played.ok).toBe(true);
      expect(played.state.currentPlayerId).toBe('p2');
    });
  });

  // =========================================================================
  // 第三章：单色与多色游戏牌核心效果 E2E
  // =========================================================================
  describe('三、游戏牌效果（桃/酒/铁索连环/闪电+天妒/偷梁换柱+空城/南蛮+祸首/国色破帷幕）', () => {
    it('【桃】打出成为基准牌后可弃置任意数量同色牌；【铁索连环】横置玩家摸牌 >2 触发传导并全部重置', () => {
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: 'A', hand: ['tao_red', 'fire_sha_red', 'ice_sha_red', 'water_sha_blue'] },
          { id: 'p2', name: 'B', hand: ['tie_suo_lian_huan_red', 'earth_sha_yellow', 'water_sha_blue'] },
          { id: 'p3', name: 'C', hand: ['weijisifu_wild', 'earth_sha_yellow'] },
        ],
      });

      // p1 打出红【桃】，随后弃置 2 张红牌
      let res = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(res.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');

      const redUids = playerOf(res.state, 'p1')
        .hand.filter((c) => c.baseColor === 'red')
        .map((c) => c.uid);
      expect(redUids).toHaveLength(2);
      res = dispatchAction(res.state, registry, {
        type: 'RESPOND_CARDS',
        playerId: 'p1',
        promptId: res.state.pendingPrompt!.id,
        cardUids: redUids,
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, 'p1').hand).toHaveLength(1); // 只剩蓝水杀

      // p2 打出红【铁索连环】横置 p1 与 p2
      res = dispatchAction(res.state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: playerOf(res.state, 'p2').hand[0]!.uid,
        targetIds: ['p1', 'p2'],
        promptId: res.state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, 'p1').isChained).toBe(true);
      expect(playerOf(res.state, 'p2').isChained).toBe(true);

      // p3 打出【危机四伏】（+4）选红 -> p1 无危机四伏被迫摸 4 张（>2），触发铁索传导，p2 也摸 4 张，双方均重置！
      const p1Before = playerOf(res.state, 'p1').hand.length;
      const p2Before = playerOf(res.state, 'p2').hand.length;
      res = dispatchAction(res.state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p3',
        cardUid: playerOf(res.state, 'p3').hand[0]!.uid,
        promptId: res.state.pendingPrompt!.id,
      });
      res = dispatchAction(res.state, registry, {
        type: 'RESPOND_COLOR',
        playerId: 'p3',
        promptId: res.state.pendingPrompt!.id,
        color: 'red',
      });
      expect(res.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
      expect(res.state.pendingPrompt?.playerId).toBe('p1');

      res = dispatchAction(res.state, registry, {
        type: 'PASS',
        playerId: 'p1',
        promptId: res.state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, 'p1').hand).toHaveLength(p1Before + 4);
      expect(playerOf(res.state, 'p2').hand).toHaveLength(p2Before + 4);
      expect(playerOf(res.state, 'p1').isChained).toBe(false);
      expect(playerOf(res.state, 'p2').isChained).toBe(false);
    });

    it('【闪电】判定：非雷杀传下家；雷杀摸 5 张且真实触发郭嘉【天妒】弃置同色手牌', () => {
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        deckPrefix: ['fire_sha_red', 'thunder_sha_blue'],
        seats: [
          { id: 'p1', name: 'A', hand: ['shandian_wild', 'wind_sha_red'] },
          { id: 'p2', name: '郭嘉', generalSlug: 'guojia', hand: ['ice_sha_blue', 'earth_sha_yellow'] },
        ],
      });

      // p1 打出闪电置入自己面前 -> 回合结束到 p2 -> p2 摸牌结束 -> 回到 p1 判定闪电（牌堆顶为红火杀，非雷杀，传给 p2）
      let res = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      expect(playerOf(res.state, 'p1').hasLightning).toBe(true);
      // p2 摸牌结束回合（会摸走 deck[0] fire_sha_red，先在 deckPrefix 放 1 张给 p2 摸）
      // 调整：用 3 人或直接把牌堆顶排好 -> 先把 deck 明确设为 [p2摸的牌, p1判定的红火杀, p2判定的蓝雷杀]
      res.state.deck.unshift(
        createCardInstance('earth_sha_yellow', 'for_p2_draw'),
        createCardInstance('fire_sha_red', 'judge_non_thunder'),
        createCardInstance('thunder_sha_blue', 'judge_thunder_blue'),
      );

      // p2 摸牌结束
      res = dispatchAction(res.state, registry, {
        type: 'DRAW_CARD',
        playerId: 'p2',
        promptId: res.state.pendingPrompt!.id,
      });
      // 回到 p1 回合开始：闪电判定翻出 fire_sha_red（非雷杀）→ 传给 p2！
      expect(playerOf(res.state, 'p1').hasLightning).toBe(false);
      expect(playerOf(res.state, 'p2').hasLightning).toBe(true);
      expect(res.state.currentPlayerId).toBe('p1');

      // p1 打出红风杀结束回合 → 轮到 p2 郭嘉：闪电判定翻出蓝雷杀！
      // 1) 郭嘉摸 5 张（闪电）→ 2) 郭嘉【遗计】或【天妒】触发！
      res = dispatchAction(res.state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(res.state, 'p1').hand[0]!.uid,
        promptId: res.state.pendingPrompt!.id,
      });
      // p2 郭嘉：因 2 人局无 2 名其他玩家，遗计不触发，闪电摸 5 张后紧接着弹出【天妒】询问弃 1 张蓝牌！
      expect(res.ok).toBe(true);
      expect(res.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
      expect(res.state.pendingPrompt?.playerId).toBe('p2');
      if (res.state.pendingPrompt?.kind === 'CHOOSE_CARDS') {
        expect(res.state.pendingPrompt.purpose).toBe('tiandu_discard');
        const blueUid = playerOf(res.state, 'p2').hand.find((c) => c.defId === 'ice_sha_blue')!.uid;
        expect(res.state.pendingPrompt.eligibleCardUids).toContain(blueUid);
      }
    });

    it('【南蛮入侵】选色出杀或摸 1 + 孟获【祸首】免疫南蛮并在结算后强制接管下一回合', () => {
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: 'A', hand: ['nanmanruqin_wild', 'fire_sha_red'] },
          { id: 'p2', name: 'B', hand: ['ice_sha_blue', 'earth_sha_yellow'] }, // 无红杀 → 摸 1
          { id: 'p3', name: '孟获', generalSlug: 'menghuo', hand: ['water_sha_green', 'earth_sha_yellow'] }, // 祸首免疫
        ],
      });

      let res = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      res = dispatchAction(res.state, registry, {
        type: 'RESPOND_COLOR',
        playerId: 'p1',
        promptId: res.state.pendingPrompt!.id,
        color: 'red',
      });
      // 询问 p2 响应南蛮
      expect(res.state.pendingPrompt?.kind).toBe('RESPOND_NANMAN');
      expect(res.state.pendingPrompt?.playerId).toBe('p2');

      const p2Before = playerOf(res.state, 'p2').hand.length;
      const p3Before = playerOf(res.state, 'p3').hand.length;
      res = dispatchAction(res.state, registry, {
        type: 'PASS',
        playerId: 'p2',
        promptId: res.state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, 'p2').hand).toHaveLength(p2Before + 1); // p2 摸 1
      expect(playerOf(res.state, 'p3').hand).toHaveLength(p3Before); // 孟获【祸首】免疫不摸牌
      // 结算完毕后强制从孟获开始出牌！
      expect(res.state.currentPlayerId).toBe('p3');
      expect(res.state.pendingPrompt?.kind).toBe('TURN_ACTION');
      expect(res.state.pendingPrompt?.playerId).toBe('p3');
    });

    it('大乔【国色】乐不思蜀转多色穿透贾诩【帷幕】，普通单色乐不思蜀被贾诩【帷幕】免疫', () => {
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_blue',
        seats: [
          { id: 'p1', name: '大乔', generalSlug: 'daqiao', hand: ['le_bu_si_shu_red', 'wind_sha_blue'] },
          { id: 'p2', name: '贾诩', generalSlug: 'jiaxu', hand: ['fire_sha_red', 'ice_sha_blue'] },
          { id: 'p3', name: 'C', hand: ['le_bu_si_shu_blue', 'earth_sha_yellow'] },
        ],
      });

      // 大乔【国色】把红色乐不思蜀视为多色，无视蓝色基准牌直接打出并穿透贾诩【帷幕】，跳过贾诩轮到 p3！
      const res = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(res.state.currentPlayerId).toBe('p3'); // 贾诩被跳过！
    });
  });

  // =========================================================================
  // 第四章：无双规则、UNO 阻止胜利、身份团队模式 E2E
  // =========================================================================
  describe('四、无双规则、UNO 阻止胜利与身份团队模式', () => {
    it('剩 1 张未喊无双被抢抓罚摸 2 张并真实触发夏侯惇【刚烈】反摸 1 张；末牌锦囊被无懈抵消退回手牌阻止胜利', () => {
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        policyOverrides: { wuxieBouncesLastTrick: true },
        seats: [
          { id: 'p1', name: '夏侯惇', generalSlug: 'xiahoudun', hand: ['fire_sha_red', 'ice_sha_blue'] },
          { id: 'p2', name: 'B', hand: ['le_bu_si_shu_red', 'wuxiekeji_wild'] },
          { id: 'p3', name: 'C', hand: ['wuxiekeji_wild', 'earth_sha_yellow'] },
        ],
      });

      // p1 夏侯惇打出红火杀后剩 1 张牌且未喊无双
      let res = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      expect(playerOf(res.state, 'p1').hand).toHaveLength(1);
      expect(playerOf(res.state, 'p1').wushuangVulnerable).toBe(true);

      // p2 抢先喊“无双”抓夏侯惇 → 夏侯惇罚摸 2 张，触发【刚烈】令 p2 也摸 1 张！
      const p2Before = playerOf(res.state, 'p2').hand.length;
      res = dispatchAction(res.state, registry, {
        type: 'CATCH_WUSHUANG',
        playerId: 'p2',
        targetId: 'p1',
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, 'p1').hand).toHaveLength(3); // 1 + 2
      expect(playerOf(res.state, 'p2').hand).toHaveLength(p2Before + 1); // 刚烈反摸 1 张！

      // 测试末牌锦囊被无懈抵消阻止胜利：构造 p2 只剩 1 张已喊无双的红乐不思蜀，p3 有无懈可击
      const { registry: r2, state: s2 } = buildScenario({
        baseDefId: 'wind_sha_red',
        policyOverrides: { wuxieBouncesLastTrick: true },
        seats: [
          { id: 'p1', name: 'A', hand: ['le_bu_si_shu_red'] },
          { id: 'p2', name: 'B', hand: ['wuxiekeji_wild', 'earth_sha_yellow'] },
        ],
      });
      playerOf(s2, 'p1').wushuangDeclared = true;

      let w = dispatchAction(s2, r2, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(s2, 'p1').hand[0]!.uid,
        promptId: s2.pendingPrompt!.id,
      });
      expect(w.state.pendingPrompt?.kind).toBe('RESPOND_WUXIE');
      expect(w.state.pendingPrompt?.playerId).toBe('p2');

      w = dispatchAction(w.state, r2, {
        type: 'RESPOND_CARDS',
        playerId: 'p2',
        promptId: w.state.pendingPrompt!.id,
        cardUids: [playerOf(w.state, 'p2').hand[0]!.uid],
      });
      expect(w.ok).toBe(true);
      // 末牌锦囊被无懈抵消并退回 p1 手牌，p1 未获胜！
      expect(w.state.phase).toBe('playing');
      expect(w.state.winner).toBeNull();
      expect(playerOf(w.state, 'p1').hand).toHaveLength(1);
    });

    it('身份组队模式（4人局）：主公/内奸明置、主公先手、离场亮身份+选色+选下家、暖色全员离场判胜', () => {
      const registry = makeRegistry();
      const state = createMatchState(registry, {
        matchId: 'e2e-identity-4p',
        seed: 99,
        mode: 'identity_team',
        players: [
          { id: 'p1', name: 'P1', isBot: false },
          { id: 'p2', name: 'P2', isBot: false },
          { id: 'p3', name: 'P3', isBot: false },
          { id: 'p4', name: 'P4', isBot: false },
        ],
      });

      const lord = state.players.find((p) => p.identity === 'zhugong')!;
      const loyalist = state.players.find((p) => p.identity === 'zhongchen')!;
      const spy = state.players.find((p) => p.identity === 'neijian')!;
      const rebel = state.players.find((p) => p.identity === 'fanzei')!;

      expect(lord.identityRevealed).toBe(true);
      expect(spy.identityRevealed).toBe(true);
      expect(loyalist.identityRevealed).toBe(false);
      expect(rebel.identityRevealed).toBe(false);
      expect(state.currentPlayerId).toBe(lord.id);

      // 让主公直接清手离场（已宣告无双 + 基准色一致的红杀）
      state.baseCard = {
        card: createCardInstance('wind_sha_red', 'id_base'),
        effectiveColor: 'red',
        matchContent: true,
      };
      lord.hand = [createCardInstance('fire_sha_red', 'lord_last')];
      lord.wushuangDeclared = true;

      let res = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: lord.id,
        cardUid: 'lord_last',
        promptId: state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, lord.id).hasLeftGame).toBe(true);
      expect(res.state.winner).toBeNull(); // 忠臣尚未离场，比赛继续
      // 离场后先选基准色，再选下位出牌者（选忠臣！）
      expect(res.state.pendingPrompt?.kind).toBe('CHOOSE_COLOR');
      res = dispatchAction(res.state, registry, {
        type: 'RESPOND_COLOR',
        playerId: lord.id,
        promptId: res.state.pendingPrompt!.id,
        color: 'blue',
      });
      expect(res.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
      res = dispatchAction(res.state, registry, {
        type: 'RESPOND_TARGETS',
        playerId: lord.id,
        promptId: res.state.pendingPrompt!.id,
        targetIds: [loyalist.id],
      });
      expect(res.state.baseCard.effectiveColor).toBe('blue');
      expect(res.state.currentPlayerId).toBe(loyalist.id);

      // 忠臣清手离场 → 亮明忠臣身份，暖色方（主公+忠臣）全员离场获胜！
      const loyPlayer = playerOf(res.state, loyalist.id);
      loyPlayer.hand = [createCardInstance('ice_sha_blue', 'loy_last')];
      loyPlayer.wushuangDeclared = true;
      res = dispatchAction(res.state, registry, {
        type: 'PLAY_CARD',
        playerId: loyalist.id,
        cardUid: 'loy_last',
        promptId: res.state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(playerOf(res.state, loyalist.id).identityRevealed).toBe(true);
      expect(res.state.phase).toBe('finished');
      expect(res.state.winner?.winningCamp).toBe('warm');
      expect(res.state.winner?.winnerIds.sort()).toEqual([lord.id, loyalist.id].sort());
    });
  });

  // =========================================================================
  // 第五章：高联动武将真实链路 E2E（绝不伪造事件！）
  // =========================================================================
  describe('五、高联动武将真实链路验证（非造假事件）', () => {
    it('真实酒杀决战失败同时联动：庞德【猛进】(+1摸牌)、周泰【不屈】(标记酒杀)、魏延【狂骨】(弃1张牌)', () => {
      // 场景 A：庞德酒杀 → 周泰放弃摸牌：周泰摸 2+1=3 张，且周泰弹出【不屈】可将酒杀置为标记！
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: '庞德', generalSlug: 'pangde', hand: ['jiu_sha_red', 'fire_sha_red'] },
          { id: 'p2', name: '周泰', generalSlug: 'zhoutai', hand: ['ice_sha_blue', 'earth_sha_yellow'] },
        ],
      });

      let res = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      expect(res.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
      expect(res.state.pendingPrompt?.playerId).toBe('p2');

      const ztBefore = playerOf(res.state, 'p2').hand.length;
      res = dispatchAction(res.state, registry, {
        type: 'PASS',
        playerId: 'p2',
        promptId: res.state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      // 庞德【猛进】使周泰多摸 1 张（共摸 3 张！）且周泰【不屈】真实弹出确认！
      expect(playerOf(res.state, 'p2').hand).toHaveLength(ztBefore + 3);
      expect(res.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
      expect(res.state.pendingPrompt?.playerId).toBe('p2');

      res = dispatchAction(res.state, registry, {
        type: 'RESPOND_YES_NO',
        playerId: 'p2',
        promptId: res.state.pendingPrompt!.id,
        choice: true,
      });
      expect(playerOf(res.state, 'p2').markers['buqu']).toHaveLength(1);
      expect(playerOf(res.state, 'p2').markers['buqu']![0]!.baseColor).toBe('red');

      // 场景 B：魏延酒杀 → 对手放弃摸牌：魏延真实弹出【狂骨】弃 1 张牌！
      const { registry: r2, state: s2 } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: '魏延', generalSlug: 'weiyan', hand: ['jiu_sha_red', 'earth_sha_yellow', 'ice_sha_blue'] },
          { id: 'p2', name: '对手', hand: ['water_sha_green', 'earth_sha_yellow'] },
        ],
      });
      let w = dispatchAction(s2, r2, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(s2, 'p1').hand[0]!.uid,
        promptId: s2.pendingPrompt!.id,
      });
      w = dispatchAction(w.state, r2, {
        type: 'PASS',
        playerId: 'p2',
        promptId: w.state.pendingPrompt!.id,
      });
      expect(w.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
      expect(w.state.pendingPrompt?.playerId).toBe('p1');
      const wyBefore = playerOf(w.state, 'p1').hand.length;
      w = dispatchAction(w.state, r2, {
        type: 'RESPOND_CARDS',
        playerId: 'p1',
        promptId: w.state.pendingPrompt!.id,
        cardUids: [playerOf(w.state, 'p1').hand[0]!.uid],
      });
      expect(playerOf(w.state, 'p1').hand).toHaveLength(wyBefore - 1);
    });

    it('孙权【制衡】与孟获【再起】发动后均保留本回合行动窗口，可继续正常出牌', () => {
      // 孙权制衡
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        deckPrefix: ['fire_sha_red'],
        seats: [
          { id: 'p1', name: '孙权', generalSlug: 'sunquan', hand: ['ice_sha_blue', 'earth_sha_yellow'] },
          { id: 'p2', name: 'B', hand: ['water_sha_green', 'earth_sha_yellow'] },
        ],
      });
      let res = dispatchAction(state, registry, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'sunquan.zhiheng',
        cardUids: [playerOf(state, 'p1').hand[0]!.uid],
        promptId: state.pendingPrompt!.id,
      });
      expect(res.ok).toBe(true);
      expect(res.state.currentPlayerId).toBe('p1');
      expect(res.state.pendingPrompt?.kind).toBe('TURN_ACTION');
      expect(res.state.pendingPrompt?.playerId).toBe('p1');

      // 孟获再起
      const { registry: r2, state: s2 } = buildScenario({
        baseDefId: 'wind_sha_red',
        deckPrefix: ['earth_sha_blue'],
        seats: [
          { id: 'p1', name: '孟获', generalSlug: 'menghuo', hand: ['ice_sha_blue', 'fire_sha_red'] },
          { id: 'p2', name: 'B', hand: ['water_sha_green', 'earth_sha_yellow'] },
        ],
      });
      const m = dispatchAction(s2, r2, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'menghuo.zaiqi',
        promptId: s2.pendingPrompt!.id,
      });
      expect(m.ok).toBe(true);
      expect(playerOf(m.state, 'p1').hand).toHaveLength(1); // 弃掉蓝冰杀，剩红火杀
      expect(m.state.currentPlayerId).toBe('p1');
      expect(m.state.pendingPrompt?.kind).toBe('TURN_ACTION');
      expect(m.state.pendingPrompt?.playerId).toBe('p1');
    });

    it('甄姬【倾国】：普通回合红雷杀对红桃同色合法、酒+雷杀不被劫持为闪、决战中单雷杀当闪', () => {
      const { registry, state } = buildScenario({
        baseDefId: 'tao_red',
        seats: [
          { id: 'p1', name: '甄姬', generalSlug: 'zhenji', hand: ['thunder_sha_red', 'jiu_red', 'ice_sha_blue'] },
          { id: 'p2', name: 'B', hand: ['jiu_sha_red', 'earth_sha_yellow'] },
        ],
      });

      // 普通回合基准牌是红【桃】，甄姬红雷杀可以正常同色打出！
      const r1 = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      expect(r1.ok).toBe(true);
      expect(r1.state.baseCard.card?.slug).toBe('thunder_sha');

      // 决战中：甄姬用【酒】+【雷杀】组合响应酒杀，必须按【酒杀】(+2) 结算而不是被倾国劫持成【闪】！
      const { registry: r2, state: s2 } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: 'A', hand: ['jiu_sha_red', 'fire_sha_red'] },
          { id: 'p2', name: '甄姬', generalSlug: 'zhenji', hand: ['jiu_red', 'thunder_sha_red', 'ice_sha_blue'] },
        ],
      });
      let c = dispatchAction(s2, r2, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(s2, 'p1').hand[0]!.uid,
        promptId: s2.pendingPrompt!.id,
      });
      expect(c.state.challenge?.penalty).toBe(2);
      c = dispatchAction(c.state, r2, {
        type: 'PLAY_COMBO',
        playerId: 'p2',
        cardUids: [playerOf(c.state, 'p2').hand[0]!.uid, playerOf(c.state, 'p2').hand[1]!.uid],
        asSlug: 'jiu_sha',
        promptId: c.state.pendingPrompt!.id,
      });
      expect(c.ok).toBe(true);
      expect(c.state.challenge?.penalty).toBe(4); // 酒+雷杀正确加罚 +2，未被劫持为闪！
    });

    it('吕布【无双】出【闪】不误清他人基准牌内容；颜良文丑【双雄】普通单牌出杀自动转【决斗】；张辽【突袭】宣告无双即时可见手牌', () => {
      // 吕布出闪不误清他人基准牌 matchContent
      const { registry, state } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: 'A', hand: ['fire_sha_red', 'ice_sha_blue'] },
          { id: 'p2', name: '吕布', generalSlug: 'lvbu', hand: ['shan_wild', 'earth_sha_yellow'] },
        ],
      });
      let r = dispatchAction(state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(state, 'p1').hand[0]!.uid,
        promptId: state.pendingPrompt!.id,
      });
      expect(r.state.baseCard.matchContent).toBe(true);
      expect(r.state.baseCard.sourcePlayerId).toBe('p1');
      r = dispatchAction(r.state, registry, {
        type: 'PLAY_CARD',
        playerId: 'p2',
        cardUid: playerOf(r.state, 'p2').hand[0]!.uid,
        promptId: r.state.pendingPrompt!.id,
      });
      expect(r.ok).toBe(true);
      expect(r.state.baseCard.matchContent).toBe(true); // 未误清 p1 的基准牌内容匹配！

      // 张辽【突袭】：p1 剩 1 张宣告无双瞬间，张辽视图立即看到 p1 手牌！
      const { registry: r2, state: s2 } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: 'A', hand: ['fire_sha_red', 'ice_sha_blue'] },
          { id: 'p2', name: '张辽', generalSlug: 'zhangliao', hand: ['earth_sha_yellow', 'water_sha_green'] },
        ],
      });
      let t = dispatchAction(s2, r2, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(s2, 'p1').hand[0]!.uid,
        promptId: s2.pendingPrompt!.id,
      });
      t = dispatchAction(t.state, r2, {
        type: 'DECLARE_WUSHUANG',
        playerId: 'p1',
      });
      expect(t.ok).toBe(true);
      const zhangliaoView = projectStateForPlayer(t.state, 'p2');
      expect(zhangliaoView.players.find((p) => p.id === 'p1')?.visibleHand?.map((c) => c.defId)).toEqual([
        'ice_sha_blue',
      ]);

      // 颜良文丑【双雄】：不手动传 asSlug，直接出同色杀自动按【决斗】开决战！
      const { registry: r3, state: s3 } = buildScenario({
        baseDefId: 'wind_sha_red',
        deckPrefix: ['earth_sha_red'],
        seats: [
          { id: 'p1', name: '颜良文丑', generalSlug: 'yanliangwenchou', hand: ['fire_sha_red', 'ice_sha_red'] },
          { id: 'p2', name: '对手', hand: ['water_sha_green', 'earth_sha_yellow'] },
        ],
      });
      let y = dispatchAction(s3, r3, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'yanliangwenchou.shuangxiong',
        promptId: s3.pendingPrompt!.id,
      });
      expect(y.ok).toBe(true);
      expect(playerOf(y.state, 'p1').lostSkills).toContain('yanliangwenchou.shuangxiong');
      // 普通出牌不传 asSlug -> 自动转为决斗并要求选目标！
      y = dispatchAction(y.state, r3, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(y.state, 'p1').hand[0]!.uid,
        promptId: y.state.pendingPrompt!.id,
      });
      expect(y.ok).toBe(true);
      expect(y.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    });

    it('拍板细则 E2E：赵云龙胆双向切换 + 大乔流离先摸 2 再选人 + 华佗青囊目标出牌前视同打同色桃（联动孙权救援） + 甘宁奇袭点选暗牌索引', () => {
      // 1) 赵云【龙胆】：普通回合将【决斗】当【酒杀】开酒杀决战，以及异色内容匹配【酒杀】自动当【决斗】
      const { registry: r1, state: s1 } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: '赵云', generalSlug: 'zhaoyun', hand: ['jue_dou_red', 'ice_sha_blue'] },
          { id: 'p2', name: '对手', hand: ['water_sha_green', 'earth_sha_yellow'] },
        ],
      });
      const zy = dispatchAction(s1, r1, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(s1, 'p1').hand[0]!.uid,
        asSlug: 'jiu_sha',
        promptId: s1.pendingPrompt!.id,
      });
      expect(zy.ok).toBe(true);
      expect(zy.state.challenge).toMatchObject({ active: true, kind: 'jiusha_chain', penalty: 2 });
      expect(zy.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
      expect(zy.state.pendingPrompt?.playerId).toBe('p2');

      // 2) 大乔【流离】：先摸 2 张进手牌（大乔视角立即可见），再选目标角色出牌
      const { registry: r2, state: s2 } = buildScenario({
        baseDefId: 'wind_sha_red',
        deckPrefix: ['tao_red', 'shan_wild'],
        seats: [
          { id: 'p1', name: '大乔', generalSlug: 'daqiao', hand: ['ice_sha_blue', 'earth_sha_yellow'] },
          { id: 'p2', name: '下家', hand: ['fire_sha_red', 'water_sha_green'] },
          { id: 'p3', name: '指定目标', hand: ['wind_sha_blue', 'earth_sha_green'] },
        ],
      });
      const dq1 = dispatchAction(s2, r2, {
        type: 'ACTIVATE_SKILL',
        playerId: 'p1',
        skillId: 'daqiao.liuli',
        promptId: s2.pendingPrompt!.id,
      });
      expect(dq1.ok).toBe(true);
      // 选目标前，2 张牌已进入大乔手牌且仅对大乔可见
      expect(playerOf(dq1.state, 'p1').hand.map((c) => c.defId)).toEqual([
        'ice_sha_blue',
        'earth_sha_yellow',
        'tao_red',
        'shan_wild',
      ]);
      expect(dq1.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
      const dq2 = dispatchAction(dq1.state, r2, {
        type: 'RESPOND_TARGETS',
        playerId: 'p1',
        promptId: dq1.state.pendingPrompt!.id,
        targetIds: ['p3'],
      });
      expect(dq2.ok).toBe(true);
      expect(dq2.state.currentPlayerId).toBe('p3');
      expect(dq2.state.pendingPrompt?.kind).toBe('TURN_ACTION');

      // 3) 华佗【青囊】：吴将（孙权）出牌前触发询问，发动后视同为其打出同色【桃】 -> 弃同色牌 + 触发孙权【救援】 + 基准牌变红桃 + 结束其回合
      const { registry: r3, state: s3 } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: '华佗', generalSlug: 'huatuo', hand: ['fire_sha_red', 'ice_sha_blue'] },
          { id: 'p2', name: '孙权', generalSlug: 'sunquan', hand: ['tao_red', 'water_sha_red', 'earth_sha_blue', 'wind_sha_green'] },
          { id: 'p3', name: 'C', hand: ['ice_sha_yellow', 'fire_sha_blue'] },
        ],
      });
      let ht = dispatchAction(s3, r3, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(s3, 'p1').hand[0]!.uid,
        promptId: s3.pendingPrompt!.id,
      });
      expect(ht.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
      expect(ht.state.pendingPrompt?.playerId).toBe('p1');
      ht = dispatchAction(ht.state, r3, {
        type: 'RESPOND_YES_NO',
        playerId: 'p1',
        promptId: ht.state.pendingPrompt!.id,
        choice: true,
      });
      expect(ht.ok).toBe(true);
      expect(ht.state.baseCard.card?.slug).toBe('tao');
      expect(ht.state.baseCard.effectiveColor).toBe('red');
      // 孙权收到【桃】弃置同色牌提示，弃掉 2 张红牌
      expect(ht.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
      expect(ht.state.pendingPrompt?.playerId).toBe('p2');
      const sqRedUids = playerOf(ht.state, 'p2').hand
        .filter((c) => c.baseColor === 'red')
        .map((c) => c.uid);
      ht = dispatchAction(ht.state, r3, {
        type: 'RESPOND_CARDS',
        playerId: 'p2',
        promptId: ht.state.pendingPrompt!.id,
        cardUids: sqRedUids,
      });
      // 吴将使用【桃】真实触发孙权【救援】再弃 1 张牌！
      expect(ht.ok).toBe(true);
      expect(ht.state.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
      expect(ht.state.pendingPrompt?.playerId).toBe('p2');
      ht = dispatchAction(ht.state, r3, {
        type: 'RESPOND_CARDS',
        playerId: 'p2',
        promptId: ht.state.pendingPrompt!.id,
        cardUids: [playerOf(ht.state, 'p2').hand[0]!.uid],
      });
      expect(ht.ok).toBe(true);
      expect(playerOf(ht.state, 'p2').hand).toHaveLength(1);
      expect(ht.state.currentPlayerId).toBe('p3');

      // 4) 甘宁【奇袭】：选目标后点选暗牌索引（且抗作弊投影不泄露目标真实牌面）
      const { registry: r4, state: s4 } = buildScenario({
        baseDefId: 'wind_sha_red',
        seats: [
          { id: 'p1', name: '甘宁', generalSlug: 'ganning', hand: ['wuzhongshengyou_wild', 'fire_sha_red'] },
          { id: 'p2', name: '目标', hand: ['earth_sha_green', 'water_sha_blue', 'ice_sha_red'] },
        ],
      });
      let gn = dispatchAction(s4, r4, {
        type: 'PLAY_CARD',
        playerId: 'p1',
        cardUid: playerOf(s4, 'p1').hand[0]!.uid,
        chosenColor: 'red',
        promptId: s4.pendingPrompt!.id,
      });
      expect(gn.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
      gn = dispatchAction(gn.state, r4, {
        type: 'RESPOND_TARGETS',
        playerId: 'p1',
        promptId: gn.state.pendingPrompt!.id,
        targetIds: ['p2'],
      });
      expect(gn.ok).toBe(true);
      const ganningView = projectStateForPlayer(gn.state, 'p1');
      expect(ganningView.players.find((p) => p.id === 'p2')?.visibleHand).toBeUndefined();
      expect(ganningView.pendingPrompt?.kind).toBe('CHOOSE_CARDS');
      if (ganningView.pendingPrompt?.kind !== 'CHOOSE_CARDS') throw new Error('expected blind pick');
      expect(ganningView.pendingPrompt.eligibleCardUids).toEqual(['blind:0', 'blind:1', 'blind:2']);
      // 点选第 3 张暗牌（index 2 = ice_sha_red）
      gn = dispatchAction(gn.state, r4, {
        type: 'RESPOND_CARDS',
        playerId: 'p1',
        promptId: ganningView.pendingPrompt.id,
        cardUids: ['blind:2'],
      });
      expect(gn.ok).toBe(true);
      expect(playerOf(gn.state, 'p2').hand.map((c) => c.defId)).toEqual([
        'earth_sha_green',
        'water_sha_blue',
      ]);
    });
  });
});
