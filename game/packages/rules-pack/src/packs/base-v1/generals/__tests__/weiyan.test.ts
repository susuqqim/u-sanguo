import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  dispatchAction,
  drainStack,
  type EngineRegistry,
  type EngineState,
  type GameEvent,
  type RulePack,
  type RulePackOverlay,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance } from '../../../../assets/asset-loader.js';
import { WEIYAN_GENERAL } from '../weiyan.js';

type DrawCardsEvent = Extract<GameEvent, { type: 'DRAW_CARDS' }>;
type DrawCardsPayload = Omit<DrawCardsEvent, 'id'>;

const KUANGGU_HANDLER_KEY = 'skill:weiyan.kuanggu:discard';
const KUANGGU_RULE_ID = 'interact:weiyan.kuanggu:discard_on_cause_draw';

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
  hand?: string[];
  p2Hand?: string[];
  overlay?: RulePackOverlay;
}

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(options: SetupOptions = {}): Harness {
  const pack: RulePack = { ...BASE_U3K_RULE_PACK, generals: [WEIYAN_GENERAL] };
  const registry = options.overlay
    ? composeRulePacks([pack], { overlay: options.overlay })
    : composeRulePacks([pack]);

  expect(registry.generals.has('weiyan')).toBe(true);
  expect(registry.skills.has('weiyan.kuanggu')).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'weiyan_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'weiyan', name: '魏延', generalSlug: 'weiyan' },
      { id: 'p2', name: 'P2' },
      { id: 'p3', name: 'P3' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'weiyan',
  });

  const giveHand = (playerId: string, defIds: string[]): void => {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  };
  giveHand('weiyan', options.hand ?? ['wind_sha_red', 'earth_sha_yellow']);
  giveHand('p2', options.p2Hand ?? []);

  // Drop the opening TURN_ACTION prompt so a hand-made DRAW_CARDS event drives the stack.
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];

  return { registry, state };
}

function pushDraw(state: EngineState, registry: EngineRegistry, payload: DrawCardsPayload): void {
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent(payload);
  drainStack(state, registry);
}

function playerOf(state: EngineState, playerId: string) {
  return state.players.find((player) => player.id === playerId)!;
}

function handUids(state: EngineState, playerId: string): string[] {
  return playerOf(state, playerId).hand.map((card) => card.uid);
}

function currentKuangguPrompt(state: EngineState) {
  const prompt = state.pendingPrompt;
  return prompt?.kind === 'CHOOSE_CARDS' ? prompt : null;
}

