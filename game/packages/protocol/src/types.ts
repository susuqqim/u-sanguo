export type PlayerId = string;
export type CardUid = string;
export type GeneralSlug = string;
export type SkillId = string;

export type MonoColor = 'red' | 'yellow' | 'blue' | 'green';
export type CardColor = MonoColor | 'wild';

export type ShaElement = 'wind' | 'earth' | 'fire' | 'water' | 'ice' | 'thunder';

export type Faction = 'wei' | 'shu' | 'wu' | 'qun';
export type Gender = 'M' | 'F';

export type IdentityRole = 'zhugong' | 'zhongchen' | 'neijian' | 'fanzei';
export type IdentityCamp = 'warm' | 'cold';

export type Direction = 'ccw' | 'cw';
export type CardKind = 'basic' | 'trick';

export type GameModeId = 'uno' | 'identity_team' | (string & {});

export type CoreCardTag =
  | 'basic'
  | 'trick'
  | 'mono'
  | 'wild'
  | 'mono_trick'
  | 'wild_trick'
  | 'sha'
  | 'jiu'
  | 'jiu_sha'
  | 'tao'
  | 'shan'
  | 'jue_dou'
  | 'le_bu_si_shu'
  | 'dou_zhuan_xing_yi'
  | 'tie_suo_lian_huan'
  | 'wuzhongshengyou'
  | 'weijisifu'
  | 'shandian'
  | 'wuxiekeji'
  | 'toulianghuanzhu'
  | 'nanmanruqin'
  | 'element:wind'
  | 'element:earth'
  | 'element:fire'
  | 'element:water'
  | 'element:ice'
  | 'element:thunder'
  | 'affects_hand'
  | 'turn_skip'
  | 'starts_challenge'
  | 'picks_color';

export type CardTag = CoreCardTag | (string & {});

export interface CardAssetPaths {
  webp1x: string;
  webp2x: string;
  png2x: string;
}

export interface GeneralAssetPaths {
  webp1x: string;
  webp2x: string;
  png2x: string;
  portraitWebp: string;
  artWebp: string;
}

export interface CardInstance {
  uid: CardUid;
  defId: string;
  slug: string;
  nameCn: string;
  baseColor: CardColor;
  kind: CardKind;
  element?: ShaElement;
  baseTags: CardTag[];
  assetPaths: CardAssetPaths;
}

export interface EffectiveCardView {
  uid: CardUid;
  base: CardInstance;
  color: CardColor;
  slug: string;
  asSlugs: string[];
  kind: CardKind;
  element?: ShaElement;
  tags: CardTag[];
  appliedModifiers: string[];
}

export interface SkillMeta {
  id: SkillId;
  name: string;
  type: 'normal' | 'limited' | 'locked';
  desc: string;
}

export interface GeneralInfo {
  id: string;
  slug: GeneralSlug;
  serial: string;
  nameCn: string;
  titleCn: string;
  faction: Faction;
  factionCn: string;
  gender: Gender;
  isLord: boolean;
  skills: SkillMeta[];
  assetPaths: GeneralAssetPaths;
}

export interface RulePolicy {
  presetName: 'official_balanced' | 'strict_raw' | 'party_chaos' | 'custom';
  initialBaseCardPolicy: 'redraw_until_normal_mono' | 'allow_any_start_player_picks_color';
  nonColorWildBasePolicy: 'keep_previous_base' | 'wild_clears_content_keeps_color' | 'overwrite_base';
  wuxieCanCounterWuxie: boolean;
  wuxieScope: 'trick_affecting_self' | 'any_trick_cast';
  duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan' | 'jiusha_only';
  xueyiOverflowPolicy: 'discard_to_cap_immediately' | 'block_extra_draw';
  jijiuTiming: 'own_turn_action' | 'any_response_window';
  yijiOddSplitPolicy: 'balanced_diff_at_most_1' | 'floor_remainder_kept';
  jinjiuAppliesInDuel: boolean;
  unoPreventWinWindow: 'reactive_chain_only' | 'allow_active_interrupt_skills';
  wuxieBouncesLastTrick: boolean;
  /** Whether Jiaxu's Weimu checks dynamic effective tags (Daqiao Guose makes Lebusishu wild -> not immune) or base tags */
  weimuMatchMode: 'effective' | 'base';
  customFlags?: Record<string, unknown>;
}
