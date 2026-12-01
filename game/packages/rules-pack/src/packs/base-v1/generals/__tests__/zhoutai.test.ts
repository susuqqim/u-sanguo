import { describe, expect, it } from 'vitest';

import type { CardInstance } from '@u3k/protocol';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  type DrawCause,
  type EngineRegistry,
  type EngineState,
  type GameEvent,
  type RulePack,
  type RulePackOverlay,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance } from '../../../../assets/asset-loader.js';
import { ZHOUTAI_GENERAL } from '../zhoutai.js';

type DrawCardsEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;
type DrawCardsPayload = Omit<DrawCardsEvent, 'id'>;

const BUQU_SKILL_ID = 'zhoutai.buqu';
const BUQU_RULE_ID = 'interact:zhoutai.buqu:mark_jiusha_on_draw';
const BUQU_CONFIRM_HANDLER_KEY = 'skill:zhoutai.buqu:confirm';
const BUQU_MARKER_KEY = 'buqu';

const DECK_DEF_IDS = [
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
  'ice_sha_blue',
  'thunder_sha_green',
];

interface SetupOptions {
  overlay?: RulePackOverlay;
}

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(options: SetupOptions = {}): Harness {
  const pack: RulePack = { ...BASE_U3K_RULE_PACK, generals: [ZHOUTAI_GENERAL] };
  const registry = composeRulePacks([pack], options.overlay ? { overlay: options.overlay } : {});

  expect(registry.generals.has('zhoutai')).toBe(true);
  expect(registry.skills.has(BUQU_SKILL_ID)).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'zhoutai_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'zhoutai', name: '周泰', generalSlug: 'zhoutai' },
      { id: 'p2', name: 'P2' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'zhoutai',
  });

  const giveHand = (playerId: string, defIds: string[]): void => {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  };
  giveHand('zhoutai', ['wind_sha_red', 'earth_sha_yellow']);
  giveHand('p2', ['fire_sha_blue']);

  // Drop the opening TURN_ACTION prompt so hand-made events drive the stack.
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];

  return { registry, state };
}

function playerOf(state: EngineState, playerId: string) {
  return state.players.find((player) => player.id === playerId)!;
}

/** Put a real 【酒杀】 on the table as the base card (and in the discard pile). */
function setJiuShaBase(state: EngineState, defId: string): CardInstance {
  const card = createCardInstance(defId, `base_${defId}`);
  state.baseCard = {
    card,
    effectiveColor: card.baseColor === 'wild' ? null : card.baseColor,
    matchContent: true,
  };
  state.discardPile = [card];
  return card;
}

function presetMarkers(state: EngineState, defIds: string[]): CardInstance[] {
  const markers = defIds.map((defId, index) =>
    createCardInstance(defId, `marker_${index}_${defId}`),
  );
  playerOf(state, 'zhoutai').markers[BUQU_MARKER_KEY] = markers;
  return markers;
}

function pushDraw(state: EngineState, registry: EngineRegistry, payload: DrawCardsPayload): void {
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent(payload);
  drainStack(state, registry);
}

function clearPrompt(state: EngineState): void {
  state.pendingPrompt = null;
  state.pendingContinuation = null;
}

function buquPrompt(state: EngineState) {
  const prompt = state.pendingPrompt;
  return prompt?.kind === 'RESPOND_YES_NO' ? prompt : null;
}

function markersOf(state: EngineState): CardInstance[] {
  return playerOf(state, 'zhoutai').markers[BUQU_MARKER_KEY] ?? [];
}