describe('魏延【狂骨】', () => {
  it('当酒杀导致其他角色摸牌时，可以自选弃置 1 张手牌', () => {
    const { registry, state } = setupMatch();
    const [firstUid, secondUid] = handUids(state, 'weiyan');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'jiu_sha',
    });

    // The draw itself resolved before the AFTER hook suspended.
    expect(playerOf(state, 'p2').hand).toHaveLength(1);

    const prompt = currentKuangguPrompt(state);
    expect(prompt).not.toBeNull();
    expect(prompt!.playerId).toBe('weiyan');
    expect(prompt!.purpose).toBe('kuanggu_discard');
    expect(prompt!.canPass).toBe(true);
    expect(prompt!.minCount).toBe(0);
    expect(prompt!.maxCount).toBe(1);
    expect(prompt!.eligibleCardUids).toEqual([firstUid, secondUid]);
    expect(state.pendingContinuation?.handlerKey).toBe(KUANGGU_HANDLER_KEY);

    const discardPileBefore = state.discardPile.length;
    const result = dispatchAction(state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'weiyan',
      promptId: prompt!.id,
      cardUids: [firstUid!],
    });

    expect(result.ok).toBe(true);
    const after = result.state;
    expect(handUids(after, 'weiyan')).toEqual([secondUid]);
    expect(after.discardPile).toHaveLength(discardPileBefore + 1);
    expect(after.discardPile.some((card) => card.uid === firstUid)).toBe(true);
  });

  it('当决斗使其他角色摸牌时，可以弃置 1 张手牌', () => {
    const { registry, state } = setupMatch();
    const [firstUid] = handUids(state, 'weiyan');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 2,
      cause: 'duel_penalty',
      sourcePlayerId: 'weiyan',
    });

    const prompt = currentKuangguPrompt(state);
    expect(prompt).not.toBeNull();
    expect(prompt!.eligibleCardUids).toHaveLength(2);

    const result = dispatchAction(state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'weiyan',
      promptId: prompt!.id,
      cardUids: [firstUid!],
    });

    expect(result.ok).toBe(true);
    expect(handUids(result.state, 'weiyan')).toHaveLength(1);
  });

  it('选择 0 张（PASS）时不弃牌', () => {
    const { registry, state } = setupMatch();
    const before = handUids(state, 'weiyan');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'jue_dou',
    });

    const prompt = currentKuangguPrompt(state);
    expect(prompt).not.toBeNull();

    const discardPileBefore = state.discardPile.length;
    const result = dispatchAction(state, registry, {
      type: 'PASS',
      playerId: 'weiyan',
      promptId: prompt!.id,
    });

    expect(result.ok).toBe(true);
    expect(handUids(result.state, 'weiyan')).toEqual(before);
    expect(result.state.discardPile).toHaveLength(discardPileBefore);
  });

  it('空选择（0 张牌）同样不弃牌', () => {
    const { registry, state } = setupMatch();
    const before = handUids(state, 'weiyan');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'jiu_sha',
    });

    const prompt = currentKuangguPrompt(state);
    expect(prompt).not.toBeNull();

    const result = dispatchAction(state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'weiyan',
      promptId: prompt!.id,
      cardUids: [],
    });

    expect(result.ok).toBe(true);
    expect(handUids(result.state, 'weiyan')).toEqual(before);
    expect(result.state.discardPile).toHaveLength(0);
  });

  it('非酒杀/决斗导致的摸牌不触发', () => {
    const { registry, state } = setupMatch();
    const before = handUids(state, 'weiyan');

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 1,
      cause: 'turn_draw',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'tao',
    });

    expect(currentKuangguPrompt(state)).toBeNull();
    expect(state.pendingContinuation?.handlerKey).not.toBe(KUANGGU_HANDLER_KEY);
    expect(handUids(state, 'weiyan')).toEqual(before);
  });

  it('其他角色（非魏延）的酒杀摸牌不触发', () => {
    const { registry, state } = setupMatch();

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p3',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'p2',
      sourceCardSlug: 'jiu_sha',
    });

    expect(currentKuangguPrompt(state)).toBeNull();
  });

  it('魏延自己摸牌不触发', () => {
    const { registry, state } = setupMatch();

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'weiyan',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'jiu_sha',
    });

    expect(currentKuangguPrompt(state)).toBeNull();
  });

  it('已被替换（replaced）的摸牌不触发', () => {
    const { registry, state } = setupMatch();

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'jiu_sha',
      replaced: true,
    });

    expect(currentKuangguPrompt(state)).toBeNull();
  });

  it('魏延没有手牌时不弹出选择窗口', () => {
    const { registry, state } = setupMatch({ hand: [] });

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'jiu_sha',
    });

    expect(currentKuangguPrompt(state)).toBeNull();
    expect(state.pendingContinuation?.handlerKey).not.toBe(KUANGGU_HANDLER_KEY);
  });

  it('规则条目被关闭（Overlay）时【狂骨】不触发', () => {
    const { registry, state } = setupMatch({
      overlay: {
        overlayId: 'disable_kuanggu',
        nameCn: '关闭狂骨',
        interactionOverrides: [{ id: KUANGGU_RULE_ID, enabled: false }],
      },
    });

    pushDraw(state, registry, {
      type: 'DRAW_CARDS',
      playerId: 'p2',
      count: 1,
      cause: 'challenge_penalty',
      sourcePlayerId: 'weiyan',
      sourceCardSlug: 'jiu_sha',
    });

    expect(currentKuangguPrompt(state)).toBeNull();
  });

  it('导出插件携带 weiyan 武将信息与 weiyan.kuanggu 技能', () => {
    expect(WEIYAN_GENERAL.info.slug).toBe('weiyan');
    expect(WEIYAN_GENERAL.skills.map((skill) => skill.id)).toEqual(['weiyan.kuanggu']);
  });
});
