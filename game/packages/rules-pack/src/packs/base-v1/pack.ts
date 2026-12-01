import type { GeneralPlugin, RulePack } from '@u3k/engine';
import { buildStandardDeck } from '../../assets/asset-loader.js';
import { DEFAULT_RULE_POLICY } from './policy.js';
import { BASE_INTERACTIONS } from './interactions.js';
import { BASIC_SHA_CARDS } from './cards/basic-sha.js';
import { BASIC_JIU_TAO_CARDS } from './cards/basic-jiu-tao.js';
import { CHAIN_CONDUCTION_HOOK, MONO_TRICK_CARDS } from './cards/mono-tricks.js';
import { LIGHTNING_JUDGE_HOOK, WILD_CARDS, WUXIE_RESPONSE_HOOK } from './cards/wild-cards.js';
import { UNO_MODE_PLUGIN } from './modes/uno-mode.js';
import { IDENTITY_TEAM_MODE_PLUGIN } from './modes/identity-team-mode.js';
import { ALL_BASE_GENERALS } from './generals/index.js';

export const BASE_GENERALS: GeneralPlugin[] = ALL_BASE_GENERALS;

export const BASE_U3K_RULE_PACK: RulePack = {
  id: 'base-v1',
  version: '1.0.0',
  nameCn: '《U三国》2024 标准官方规则包',
  defaultPolicy: DEFAULT_RULE_POLICY,
  cards: [
    ...BASIC_SHA_CARDS,
    ...BASIC_JIU_TAO_CARDS,
    ...MONO_TRICK_CARDS,
    ...WILD_CARDS,
  ],
  generals: BASE_GENERALS,
  modes: [UNO_MODE_PLUGIN, IDENTITY_TEAM_MODE_PLUGIN],
  interactions: BASE_INTERACTIONS,
  globalHooks: [
    CHAIN_CONDUCTION_HOOK,
    WUXIE_RESPONSE_HOOK,
    LIGHTNING_JUDGE_HOOK,
  ],
  globalContinuations: [],
  buildDeck: buildStandardDeck,
};
