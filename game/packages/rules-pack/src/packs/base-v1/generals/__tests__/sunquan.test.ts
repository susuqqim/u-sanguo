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
  type GeneralPlugin,
  type RulePack,
  type RulePackOverlay,
} from '@u3k/engine';

import { BASE_U3K_RULE_PACK } from '../../pack.js';
import { createCardInstance, GENERAL_MAP } from '../../../../assets/asset-loader.js';
import { SUNQUAN_GENERAL } from '../sunquan.js';

const ZHIHENG_SKILL_ID = 'sunquan.zhiheng';
const JIUYUAN_SKILL_ID = 'sunquan.jiuyuan';
const JIUYUAN_RULE_ID = 'interact:sunquan.jiuyuan:discard_on_wu_tao';
const ZHIHENG_DISCARD_HANDLER_KEY = 'skill:sunquan.zhiheng:discard';
const JIUYUAN_CONFIRM_HANDLER_KEY = 'skill:sunquan.jiuyuan:confirm';
const JIUYUAN_DISCARD_HANDLER_KEY = 'skill:sunquan.jiuyuan:discard';

/** Skill-less stand-ins so players have a general (and faction) without extra hooks. */
const WU_STUB_GENERAL: GeneralPlugin = { info: GENERAL_MAP['zhouyu']!, skills: [] };
const WEI_STUB_GENERAL: GeneralPlugin = { info: GENERAL_MAP['caocao']!, skills: [] };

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
  'jiu_red',
  'tao_blue',
];

interface SetupOptions {
  sunquanHand?: string[];
  wuHand?: string[];
  weiHand?: string[];
  overlay?: RulePackOverlay;
}

interface Harness {
  registry: EngineRegistry;
  state: EngineState;
}

function setupMatch(options: SetupOptions = {}): Harness {
  const pack: RulePack = {
    ...BASE_U3K_RULE_PACK,
    generals: [SUNQUAN_GENERAL, WU_STUB_GENERAL, WEI_STUB_GENERAL],
  };
  const registry = options.overlay
    ? composeRulePacks([pack], { overlay: options.overlay })
    : composeRulePacks([pack]);

  expect(registry.generals.has('sunquan')).toBe(true);
  expect(registry.skills.has(ZHIHENG_SKILL_ID)).toBe(true);
  expect(registry.skills.has(JIUYUAN_SKILL_ID)).toBe(true);

  const deck = DECK_DEF_IDS.map((defId, index) =>
    createCardInstance(defId, `deck_${index}_${defId}`),
  );

  const state = createMatchState(registry, {
    matchId: 'sunquan_test',
    seed: 2026,
    mode: 'uno',
    players: [
      { id: 'sunquan', name: '孙权', generalSlug: 'sunquan' },
      { id: 'wu', name: '吴将', generalSlug: 'zhouyu' },
      { id: 'wei', name: '魏将', generalSlug: 'caocao' },
    ],
    customDeck: deck,
    skipInitialDeal: true,
    startingPlayerId: 'sunquan',
  });

  const giveHand = (playerId: string, defIds: string[]): void => {
    const player = state.players.find((entry) => entry.id === playerId)!;
    player.hand = defIds.map((defId, index) => createCardInstance(defId, `${playerId}_${index}_${defId}`));
  };
  giveHand('sunquan', options.sunquanHand ?? ['wind_sha_red', 'earth_sha_yellow', 'fire_sha_blue']);
  giveHand('wu', options.wuHand ?? ['tao_red', 'earth_sha_yellow']);
  giveHand('wei', options.weiHand ?? ['tao_red', 'earth_sha_yellow']);

  return { registry, state };
}

/** Drop any turn prompt so a hand-made event drives the stack. */
function clearPrompt(state: EngineState): void {
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.stack = [];
}

function playerOf(state: EngineState, playerId: string) {
  return state.players.find((player) => player.id === playerId)!;
}

function handUids(state: EngineState, playerId: string): string[] {
  return playerOf(state, playerId).hand.map((card) => card.uid);
}

function playTao(state: EngineState, registry: EngineRegistry, playerId: string): void {
  clearPrompt(state);
  const player = playerOf(state, playerId);
  const tao = player.hand.find((card) => card.slug === 'tao')!;
  const helpers = createEngineHelpers(state, registry);
  helpers.pushEvent({
    type: 'PLAY_CARD',
    playerId,
    cardUids: [tao.uid],
    cards: [tao],
    asSlug: 'tao',
    countTowardsTurnPlay: true,
  });
  drainStack(state, registry);
}

function promptOf(state: EngineState) {
  return state.pendingPrompt;
}

