import { describe, expect, it } from 'vitest';

import type { CardInstance, IdentityRole, PlayerId, RulePolicy } from '@u3k/protocol';
import type { EngineRegistry, EngineState, PlayerState } from '@u3k/engine';
import { composeRulePacks, createMatchState, dispatchAction } from '@u3k/engine';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { buildStandardDeck, createCardInstance } from '../../../../assets/asset-loader.js';
import { IDENTITY_TEAM_MODE_PLUGIN } from '../identity-team-mode.js';

const REGISTRY: EngineRegistry = composeRulePacks([
  { ...BASE_U3K_RULE_PACK, modes: [IDENTITY_TEAM_MODE_PLUGIN, ...BASE_U3K_RULE_PACK.modes] },
]);

function createIdentityMatch(
  playerCount: number,
  options: { policy?: Partial<RulePolicy>; seed?: number } = {},
): EngineState {
  const players = Array.from({ length: playerCount }, (_, index) => ({
    id: `p${index + 1}`,
    name: `玩家${index + 1}`,
    isBot: false,
  }));
  return createMatchState(REGISTRY, {
    matchId: `identity-${playerCount}`,
    seed: options.seed ?? 11,
    mode: 'identity_team',
    players,
    skipInitialDeal: true,
    customDeck: buildStandardDeck(),
    policy: options.policy,
  });
}

function byIdentity(state: EngineState, identity: IdentityRole): PlayerState {
  const found = state.players.find((player) => player.identity === identity);
  if (!found) throw new Error(`no player with identity ${identity}`);
  return found;
}

function byId(state: EngineState, id: PlayerId): PlayerState {
  const found = state.players.find((player) => player.id === id);
  if (!found) throw new Error(`no player ${id}`);
  return found;
}

/** Makes `player` the acting player with `hand`, keeping the TURN_ACTION prompt. */
function stageTurn(state: EngineState, player: PlayerState, hand: CardInstance[]): void {
  player.hand = hand;
  player.wushuangMissedLastCycle = false;
  state.currentPlayerId = player.id;
  if (state.pendingPrompt?.kind === 'TURN_ACTION') {
    state.pendingPrompt = { ...state.pendingPrompt, playerId: player.id };
  }
}

function setBaseTo(state: EngineState, card: CardInstance): void {
  state.baseCard = {
    card,
    effectiveColor: card.baseColor === 'wild' ? null : card.baseColor,
    matchContent: true,
  };
}

function promptIdOf(state: EngineState): string {
  if (!state.pendingPrompt) throw new Error('expected a pending prompt');
  return state.pendingPrompt.id;
}

function playLastCard(state: EngineState, player: PlayerState, card: CardInstance) {
  stageTurn(state, player, [card]);
  return dispatchAction(state, REGISTRY, {
    type: 'PLAY_CARD',
    playerId: player.id,
    cardUid: card.uid,
    promptId: state.pendingPrompt?.id,
  });
}

// ---------------------------------------------------------------------------
// Metadata & identity distribution
// ---------------------------------------------------------------------------

describe('IDENTITY_TEAM_MODE_PLUGIN metadata', () => {
  it('declares the identity team mode', () => {
    expect(IDENTITY_TEAM_MODE_PLUGIN.id).toBe('identity_team');
    expect(IDENTITY_TEAM_MODE_PLUGIN.nameCn).toBe('身份组队模式');
    expect(IDENTITY_TEAM_MODE_PLUGIN.minPlayers).toBe(2);
    expect(IDENTITY_TEAM_MODE_PLUGIN.maxPlayers).toBe(8);
  });
});

