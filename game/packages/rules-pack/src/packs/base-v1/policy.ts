import type { RulePolicy } from '@u3k/protocol';

export const POLICY_PRESETS: Record<'official_balanced' | 'strict_raw' | 'party_chaos', RulePolicy> = {
  official_balanced: {
    presetName: 'official_balanced',
    initialBaseCardPolicy: 'redraw_until_normal_mono',
    nonColorWildBasePolicy: 'keep_previous_base',
    wuxieCanCounterWuxie: true,
    wuxieScope: 'trick_affecting_self',
    duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
    xueyiOverflowPolicy: 'discard_to_cap_immediately',
    jijiuTiming: 'own_turn_action',
    yijiOddSplitPolicy: 'balanced_diff_at_most_1',
    jinjiuAppliesInDuel: true,
    unoPreventWinWindow: 'reactive_chain_only',
    wuxieBouncesLastTrick: false,
    weimuMatchMode: 'effective',
  },
  strict_raw: {
    presetName: 'strict_raw',
    initialBaseCardPolicy: 'allow_any_start_player_picks_color',
    nonColorWildBasePolicy: 'keep_previous_base',
    wuxieCanCounterWuxie: false,
    wuxieScope: 'trick_affecting_self',
    duelAllowedResponses: 'jiusha_only',
    xueyiOverflowPolicy: 'block_extra_draw',
    jijiuTiming: 'own_turn_action',
    yijiOddSplitPolicy: 'floor_remainder_kept',
    jinjiuAppliesInDuel: true,
    unoPreventWinWindow: 'reactive_chain_only',
    wuxieBouncesLastTrick: true,
    weimuMatchMode: 'base',
  },
  party_chaos: {
    presetName: 'party_chaos',
    initialBaseCardPolicy: 'allow_any_start_player_picks_color',
    nonColorWildBasePolicy: 'wild_clears_content_keeps_color',
    wuxieCanCounterWuxie: true,
    wuxieScope: 'any_trick_cast',
    duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
    xueyiOverflowPolicy: 'discard_to_cap_immediately',
    jijiuTiming: 'any_response_window',
    yijiOddSplitPolicy: 'balanced_diff_at_most_1',
    jinjiuAppliesInDuel: false,
    unoPreventWinWindow: 'allow_active_interrupt_skills',
    wuxieBouncesLastTrick: true,
    weimuMatchMode: 'effective',
  },
};

export const DEFAULT_RULE_POLICY: RulePolicy = POLICY_PRESETS.official_balanced;

export function mergeRulePolicy(
  base: RulePolicy = DEFAULT_RULE_POLICY,
  overrides?: Partial<RulePolicy>,
): RulePolicy {
  if (!overrides) return { ...base };
  return {
    ...base,
    ...overrides,
    customFlags: {
      ...(base.customFlags ?? {}),
      ...(overrides.customFlags ?? {}),
    },
  };
}
