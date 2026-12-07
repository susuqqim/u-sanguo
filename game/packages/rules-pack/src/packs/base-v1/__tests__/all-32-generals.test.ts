import { describe, expect, it } from 'vitest';

import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  validateRegistry,
  type EngineRegistry,
} from '@u3k/engine';
import {
  BASE_GENERALS,
  BASE_U3K_RULE_PACK,
  GENERAL_CATALOG,
} from '../../../index.js';

function createRegistry(): EngineRegistry {
  return composeRulePacks([BASE_U3K_RULE_PACK]);
}

describe('All 32 Generals Registry & Cross-General Interactions', () => {
  it('registers all 32 canonical generals from generals.assets.json with zero validation errors', () => {
    expect(BASE_GENERALS).toHaveLength(32);
    expect(GENERAL_CATALOG).toHaveLength(32);

    const expectedSlugs = new Set(GENERAL_CATALOG.map((g) => g.slug));
    const registeredSlugs = new Set(BASE_GENERALS.map((g) => g.info.slug));

    expect(registeredSlugs).toEqual(expectedSlugs);

    const registry = createRegistry();
    expect(registry.generals.size).toBe(32);

    const validationErrors = validateRegistry(registry);
    expect(validationErrors).toEqual([]);
  });

  it('registers every skill metadata entry cleanly across all 32 generals', () => {
    const seenSkills = new Set<string>();
    for (const plugin of BASE_GENERALS) {
      expect(plugin.info.skills.length).toBeGreaterThan(0);
      for (const skill of plugin.info.skills) {
        expect(seenSkills.has(skill.id)).toBe(false);
        seenSkills.add(skill.id);
      }
    }
    expect(seenSkills.size).toBe(47);
  });

  it('cross-general: Diaochan [Lijian] is blocked by Zhugeliang [Kongcheng]', () => {
    const registry = createRegistry();
    const state = createMatchState(registry, {
      matchId: 'cross-lijian-kongcheng',
      seed: 42,
      mode: 'uno',
      players: [
        { id: 'p1', name: '貂蝉', isBot: false, generalSlug: 'diaochan' },
        { id: 'p2', name: '诸葛亮', isBot: false, generalSlug: 'zhugeliang' },
        { id: 'p3', name: '张飞', isBot: false, generalSlug: 'zhangfei' },
      ],
    });

    const p2HandBefore = state.players[1]!.hand.map((c) => c.uid);
    const p3HandBefore = state.players[2]!.hand.map((c) => c.uid);

    // 貂蝉发动【离间】
    let res = dispatchAction(state, registry, {
      type: 'ACTIVATE_SKILL',
      playerId: 'p1',
      skillId: 'diaochan.lijian',
    });
    expect(res.ok).toBe(true);
    expect(res.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    // 选择诸葛亮和张飞两名男性角色
    res = dispatchAction(res.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: res.state.pendingPrompt!.id,
      targetIds: ['p2', 'p3'],
    });
    expect(res.ok).toBe(true);
    expect(res.state.pendingPrompt?.kind).toBe('CHOOSE_TARGET');

    // 指定诸葛亮先手拿牌
    res = dispatchAction(res.state, registry, {
      type: 'RESPOND_TARGETS',
      playerId: 'p1',
      promptId: res.state.pendingPrompt!.id,
      targetIds: ['p2'],
    });
    expect(res.ok).toBe(true);

    // 诸葛亮【空城】弹出询问
    expect(res.state.pendingPrompt?.kind).toBe('RESPOND_YES_NO');
    expect(res.state.pendingPrompt?.playerId).toBe('p2');

    // 诸葛亮选择发动【空城】免疫手牌洗混
    res = dispatchAction(res.state, registry, {
      type: 'RESPOND_YES_NO',
      playerId: 'p2',
      promptId: res.state.pendingPrompt!.id,
      choice: true,
    });
    expect(res.ok).toBe(true);

    // 诸葛亮【空城】只让自己免疫洗混：手牌顺序完全不变；
    // 张飞没有【空城】，仍参与洗混（仅顺序变化，牌集合不变）。
    expect(res.state.players[1]!.hand.map((c) => c.uid)).toEqual(p2HandBefore);
    expect(res.state.players[2]!.hand.map((c) => c.uid).sort()).toEqual([...p3HandBefore].sort());
  });
});
