import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  drainStack,
  type EngineRegistry,
  type EngineState,
  type RulePack,
  type RulePackOverlay,
} from '@u3k/engine';
import type { CardInstance, CardTag, PlayerId, RulePolicy } from '@u3k/protocol';

import { createCardInstance } from '../../../../assets/asset-loader.js';
import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { JIAXU_GENERAL } from '../jiaxu.js';

const WEIMU_RULE_ID = 'interact:jiaxu.weimu:immune_mono_trick';
const PLAYER_IDS: PlayerId[] = ['p1', 'p2', 'p3', 'p4'];

const JIAXU_PACK: RulePack = { ...BASE_U3K_RULE_PACK, generals: [JIAXU_GENERAL] };

const OPENING_DECK = [
  'wind_sha_red',
  'earth_sha_yellow',
  'fire_sha_blue',
  'water_sha_green',
  'ice_sha_red',
  'thunder_sha_yellow',
];

interface MatchOptions {
  /** Seat that plays 贾诩; pass `null` to boot a match without him. */
  jiaxuId?: PlayerId | null;
  policyOverrides?: Partial<RulePolicy>;
  overlay?: RulePackOverlay;
}

interface TestMatch {
  registry: EngineRegistry;
  state: EngineState;
}

/**
 * Real engine boot: `composeRulePacks` -> `createMatchState` -> `drainStack`.
 * The pending TURN_ACTION prompt of the opening turn is cleared so each test can
 * inject its own event without re-implementing the prompt protocol.
 */