describe('孙权【制衡】', () => {
  it('发动时弃 N 张、摸 N 张（直接指定弃牌）', () => {
    const { registry, state } = setupMatch();
    const [firstUid, secondUid, thirdUid] = handUids(state, 'sunquan');

    const result = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'sunquan',
      skillId: ZHIHENG_SKILL_ID,
      cardUids: [firstUid!, secondUid!],
      promptId: state.pendingPrompt!.id,
    });

    expect(result.ok).toBe(true);
    const after = result.state;
    // 3 - 2 discarded + 2 drawn
    expect(handUids(after, 'sunquan')).toHaveLength(3);
    expect(handUids(after, 'sunquan')).toContain(thirdUid);
    expect(after.discardPile.some((card) => card.uid === firstUid)).toBe(true);
    expect(after.discardPile.some((card) => card.uid === secondUid)).toBe(true);
    expect(playerOf(after, 'sunquan').usedLimitedSkills).toContain(ZHIHENG_SKILL_ID);
  });

  it('未直接指定弃牌时挂起 CHOOSE_CARDS，并在结算时弃 N 摸 N', () => {
    const { registry, state } = setupMatch();
    const [firstUid, secondUid, thirdUid] = handUids(state, 'sunquan');

    const activated = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'sunquan',
      skillId: ZHIHENG_SKILL_ID,
      promptId: state.pendingPrompt!.id,
    });

    expect(activated.ok).toBe(true);
    const prompt = promptOf(activated.state);
    expect(prompt?.kind).toBe('CHOOSE_CARDS');
    if (prompt?.kind !== 'CHOOSE_CARDS') throw new Error('expected CHOOSE_CARDS');
    expect(prompt.playerId).toBe('sunquan');
    expect(prompt.purpose).toBe('zhiheng_discard');
    expect(prompt.minCount).toBe(1);
    expect(prompt.maxCount).toBe(3);
    expect(prompt.canPass).toBe(false);
    expect(prompt.eligibleCardUids).toEqual([firstUid, secondUid, thirdUid]);
    expect(activated.state.pendingContinuation?.handlerKey).toBe(ZHIHENG_DISCARD_HANDLER_KEY);

    const resolved = dispatchAction(activated.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'sunquan',
      promptId: prompt.id,
      cardUids: [firstUid!, secondUid!],
    });

    expect(resolved.ok).toBe(true);
    const after = resolved.state;
    expect(handUids(after, 'sunquan')).toHaveLength(3);
    expect(handUids(after, 'sunquan')).toContain(thirdUid);
    expect(after.discardPile.filter((card) => card.uid === firstUid || card.uid === secondUid)).toHaveLength(2);
  });

  it('限定技每局仅可发动一次', () => {
    const { registry, state } = setupMatch();
    const [firstUid] = handUids(state, 'sunquan');

    const first = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'sunquan',
      skillId: ZHIHENG_SKILL_ID,
      cardUids: [firstUid!],
      promptId: state.pendingPrompt!.id,
    });
    expect(first.ok).toBe(true);

    // Put 孙权 back on turn; the limited skill must stay unavailable.
    first.state.currentPlayerId = 'sunquan';
    const skill = registry.skills.get(ZHIHENG_SKILL_ID)!;
    const helpers = createEngineHelpers(first.state, registry);
    expect(skill.activeSkill!.canActivate(first.state, 'sunquan', helpers)).toBe(false);
  });

  it('非孙权回合或处于决战中时不可发动', () => {
    const { registry, state } = setupMatch();
    const skill = registry.skills.get(ZHIHENG_SKILL_ID)!;
    const helpers = createEngineHelpers(state, registry);

    state.currentPlayerId = 'wu';
    expect(skill.activeSkill!.canActivate(state, 'sunquan', helpers)).toBe(false);

    state.currentPlayerId = 'sunquan';
    state.challenge = {
      active: true,
      kind: 'jiusha_chain',
      penalty: 2,
      sourcePlayerId: 'wu',
      lastCardSlug: 'jiu_sha',
      onlyWeijisifuAllowed: false,
    };
    expect(skill.activeSkill!.canActivate(state, 'sunquan', helpers)).toBe(false);
  });
});