describe('周泰【不屈】', () => {
  it('因【酒杀】摸牌时可发动【不屈】，将【酒杀】置于 markers.buqu', () => {
    const { registry, state } = setupMatch();
    const jiuSha = setJiuShaBase(state, 'jiu_sha_red');
    const handBefore = playerOf(state, 'zhoutai').hand.length;

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'zhoutai',
      count: 2,
      cause: 'jiu_sha' as DrawCause,
      sourcePlayerId: 'p2',
    });

    expect(playerOf(state, 'zhoutai').hand).toHaveLength(handBefore + 2);

    const prompt = buquPrompt(state);
    expect(prompt).not.toBeNull();
    expect(prompt!.playerId).toBe('zhoutai');
    expect(prompt!.contextData?.cardUid).toBe(jiuSha.uid);
    expect(state.pendingContinuation?.handlerKey).toBe(BUQU_CONFIRM_HANDLER_KEY);

    const result = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'zhoutai',
      promptId: prompt!.id,
      choice: true,
    });

    expect(result.ok).toBe(true);
    const after = result.state;
    expect(markersOf(after)).toHaveLength(1);
    expect(markersOf(after)[0]!.uid).toBe(jiuSha.uid);
    expect(after.discardPile.some((card) => card.uid === jiuSha.uid)).toBe(false);
    expect(after.logs.some((entry) => entry.effectSource === BUQU_SKILL_ID)).toBe(true);
  });

  it('选择不发动时不放置标记', () => {
    const { registry, state } = setupMatch();
    const jiuSha = setJiuShaBase(state, 'jiu_sha_red');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'zhoutai',
      count: 2,
      cause: 'jiu_sha' as DrawCause,
      sourcePlayerId: 'p2',
    });

    const prompt = buquPrompt(state);
    expect(prompt).not.toBeNull();

    const result = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'zhoutai',
      promptId: prompt!.id,
      choice: false,
    });

    expect(result.ok).toBe(true);
    expect(markersOf(result.state)).toHaveLength(0);
    expect(result.state.discardPile.some((card) => card.uid === jiuSha.uid)).toBe(true);
  });

  it('基准牌不是【酒杀】时，从弃牌堆末尾寻找【酒杀】', () => {
    const { registry, state } = setupMatch();
    state.baseCard = { card: null, effectiveColor: null, matchContent: true };
    const jiuSha = createCardInstance('jiu_sha_blue', 'discard_jiu_sha_blue');
    state.discardPile = [createCardInstance('fire_sha_red', 'discard_other'), jiuSha];

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'zhoutai',
      count: 2,
      cause: 'jiu_sha' as DrawCause,
      sourcePlayerId: 'p2',
    });

    const prompt = buquPrompt(state);
    expect(prompt).not.toBeNull();
    expect(prompt!.contextData?.cardUid).toBe(jiuSha.uid);
  });

  it('非【酒杀】摸牌（普通/南蛮/决斗）不触发不屈', () => {
    const { registry, state } = setupMatch();
    setJiuShaBase(state, 'jiu_sha_red');

    const causes: DrawCause[] = ['turn_draw', 'nanman', 'duel_penalty'];
    for (const cause of causes) {
      clearPrompt(state);
      pushDraw(state, registry, {
        type: 'DRAW_CARDS',
        playerId: 'zhoutai',
        count: 2,
        cause,
        sourcePlayerId: 'p2',
      });
      expect(buquPrompt(state)).toBeNull();
    }

    expect(markersOf(state)).toHaveLength(0);
  });

  it('收集同色【酒杀】不能直接获胜', () => {
    const { registry, state } = setupMatch();
    presetMarkers(state, ['jiu_sha_red', 'jiu_sha_yellow', 'jiu_sha_blue']);
    setJiuShaBase(state, 'jiu_sha_red');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'zhoutai',
      count: 2,
      cause: 'jiu_sha' as DrawCause,
      sourcePlayerId: 'p2',
    });

    const prompt = buquPrompt(state);
    expect(prompt).not.toBeNull();

    const result = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'zhoutai',
      promptId: prompt!.id,
      choice: true,
    });

    expect(result.ok).toBe(true);
    expect(markersOf(result.state)).toHaveLength(4);
    expect(result.state.winner).toBeNull();
    expect(result.state.phase).toBe('playing');
  });

  it('集齐红/黄/蓝/绿四色【酒杀】立即触发 CHECK_WIN(buqu) 并获胜', () => {
    const { registry, state } = setupMatch();
    presetMarkers(state, ['jiu_sha_red', 'jiu_sha_yellow', 'jiu_sha_blue']);
    const green = setJiuShaBase(state, 'jiu_sha_green');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'zhoutai',
      count: 2,
      cause: 'jiu_sha' as DrawCause,
      sourcePlayerId: 'p2',
    });

    const prompt = buquPrompt(state);
    expect(prompt).not.toBeNull();
    expect(prompt!.contextData?.cardUid).toBe(green.uid);

    const result = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'zhoutai',
      promptId: prompt!.id,
      choice: true,
    });

    expect(result.ok).toBe(true);
    const after = result.state;
    expect(markersOf(after)).toHaveLength(4);
    expect(after.phase).toBe('finished');
    expect(after.winner).not.toBeNull();
    expect(after.winner!.winnerIds).toContain('zhoutai');
    expect(after.logs.some((entry) => entry.type === 'win')).toBe(true);
  });

  it('关闭交互规则后不触发不屈', () => {
    const { registry, state } = setupMatch({
      overlay: {
        overlayId: 'disable_buqu',
        nameCn: '关闭不屈',
        interactionOverrides: [{ id: BUQU_RULE_ID, enabled: false }],
      },
    });
    setJiuShaBase(state, 'jiu_sha_red');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'zhoutai',
      count: 2,
      cause: 'jiu_sha' as DrawCause,
      sourcePlayerId: 'p2',
    });

    expect(buquPrompt(state)).toBeNull();
    expect(state.pendingContinuation?.handlerKey).not.toBe(BUQU_CONFIRM_HANDLER_KEY);
    expect(markersOf(state)).toHaveLength(0);
  });

  it('导出插件携带 zhoutai 武将信息与 zhoutai.buqu 技能', () => {
    expect(ZHOUTAI_GENERAL.info.slug).toBe('zhoutai');
    expect(ZHOUTAI_GENERAL.skills.map((skill) => skill.id)).toEqual([BUQU_SKILL_ID]);
  });
});