function createJiaxuMatch(options: MatchOptions = {}): TestMatch {
  const jiaxuId = options.jiaxuId === undefined ? 'p2' : options.jiaxuId;
  const registry = composeRulePacks([JIAXU_PACK], {
    policyOverrides: options.policyOverrides,
    overlay: options.overlay,
  });

  const state = createMatchState(registry, {
    matchId: `jiaxu_${jiaxuId ?? 'none'}`,
    seed: 2026,
    mode: 'uno',
    players: PLAYER_IDS.map((id) => ({
      id,
      name: id,
      generalSlug: id === jiaxuId ? 'jiaxu' : undefined,
    })),
    customDeck: OPENING_DECK.map((defId, index) => createCardInstance(defId, `deck_${index}_${defId}`)),
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  // Deterministic board: no opening prompt, one filler card each (so a played
  // card never empties a hand and trips the UNO win check), p1 on turn.
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];
  state.currentPlayerId = 'p1';
  for (const player of state.players) {
    player.hand = [createCardInstance('water_sha_green', `${player.id}_filler`)];
  }

  return { registry, state };
}

function playerOf(state: EngineState, playerId: PlayerId) {
  const player = state.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new Error(`missing player ${playerId}`);
  return player;
}

/** Give a card to a player and run it through the real PLAY_CARD pipeline. */
function playCard(
  test: TestMatch,
  playerId: PlayerId,
  card: CardInstance,
  targetIds?: PlayerId[],
): void {
  const player = playerOf(test.state, playerId);
  player.hand.push(card);

  const helpers = createEngineHelpers(test.state, test.registry);
  helpers.pushEvent({
    type: 'PLAY_CARD',
    playerId,
    cardUids: [card.uid],
    cards: [card],
    asSlug: card.slug,
    targetIds,
    countTowardsTurnPlay: true,
  });
  drainStack(test.state, test.registry);
}

interface ResolveParams {
  trickSlug: string;
  card: CardInstance;
  targetId: PlayerId;
  effectiveTags?: CardTag[];
  baseTags?: CardTag[];
  sourcePlayerId?: PlayerId;
}

/** Push a crafted RESOLVE_TRICK through the real hook pipeline. */
function resolveTrick(test: TestMatch, params: ResolveParams): void {
  const helpers = createEngineHelpers(test.state, test.registry);
  helpers.pushEvent({
    type: 'RESOLVE_TRICK',
    trickSlug: params.trickSlug,
    trickCard: params.card,
    effectiveTags: params.effectiveTags ?? [...params.card.baseTags],
    baseTags: params.baseTags ?? [...params.card.baseTags],
    sourcePlayerId: params.sourcePlayerId ?? 'p1',
    targetId: params.targetId,
  });
  drainStack(test.state, test.registry);
}

const withoutMonoTrick = (tags: CardTag[]): CardTag[] => tags.filter((tag) => tag !== 'mono_trick');

function weimuLogs(state: EngineState) {
  return state.logs.filter((entry) => entry.effectSource === 'jiaxu.weimu');
}

// ---------------------------------------------------------------------------
// Plugin surface
// ---------------------------------------------------------------------------

describe('JIAXU_GENERAL', () => {
  it('exports 贾诩 with the 帷幕 skill from the asset catalog', () => {
    expect(JIAXU_GENERAL.info.slug).toBe('jiaxu');
    expect(JIAXU_GENERAL.info.nameCn).toBe('贾诩');
    expect(JIAXU_GENERAL.info.faction).toBe('qun');

    expect(JIAXU_GENERAL.skills).toHaveLength(1);
    const [weimu] = JIAXU_GENERAL.skills;
    expect(weimu?.id).toBe('jiaxu.weimu');
    expect(weimu?.generalSlug).toBe('jiaxu');
    expect(weimu?.name).toBe('帷幕');
    expect(weimu?.type).toBe('normal');
    expect(weimu?.desc).toBe('单色锦囊牌对你无效。');
    expect(JIAXU_GENERAL.info.skills.map((skill) => skill.id)).toContain(weimu?.id);
  });

  it('registers a BEFORE RESOLVE_TRICK hook at priority 5', () => {
    const hooks = JIAXU_GENERAL.skills[0]?.hooks ?? [];
    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toMatchObject({
      id: 'hook:jiaxu.weimu:immune_mono_trick',
      sourceId: 'jiaxu.weimu',
      phase: 'BEFORE',
      eventTypes: ['RESOLVE_TRICK'],
      priority: 5,
    });
  });

  it('composes into a healthy registry', () => {
    const { registry } = createJiaxuMatch();
    expect(registry.generals.get('jiaxu')).toBe(JIAXU_GENERAL);
    expect(registry.skills.get('jiaxu.weimu')).toBe(JIAXU_GENERAL.skills[0]);
    expect(registry.hooks.some((hook) => hook.id === 'hook:jiaxu.weimu:immune_mono_trick')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 帷幕 through real card plays
// ---------------------------------------------------------------------------

describe('帷幕: 单色锦囊对贾诩无效', () => {
  it('【乐不思蜀】targeting 贾诩 is canceled (贾诩 keeps the next turn)', () => {
    const test = createJiaxuMatch();
    playCard(test, 'p1', createCardInstance('le_bu_si_shu_green', 'lebu_1'));

    // p1 -> next is p2 (贾诩). A resolved 乐不思蜀 would skip p2 and hand p3 the turn.
    expect(test.state.currentPlayerId).toBe('p2');
    expect(test.state.turnNumber).toBe(1);
    expect(weimuLogs(test.state)).toHaveLength(1);
    expect(weimuLogs(test.state)[0]).toMatchObject({ type: 'skill', actorId: 'p2' });
  });

  it('without 贾诩 the same trick resolves and skips the next player', () => {
    const test = createJiaxuMatch({ jiaxuId: null });
    playCard(test, 'p1', createCardInstance('le_bu_si_shu_green', 'lebu_2'));

    // 贾诩 is absent: the trick resolves and skips p2.
    expect(test.state.currentPlayerId).toBe('p3');
    expect(weimuLogs(test.state)).toHaveLength(0);
  });

  it('【决斗】on 贾诩 never opens a 决战', () => {
    const test = createJiaxuMatch();
    playCard(test, 'p1', createCardInstance('jue_dou_red', 'duel_1'), ['p2']);

    expect(test.state.challenge).toBeNull();
    expect(test.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(weimuLogs(test.state)).toHaveLength(1);
  });

  it('【决斗】on another player still opens a 决战', () => {
    const test = createJiaxuMatch();
    playCard(test, 'p1', createCardInstance('jue_dou_red', 'duel_2'), ['p3']);

    expect(test.state.challenge?.active).toBe(true);
    expect(test.state.challenge?.kind).toBe('duel');
    expect(test.state.challenge?.duelResponderId).toBe('p3');
    expect(test.state.pendingPrompt?.kind).toBe('RESPOND_CHALLENGE');
    expect(weimuLogs(test.state)).toHaveLength(0);
  });

  it('【铁索连环】cannot chain 贾诩', () => {
    const test = createJiaxuMatch();
    playCard(test, 'p1', createCardInstance('tie_suo_lian_huan_yellow', 'tiesuo_1'), ['p2']);

    expect(playerOf(test.state, 'p2').isChained).toBe(false);
    expect(weimuLogs(test.state)).toHaveLength(1);
  });

  it('【铁索连环】still chains another player', () => {
    const test = createJiaxuMatch();
    playCard(test, 'p1', createCardInstance('tie_suo_lian_huan_yellow', 'tiesuo_2'), ['p3']);

    expect(playerOf(test.state, 'p3').isChained).toBe(true);
    expect(weimuLogs(test.state)).toHaveLength(0);
  });

  it('a multi-colour trick (【偷梁换柱】) still resolves against 贾诩', () => {
    const test = createJiaxuMatch();
    playerOf(test.state, 'p1').hand.push(createCardInstance('wind_sha_red', 'p1_extra'));
    playerOf(test.state, 'p2').hand.push(createCardInstance('earth_sha_yellow', 'p2_held'));

    playCard(test, 'p1', createCardInstance('toulianghuanzhu_wild', 'touliang_1'), ['p2']);

    // Hands were swapped: the wild trick is not a mono trick, 帷幕 must not fire.
    expect(playerOf(test.state, 'p1').hand.map((card) => card.uid)).toContain('p2_held');
    expect(playerOf(test.state, 'p2').hand.map((card) => card.uid)).toContain('p1_extra');
    expect(weimuLogs(test.state)).toHaveLength(0);
  });

  it('does nothing when the 帷幕 rule is disabled through an overlay', () => {
    const test = createJiaxuMatch({
      overlay: {
        overlayId: 'weimu-off',
        nameCn: '帷幕关闭',
        interactionOverrides: [{ id: WEIMU_RULE_ID, enabled: false }],
      },
    });
    playCard(test, 'p1', createCardInstance('le_bu_si_shu_green', 'lebu_3'));

    expect(test.state.currentPlayerId).toBe('p3');
    expect(weimuLogs(test.state)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// matchMode: effective vs base (dynamic switch)
// ---------------------------------------------------------------------------

describe('帷幕 matchMode switch', () => {
  /**
   * Simulates a converted trick (e.g. 大乔【国色】): the printed face is a mono
   * trick, but the effective view lost the `mono_trick` tag.
   */
  function resolveConvertedLeBu(test: TestMatch): void {
    const card = createCardInstance('le_bu_si_shu_red', 'converted_lebu');
    resolveTrick(test, {
      trickSlug: 'le_bu_si_shu',
      card,
      targetId: 'p2',
      effectiveTags: withoutMonoTrick([...card.baseTags]),
      baseTags: [...card.baseTags],
    });
  }

  it('the interaction rule defaults to effective: converted mono tricks land', () => {
    const test = createJiaxuMatch();
    // 规则本身不再写死 matchMode，默认由 state.policy.weimuMatchMode 决定。
    expect(test.registry.interactions.get(WEIMU_RULE_ID)?.matchMode).toBeUndefined();
    expect(test.state.policy.weimuMatchMode).toBe('effective');

    resolveConvertedLeBu(test);

    expect(test.state.currentPlayerId).toBe('p3');
    expect(weimuLogs(test.state)).toHaveLength(0);
  });

  it('an interaction override to base makes the same trick immune', () => {
    const test = createJiaxuMatch({
      overlay: {
        overlayId: 'weimu-base',
        nameCn: '帷幕基准牌判定',
        interactionOverrides: [{ id: WEIMU_RULE_ID, matchMode: 'base' }],
      },
    });

    resolveConvertedLeBu(test);

    expect(test.state.currentPlayerId).toBe('p2');
    expect(weimuLogs(test.state)).toHaveLength(1);
  });

  it('falls back to state.policy.weimuMatchMode when the rule has no matchMode', () => {
    const effective = createJiaxuMatch({
      policyOverrides: { weimuMatchMode: 'effective' },
      overlay: {
        overlayId: 'weimu-policy-effective',
        nameCn: '帷幕策略判定',
        interactionOverrides: [{ id: WEIMU_RULE_ID, matchMode: undefined }],
      },
    });
    expect(effective.registry.interactions.get(WEIMU_RULE_ID)?.matchMode).toBeUndefined();
    resolveConvertedLeBu(effective);
    expect(effective.state.currentPlayerId).toBe('p3');
    expect(weimuLogs(effective.state)).toHaveLength(0);

    const base = createJiaxuMatch({
      policyOverrides: { weimuMatchMode: 'base' },
      overlay: {
        overlayId: 'weimu-policy-base',
        nameCn: '帷幕策略判定',
        interactionOverrides: [{ id: WEIMU_RULE_ID, matchMode: undefined }],
      },
    });
    resolveConvertedLeBu(base);
    expect(base.state.currentPlayerId).toBe('p2');
    expect(weimuLogs(base.state)).toHaveLength(1);
  });

  it('the rule matchMode wins over the policy preset', () => {
    const test = createJiaxuMatch({
      policyOverrides: { weimuMatchMode: 'base' },
      overlay: {
        overlayId: 'weimu-rule-effective',
        nameCn: '规则优先',
        interactionOverrides: [{ id: WEIMU_RULE_ID, matchMode: 'effective' }],
      },
    });

    resolveConvertedLeBu(test);

    expect(test.state.currentPlayerId).toBe('p3');
    expect(weimuLogs(test.state)).toHaveLength(0);
  });
});