describe('孙权【救援】', () => {
  it('吴势力角色使用【桃】时，可询问并令孙权弃 1 张牌', () => {
    const { registry, state } = setupMatch();
    const sunquanBefore = handUids(state, 'sunquan');

    playTao(state, registry, 'wu');

    const confirm = promptOf(state);
    expect(confirm?.kind).toBe('RESPOND_YES_NO');
    if (confirm?.kind !== 'RESPOND_YES_NO') throw new Error('expected RESPOND_YES_NO');
    expect(confirm.playerId).toBe('wu');
    expect(state.pendingContinuation?.handlerKey).toBe(JIUYUAN_CONFIRM_HANDLER_KEY);

    const agreed = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'wu',
      promptId: confirm.id,
      choice: true,
    });
    expect(agreed.ok).toBe(true);

    const discardPrompt = promptOf(agreed.state);
    expect(discardPrompt?.kind).toBe('CHOOSE_CARDS');
    if (discardPrompt?.kind !== 'CHOOSE_CARDS') throw new Error('expected CHOOSE_CARDS');
    expect(discardPrompt.playerId).toBe('sunquan');
    expect(discardPrompt.purpose).toBe('jiuyuan_discard');
    expect(discardPrompt.minCount).toBe(1);
    expect(discardPrompt.maxCount).toBe(1);
    expect(discardPrompt.eligibleCardUids).toEqual(sunquanBefore);
    expect(agreed.state.pendingContinuation?.handlerKey).toBe(JIUYUAN_DISCARD_HANDLER_KEY);

    const discardedUid = sunquanBefore[0]!;
    const resolved = dispatchAction(agreed.state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'sunquan',
      promptId: discardPrompt.id,
      cardUids: [discardedUid],
    });

    expect(resolved.ok).toBe(true);
    const after = resolved.state;
    expect(handUids(after, 'sunquan')).toHaveLength(sunquanBefore.length - 1);
    expect(after.discardPile.some((card) => card.uid === discardedUid)).toBe(true);
    expect(after.logs.some((entry) => entry.effectSource === JIUYUAN_SKILL_ID)).toBe(true);
  });

  it('吴势力角色拒绝救援时不弃牌', () => {
    const { registry, state } = setupMatch();
    const sunquanBefore = handUids(state, 'sunquan');
    const discardBefore = state.discardPile.length;

    playTao(state, registry, 'wu');

    const confirm = promptOf(state);
    expect(confirm?.kind).toBe('RESPOND_YES_NO');
    if (confirm?.kind !== 'RESPOND_YES_NO') throw new Error('expected RESPOND_YES_NO');

    const declined = dispatchAction(state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'wu',
      promptId: confirm.id,
      choice: false,
    });

    expect(declined.ok).toBe(true);
    expect(promptOf(declined.state)?.kind).not.toBe('CHOOSE_CARDS');
    expect(handUids(declined.state, 'sunquan')).toEqual(sunquanBefore);
    // Only the played 【桃】 itself lands in the discard pile.
    expect(declined.state.discardPile).toHaveLength(discardBefore + 1);
    expect(
      declined.state.discardPile.some((card) => sunquanBefore.includes(card.uid)),
    ).toBe(false);
  });

  it('非吴势力角色使用【桃】不触发', () => {
    const { registry, state } = setupMatch();
    const sunquanBefore = handUids(state, 'sunquan');

    playTao(state, registry, 'wei');

    expect(promptOf(state)?.kind).not.toBe('RESPOND_YES_NO');
    expect(state.pendingContinuation?.handlerKey).not.toBe(JIUYUAN_CONFIRM_HANDLER_KEY);
    expect(handUids(state, 'sunquan')).toEqual(sunquanBefore);
  });

  it('孙权自己使用【桃】时直接选择弃 0..1 张', () => {
    // 异色副手牌，避免【桃】自带的同色弃牌窗口抢占 0..1 的救援窗口。
    const { registry, state } = setupMatch({
      sunquanHand: ['tao_red', 'earth_sha_yellow'],
    });
    const sunquanBefore = handUids(state, 'sunquan');

    playTao(state, registry, 'sunquan');

    const prompt = promptOf(state);
    expect(prompt?.kind).toBe('CHOOSE_CARDS');
    if (prompt?.kind !== 'CHOOSE_CARDS') throw new Error('expected CHOOSE_CARDS');
    expect(prompt.playerId).toBe('sunquan');
    expect(prompt.purpose).toBe('jiuyuan_discard');
    expect(prompt.minCount).toBe(0);
    expect(prompt.maxCount).toBe(1);
    expect(prompt.canPass).toBe(true);

    const remainingUid = sunquanBefore.find((uid) => prompt.eligibleCardUids.includes(uid))!;
    const resolved = dispatchAction(state, registry, {
      type: 'RESPOND_CARDS',
      playerId: 'sunquan',
      promptId: prompt.id,
      cardUids: [remainingUid],
    });

    expect(resolved.ok).toBe(true);
    expect(handUids(resolved.state, 'sunquan')).toHaveLength(0);
  });

  it('规则条目被关闭（Overlay）时不触发', () => {
    const { registry, state } = setupMatch({
      overlay: {
        overlayId: 'disable_jiuyuan',
        nameCn: '关闭救援',
        interactionOverrides: [{ id: JIUYUAN_RULE_ID, enabled: false }],
      },
    });

    playTao(state, registry, 'wu');

    expect(promptOf(state)?.kind).not.toBe('RESPOND_YES_NO');
    expect(state.pendingContinuation?.handlerKey).not.toBe(JIUYUAN_CONFIRM_HANDLER_KEY);
  });

  it('导出插件携带 sunquan 武将信息与两个技能', () => {
    expect(SUNQUAN_GENERAL.info.slug).toBe('sunquan');
    expect(SUNQUAN_GENERAL.skills.map((skill) => skill.id)).toEqual([
      ZHIHENG_SKILL_ID,
      JIUYUAN_SKILL_ID,
    ]);
  });
});