describe('identity distribution', () => {
  const cases: Array<[number, Record<IdentityRole, number>]> = [
    [4, { zhugong: 1, zhongchen: 1, fanzei: 1, neijian: 1 }],
    [5, { zhugong: 1, zhongchen: 1, fanzei: 2, neijian: 1 }],
    [6, { zhugong: 1, zhongchen: 2, fanzei: 2, neijian: 1 }],
    [7, { zhugong: 1, zhongchen: 2, fanzei: 3, neijian: 1 }],
    [8, { zhugong: 1, zhongchen: 3, fanzei: 3, neijian: 1 }],
  ];

  it.each(cases)('%i players get the official role mix', (playerCount, expected) => {
    const state = createIdentityMatch(playerCount);
    const counts: Record<IdentityRole, number> = { zhugong: 0, zhongchen: 0, fanzei: 0, neijian: 0 };
    for (const player of state.players) {
      expect(player.identity).toBeDefined();
      counts[player.identity as IdentityRole] += 1;
    }
    expect(counts).toEqual(expected);
    expect(state.players).toHaveLength(playerCount);
  });

  it('maps identities onto warm / cold camps and reveal states', () => {
    const state = createIdentityMatch(8);
    for (const player of state.players) {
      const warm = player.identity === 'zhugong' || player.identity === 'zhongchen';
      expect(player.camp).toBe(warm ? 'warm' : 'cold');
      const revealed = player.identity === 'zhugong' || player.identity === 'neijian';
      expect(player.identityRevealed).toBe(revealed);
    }
  });

  it('makes the lord the first player', () => {
    for (const playerCount of [4, 5, 6, 7, 8]) {
      const state = createIdentityMatch(playerCount, { seed: playerCount });
      const lord = byIdentity(state, 'zhugong');
      expect(state.currentPlayerId).toBe(lord.id);
      expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
      expect(state.pendingPrompt?.playerId).toBe(lord.id);
    }
  });

  it('degrades safely for 2-3 players', () => {
    const three = createIdentityMatch(3);
    expect(three.players.map((player) => player.identity).sort()).toEqual(
      ['fanzei', 'neijian', 'zhugong'].sort(),
    );

    const two = createIdentityMatch(2);
    // 2 人局为「主公 + 内奸」。
    expect(two.players.map((player) => player.identity).sort()).toEqual(['neijian', 'zhugong'].sort());
  });

  it('opens a non-wild base card', () => {
    const state = createIdentityMatch(4);
    expect(state.baseCard.card).not.toBeNull();
    expect(state.baseCard.card?.baseColor).not.toBe('wild');
    expect(state.baseCard.effectiveColor).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Leaving the match: colour + next player
// ---------------------------------------------------------------------------

describe('leaving the match', () => {
  it('reveals the identity, asks for a colour and a next player, then hands the turn over', () => {
    let state = createIdentityMatch(4, { seed: 3 });
    const lord = byIdentity(state, 'zhugong');
    const rebel = byIdentity(state, 'fanzei');
    const sha = createCardInstance('wind_sha_red', 'lord-last-sha');

    setBaseTo(state, createCardInstance('tao_red', 'base-tao'));
    const played = playLastCard(state, lord, sha);
    expect(played.ok).toBe(true);
    state = played.state;

    expect(lord.hasLeftGame).toBe(false);
    const leavingLord = byId(state, lord.id);
    expect(leavingLord.hasLeftGame).toBe(true);
    expect(leavingLord.identityRevealed).toBe(true);
    expect(leavingLord.hand).toEqual([]);
    expect(state.winner).toBeNull();
    expect(state.pendingPrompt?.kind).toBe('CHOOSE_COLOR');
    expect(state.pendingPrompt?.playerId).toBe(lord.id);
    expect(state.pendingPrompt?.canPass).toBe(false);

    const colored = dispatchAction(state, REGISTRY, {
      type: 'RESPOND_COLOR',
      playerId: lord.id,
      promptId: promptIdOf(state),
      color: 'blue',
    });
    expect(colored.ok).toBe(true);
    state = colored.state;

    expect(state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');
    expect(state.pendingPrompt?.playerId).toBe(lord.id);
    expect(state.pendingPrompt?.canPass).toBe(false);
    if (state.pendingPrompt?.kind === 'CHOOSE_TARGET') {
      expect(state.pendingPrompt.minCount).toBe(1);
      expect(state.pendingPrompt.maxCount).toBe(1);
      expect(state.pendingPrompt.eligiblePlayerIds).toHaveLength(3);
      expect(state.pendingPrompt.eligiblePlayerIds).not.toContain(lord.id);
    }

    const targeted = dispatchAction(state, REGISTRY, {
      type: 'RESPOND_TARGETS',
      playerId: lord.id,
      promptId: promptIdOf(state),
      targetIds: [rebel.id],
    });
    expect(targeted.ok).toBe(true);
    state = targeted.state;

    expect(state.currentPlayerId).toBe(rebel.id);
    expect(state.baseCard.effectiveColor).toBe('blue');
    expect(state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(state.pendingPrompt?.playerId).toBe(rebel.id);
    expect(state.winner).toBeNull();
  });

  it('rejects an ineligible next-player target', () => {
    let state = createIdentityMatch(4, { seed: 5 });
    const lord = byIdentity(state, 'zhugong');
    setBaseTo(state, createCardInstance('tao_red', 'base-tao'));
    state = playLastCard(state, lord, createCardInstance('wind_sha_red', 'lord-sha-2')).state;

    state = dispatchAction(state, REGISTRY, {
      type: 'RESPOND_COLOR',
      playerId: lord.id,
      promptId: promptIdOf(state),
      color: 'yellow',
    }).state;

    const before = state;
    const rejected = dispatchAction(state, REGISTRY, {
      type: 'RESPOND_TARGETS',
      playerId: lord.id,
      promptId: promptIdOf(state),
      targetIds: [lord.id],
    });

    expect(rejected.ok).toBe(true);
    expect(rejected.state.turnState.forcedNextPlayerId).toBeUndefined();
    // The turn simply advances from the departed lord; nobody was force-seated.
    expect(rejected.state.currentPlayerId).not.toBe(before.currentPlayerId);
    expect(byId(rejected.state, rejected.state.currentPlayerId).hasLeftGame).toBe(false);
    expect(rejected.state.pendingPrompt?.kind).toBe('TURN_ACTION');
    expect(rejected.state.pendingPrompt?.playerId).toBe(rejected.state.currentPlayerId);
  });
});

// ---------------------------------------------------------------------------
// Camp elimination
// ---------------------------------------------------------------------------

describe('camp elimination', () => {
  it('declares the warm camp victorious when lord + loyalist have both left', () => {
    let state = createIdentityMatch(4, { seed: 9 });
    const lord = byIdentity(state, 'zhugong');
    const loyalist = byIdentity(state, 'zhongchen');
    loyalist.hasLeftGame = true;
    loyalist.identityRevealed = true;

    setBaseTo(state, createCardInstance('tao_red', 'base-tao'));
    state = playLastCard(state, lord, createCardInstance('wind_sha_red', 'lord-last')).state;

    expect(state.winner).not.toBeNull();
    expect(state.winner?.mode).toBe('identity_team');
    expect(state.winner?.winnerIds?.sort()).toEqual([lord.id, loyalist.id].sort());
    expect(state.winner?.winningCamp).toBe('warm');
    expect(state.winner?.reason).toBe('identity_camp');
    expect(state.phase).toBe('finished');
    expect(state.pendingPrompt).toBeNull();
  });

  it('declares the cold camp victorious when rebel + spy have both left', () => {
    let state = createIdentityMatch(4, { seed: 13 });
    const rebel = byIdentity(state, 'fanzei');
    const spy = byIdentity(state, 'neijian');
    spy.hasLeftGame = true;
    spy.identityRevealed = true;

    setBaseTo(state, createCardInstance('tao_red', 'base-tao'));
    state = playLastCard(state, rebel, createCardInstance('wind_sha_red', 'rebel-last')).state;

    expect(state.winner?.winningCamp).toBe('cold');
    expect(state.winner?.reason).toBe('identity_camp');
    expect(state.winner?.winnerIds?.sort()).toEqual([rebel.id, spy.id].sort());
    expect(state.phase).toBe('finished');
  });

  it('keeps playing when one camp still has an active member', () => {
    let state = createIdentityMatch(4, { seed: 17 });
    const lord = byIdentity(state, 'zhugong');
    const loyalist = byIdentity(state, 'zhongchen');
    // Warm still has the loyalist alive; no camp is wiped out.
    setBaseTo(state, createCardInstance('tao_red', 'base-tao'));
    state = playLastCard(state, lord, createCardInstance('wind_sha_red', 'lord-only')).state;

    expect(state.winner).toBeNull();
    expect(state.phase).toBe('playing');
    expect(byId(state, lord.id).hasLeftGame).toBe(true);
    expect(byId(state, loyalist.id).hasLeftGame).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Finishing restrictions
// ---------------------------------------------------------------------------

describe('finishing restrictions', () => {
  it('does not allow leaving on a wild card when canFinishWithWildCard is false', () => {
    let state = createIdentityMatch(4, {
      seed: 21,
      policy: { customFlags: { canFinishWithWildCard: false } },
    });
    const lord = byIdentity(state, 'zhugong');
    const wildShan = createCardInstance('shan_wild', 'lord-wild-shan');

    // 闪 may be played while the base card is a sha.
    setBaseTo(state, createCardInstance('wind_sha_green', 'base-sha'));
    const handBefore = 1;
    state = playLastCard(state, lord, wildShan).state;

    const livingLord = byId(state, lord.id);
    expect(livingLord.hasLeftGame).toBe(false);
    expect(livingLord.hand).toHaveLength(2);
    expect(livingLord.hand).toHaveLength(handBefore + 1);
    expect(state.winner).toBeNull();
    expect(state.phase).toBe('playing');
    expect(state.pendingPrompt?.kind).not.toBe('CHOOSE_COLOR');
  });

  it('allows leaving on a wild card by default', () => {
    let state = createIdentityMatch(4, { seed: 23 });
    const lord = byIdentity(state, 'zhugong');
    const wildShan = createCardInstance('shan_wild', 'lord-wild-shan-default');

    setBaseTo(state, createCardInstance('wind_sha_green', 'base-sha'));
    state = playLastCard(state, lord, wildShan).state;

    expect(byId(state, lord.id).hasLeftGame).toBe(true);
    expect(state.pendingPrompt?.kind).toBe('CHOOSE_COLOR');
  });
});
