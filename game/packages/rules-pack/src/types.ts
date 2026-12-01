export type {
  ActiveSkillDeclaration,
  CardPlugin,
  CardViewModifier,
  ContinuationHandler,
  EffectMatcher,
  EngineHelpers,
  EngineRegistry,
  EngineState,
  EventHook,
  GeneralPlugin,
  InteractionRelation,
  InteractionRule,
  ModePlugin,
  PlayRuleModifier,
  ResolutionFrame,
  RulePack,
  RulePackOverlay,
  SkillPlugin,
} from '@u3k/engine';

export interface RawHandCardAsset {
  id: string;
  slug: string;
  name_cn: string;
  type: 'monochrome' | 'wild';
  color?: 'red' | 'yellow' | 'blue' | 'green';
  color_cn?: string;
  deck_count: number;
  width: number;
  height: number;
  paths: {
    png_2x: string;
    webp_2x: string;
    webp_1x: string;
  };
}

export interface RawIdentityAsset {
  id: string;
  slug: 'zhugong' | 'zhongchen' | 'neijian' | 'fanzei';
  name_cn: string;
  camp: '暖色方' | '冷色方';
  paths: {
    png_2x: string;
    webp_2x: string;
    webp_1x: string;
  };
}

export interface RawCardsManifest {
  stats: {
    total_unique_assets: number;
    unique_hand_faces: number;
    hand_deck_total: number;
  };
  hand_cards: RawHandCardAsset[];
  identity_cards: RawIdentityAsset[];
  card_back: {
    id: string;
    name_cn: string;
    paths: {
      png_2x: string;
      webp_2x: string;
      webp_1x: string;
    };
  };
}

export interface RawGeneralEntry {
  id: string;
  slug: string;
  serial: string;
  name_cn: string;
  title_cn: string;
  faction: 'wei' | 'shu' | 'wu' | 'qun';
  faction_cn: string;
  gender: 'M' | 'F';
  is_lord: boolean;
  skills: Array<{
    name: string;
    type: 'normal' | 'limited' | 'locked';
    desc: string;
  }>;
  paths: {
    png_2x: string;
    webp_2x: string;
    webp_1x: string;
    portrait_webp: string;
    art_webp: string;
  };
}

export interface RawGeneralsManifest {
  counts: {
    total: number;
    lords: number;
  };
  generals: RawGeneralEntry[];
}
