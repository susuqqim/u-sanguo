import { describe, expect, it } from 'vitest';

import type { PlayerId } from '@u3k/protocol';
import type {
  EngineRegistry,
  EngineState,
  GameEvent,
  RulePack,
  RulePackOverlay,
} from '@u3k/engine';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  drainStack,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK, createCardInstance } from '../../../../index.js';
import { PANGDE_GENERAL } from '../pangde.js';

const MENGJIN_RULE_ID = 'interact:pangde.mengjin:extra_draw_on_jiusha';

type DrawPayload = Omit<Extract<GameEvent, { type: 'DRAW_CARDS' }>, 'id'>;

/** The base pack plus the general under test. */
const PANGDE_PACK: RulePack = {
  ...BASE_U3K_RULE_PACK,
  generals: [...BASE_U3K_RULE_PACK.generals, PANGDE_GENERAL],
};

function buildDeck(size: number) {
  const faces = ['wind_sha_red', 'earth_sha_yellow', 'fire_sha_blue', 'water_sha_green'];
  return Array.from({ length: size }, (_, index) =>
    createCardInstance(faces[index % faces.length]!, `deck_${index}`),
  );
}

function player(state: EngineState, playerId: PlayerId) {
  const found = state.players.find((candidate) => candidate.id === playerId);
  if (!found) throw new Error(`unknown player ${playerId}`);
  return found;
}

function handSize(state: EngineState, playerId: PlayerId): number {
  return player(state, playerId).hand.length;
}

function createState(options: { chained?: PlayerId[]; overlay?: RulePackOverlay } = {}): {
  registry: EngineRegistry;
  state: EngineState;
} {
  const registry = composeRulePacks(
    [PANGDE_PACK],
    options.overlay ? { overlay: options.overlay } : {},
  );
  const state = createMatchState(registry, {
    matchId: 'pangde_mengjin_test',
    seed: 2027,
    mode: 'uno',
    players: [
      { id: 'p1', name: '庞德', generalSlug: 'pangde' },
      { id: 'p2', name: '对手' },
      { id: 'p3', name: '旁观' },
    ],
    customDeck: buildDeck(40),
    skipInitialDeal: true,
    startingPlayerId: 'p1',
  });

  // Drop the opening TURN_START frame/prompt: the tests resolve a single
  // DRAW_CARDS frame on a clean stack.
  state.stack = [];
  state.pendingPrompt = null;
  state.pendingContinuation = null;

  for (const playerId of options.chained ?? []) player(state, playerId).isChained = true;

  return { registry, state };
}

/**
 * Push one DRAW_CARDS event onto the real stack and let the engine's drain loop
 * resolve it through the composed registry (hooks included).
 */
function settleDraw(state: EngineState, registry: EngineRegistry, payload: DrawPayload): void {
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent(payload);
  drainStack(state, registry);
}

function jiushaPenaltyDraw(overrides: Partial<DrawPayload> = {}): DrawPayload {
  return {
    type: 'DRAW_CARDS',
    playerId: 'p2',
    count: 2,
    cause: 'challenge_penalty',
    sourcePlayerId: 'p1',
    sourceCardSlug: 'jiu_sha',
    ...overrides,
  };
}

describe('PANGDE_GENERAL', () => {
  it('exposes the pangde catalog entry and a BEFORE DRAW_CARDS 猛进 hook at priority 20', () => {
    expect(PANGDE_GENERAL.info.slug).toBe('pangde');
    expect(PANGDE_GENERAL.info.nameCn).toBe('庞德');

    const skill = PANGDE_GENERAL.skills.find((candidate) => candidate.id === 'pangde.mengjin');
    expect(skill).toBeDefined();
    expect(skill?.generalSlug).toBe('pangde');
    expect(skill?.name).toBe('猛进');

    const hook = skill?.hooks?.[0];
    expect(hook?.phase).toBe('BEFORE');
    expect(hook?.eventTypes).toEqual(['DRAW_CARDS']);
    expect(hook?.priority).toBe(20);
  });
});

describe('庞德【猛进】', () => {
  it('turns the 2-card 酒杀 penalty draw into 3 cards for another player', () => {
    const { registry, state } = createState();

    settleDraw(state, registry, jiushaPenaltyDraw());

    expect(handSize(state, 'p2')).toBe(3);
    const log = state.logs.find((entry) => entry.effectSource === 'pangde.mengjin');
    expect(log?.text).toContain('猛进');
    expect(log?.actorId).toBe('p1');
    expect(log?.targetIds).toEqual(['p2']);
  });

  it('raises the draw to 3 so a chained target conducts 3 cards through 铁索连环', () => {
    const { registry, state } = createState({ chained: ['p2', 'p3'] });

    settleDraw(state, registry, jiushaPenaltyDraw());

    expect(handSize(state, 'p2')).toBe(3);
    expect(handSize(state, 'p3')).toBe(3);
    expect(player(state, 'p2').isChained).toBe(false);
    expect(player(state, 'p3').isChained).toBe(false);
  });

  it('does not trigger for a plain 2-card draw without the 酒杀 source', () => {
    const { registry, state } = createState({ chained: ['p2', 'p3'] });

    settleDraw(state, registry, { ...jiushaPenaltyDraw(), sourceCardSlug: undefined });

    expect(handSize(state, 'p2')).toBe(2);
    // 2 is not above the chain threshold, so no conduction happens.
    expect(handSize(state, 'p3')).toBe(0);
    expect(player(state, 'p2').isChained).toBe(true);
  });

  it('does not trigger when the 酒杀 was not played by 庞德', () => {
    const { registry, state } = createState();

    settleDraw(state, registry, jiushaPenaltyDraw({ sourcePlayerId: 'p3' }));

    expect(handSize(state, 'p2')).toBe(2);
  });

  it('does not trigger for a 决斗 penalty draw', () => {
    const { registry, state } = createState();

    settleDraw(state, registry, jiushaPenaltyDraw({ cause: 'duel_penalty', sourceCardSlug: 'jue_dou' }));

    expect(handSize(state, 'p2')).toBe(2);
  });

  it('triggers when 庞德 himself draws from his own 酒杀', () => {
    const { registry, state } = createState();

    settleDraw(state, registry, jiushaPenaltyDraw({ playerId: 'p1' }));

    // 【猛进】额外摸 1：2（基础惩罚）+ 1 = 3。
    expect(handSize(state, 'p1')).toBe(3);
  });

  it('leaves an already-replaced draw alone', () => {
    const { registry, state } = createState();

    settleDraw(state, registry, jiushaPenaltyDraw({ replaced: true }));

    expect(handSize(state, 'p2')).toBe(0);
  });

  it('draws only 2 when the InteractionRule is disabled', () => {
    const { registry, state } = createState({
      chained: ['p2', 'p3'],
      overlay: {
        overlayId: 'test:mengjin-off',
        nameCn: '猛进关闭',
        interactionOverrides: [{ id: MENGJIN_RULE_ID, enabled: false }],
      },
    });

    settleDraw(state, registry, jiushaPenaltyDraw());

    expect(handSize(state, 'p2')).toBe(2);
    expect(handSize(state, 'p3')).toBe(0);
    expect(player(state, 'p2').isChained).toBe(true);
  });
});
