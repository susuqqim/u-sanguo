import type {
  CardAssetPaths,
  CardColor,
  CardInstance,
  CardKind,
  CardTag,
  GeneralAssetPaths,
  GeneralInfo,
  IdentityCamp,
  IdentityRole,
  MonoColor,
  ShaElement,
  SkillMeta,
} from '@u3k/protocol';

import type {
  RawCardsManifest,
  RawGeneralEntry,
  RawGeneralsManifest,
  RawHandCardAsset,
  RawIdentityAsset,
} from '../types.js';

import cardsJson from '../../../../../card-pipeline/output/dist/cards.assets.json';
import generalsJson from '../../../../../card-pipeline/output/dist/generals/generals.assets.json';

/**
 * Static JSON imports (no fs) so the same module runs in Vite and in Node
 * (Vitest / tsx). `cards.assets.json` is emitted by the card pipeline and uses
 * a few extra fields plus an `identities` key, so it is normalised into the
 * `RawCardsManifest` contract declared in `../types.ts`.
 */
type RawCardsJson = RawCardsManifest & { identities?: RawIdentityAsset[] };

const rawCardsJson = cardsJson as unknown as RawCardsJson & {
  identity_cards?: RawIdentityAsset[];
};
const rawGeneralsJson = generalsJson as unknown as RawGeneralsManifest;

export const RAW_CARDS_MANIFEST: RawCardsManifest = {
  stats: rawCardsJson.stats,
  hand_cards: rawCardsJson.hand_cards,
  identity_cards: rawCardsJson.identity_cards ?? rawCardsJson.identities ?? [],
  card_back: rawCardsJson.card_back,
};

export const RAW_GENERALS_MANIFEST: RawGeneralsManifest = rawGeneralsJson;

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

function toCardAssetPaths(paths: { png_2x: string; webp_2x: string; webp_1x: string }): CardAssetPaths {
  return {
    webp1x: paths.webp_1x,
    webp2x: paths.webp_2x,
    png2x: paths.png_2x,
  };
}

export const CARD_BACK_ASSET: CardAssetPaths = toCardAssetPaths(RAW_CARDS_MANIFEST.card_back.paths);

const IDENTITY_CAMP_BY_CN: Record<RawIdentityAsset['camp'], IdentityCamp> = {
  暖色方: 'warm',
  冷色方: 'cold',
};

export type IdentityAssetEntry = {
  nameCn: string;
  camp: IdentityCamp;
  paths: CardAssetPaths;
};

export const IDENTITY_ASSETS: Record<IdentityRole, IdentityAssetEntry> = (() => {
  const result = {} as Record<IdentityRole, IdentityAssetEntry>;
  for (const identity of RAW_CARDS_MANIFEST.identity_cards) {
    result[identity.slug] = {
      nameCn: identity.name_cn,
      camp: IDENTITY_CAMP_BY_CN[identity.camp],
      paths: toCardAssetPaths(identity.paths),
    };
  }
  const roles: IdentityRole[] = ['zhugong', 'zhongchen', 'neijian', 'fanzei'];
  for (const role of roles) {
    if (!result[role]) throw new Error(`[asset-loader] missing identity asset for role "${role}"`);
  }
  return result;
})();

// ---------------------------------------------------------------------------
// Generals
// ---------------------------------------------------------------------------

/**
 * Deterministic English skill slugs, keyed by general slug then Chinese skill
 * name. Every skill of all 32 generals must appear here; `buildGeneralCatalog`
 * throws otherwise so a data/pack drift can never ship a skill without an id.
 */
const SKILL_SLUGS: Record<string, Record<string, string>> = {
  caocao: { 奸雄: 'jianxiong', 护驾: 'hujia' },
  xiahoudun: { 刚烈: 'ganglie' },
  zhangliao: { 突袭: 'tuxi' },
  xuchu: { 裸衣: 'luoyi' },
  guojia: { 天妒: 'tiandu', 遗计: 'yiji' },
  zhenji: { 倾国: 'qingguo', 洛神: 'luoshen' },
  xiahouyuan: { 神速: 'shensu' },
  caoren: { 据守: 'jushou' },
  liubei: { 仁德: 'rende', 激将: 'jijiang' },
  guanyu: { 武圣: 'wusheng' },
  zhangfei: { 咆哮: 'paoxiao' },
  zhugeliang: { 观星: 'guanxing', 空城: 'kongcheng' },
  zhaoyun: { 龙胆: 'longdan' },
  huangyueying: { 集智: 'jizhi', 奇才: 'qicai' },
  weiyan: { 狂骨: 'kuanggu' },
  menghuo: { 祸首: 'huoshou', 再起: 'zaiqi' },
  sunquan: { 制衡: 'zhiheng', 救援: 'jiuyuan' },
  ganning: { 奇袭: 'qixi' },
  lvmeng: { 博图: 'botu' },
  huanggai: { 苦肉: 'kurou' },
  zhouyu: { 英姿: 'yingzi', 反间: 'fanjian' },
  daqiao: { 国色: 'guose', 流离: 'liuli' },
  luxun: { 连营: 'lianying', 谦逊: 'qianxun' },
  zhoutai: { 不屈: 'buqu' },
  huatuo: { 青囊: 'qingnang', 急救: 'jijiu' },
  lvbu: { 无双: 'wushuang' },
  diaochan: { 离间: 'lijian', 闭月: 'biyue' },
  yuanshao: { 乱击: 'luanji', 血裔: 'xueyi' },
  yanliangwenchou: { 双雄: 'shuangxiong' },
  jiaxu: { 帷幕: 'weimu' },
  pangde: { 猛进: 'mengjin' },
  gaoshun: { 陷阵: 'xianzhen', 禁酒: 'jinjiu' },
};

/**
 * `generals.assets.json` paths are relative to `output/dist/generals/`; the
 * public asset root is `output/dist/`, hence the `generals/` prefix.
 */
const GENERAL_PATH_PREFIX = 'generals/';

function toGeneralAssetPaths(paths: RawGeneralEntry['paths']): GeneralAssetPaths {
  return {
    webp1x: GENERAL_PATH_PREFIX + paths.webp_1x,
    webp2x: GENERAL_PATH_PREFIX + paths.webp_2x,
    png2x: GENERAL_PATH_PREFIX + paths.png_2x,
    portraitWebp: GENERAL_PATH_PREFIX + paths.portrait_webp,
    artWebp: GENERAL_PATH_PREFIX + paths.art_webp,
  };
}

function buildGeneralCatalog(entries: RawGeneralEntry[]): GeneralInfo[] {
  return entries.map((general) => {
    const skillSlugs = SKILL_SLUGS[general.slug] ?? {};
    const skills: SkillMeta[] = general.skills.map((skill) => {
      const skillSlug = skillSlugs[skill.name];
      if (!skillSlug) {
        throw new Error(
          `[asset-loader] no skill slug mapped for "${general.slug}.${skill.name}" — update SKILL_SLUGS`,
        );
      }
      return {
        id: `${general.slug}.${skillSlug}`,
        name: skill.name,
        type: skill.type,
        desc: skill.desc,
      };
    });

    const mapped = Object.keys(skillSlugs);
    const actual = general.skills.map((skill) => skill.name);
    const unmapped = mapped.filter((name) => !actual.includes(name));
    if (unmapped.length > 0) {
      throw new Error(
        `[asset-loader] SKILL_SLUGS lists unknown skill(s) for "${general.slug}": ${unmapped.join(', ')}`,
      );
    }

    return {
      id: general.id,
      slug: general.slug,
      serial: general.serial,
      nameCn: general.name_cn,
      titleCn: general.title_cn,
      faction: general.faction,
      factionCn: general.faction_cn,
      gender: general.gender,
      isLord: general.is_lord,
      skills,
      assetPaths: toGeneralAssetPaths(general.paths),
    } satisfies GeneralInfo;
  });
}

export const GENERAL_CATALOG: GeneralInfo[] = buildGeneralCatalog(RAW_GENERALS_MANIFEST.generals);

export const GENERAL_MAP: Record<string, GeneralInfo> = Object.fromEntries(
  GENERAL_CATALOG.map((general) => [general.slug, general]),
);

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

const SHA_ELEMENTS: Record<string, ShaElement> = {
  wind_sha: 'wind',
  earth_sha: 'earth',
  fire_sha: 'fire',
  water_sha: 'water',
  ice_sha: 'ice',
  thunder_sha: 'thunder',
};

const BASIC_SLUGS = new Set<string>(['jiu', 'jiu_sha', 'tao', 'shan', ...Object.keys(SHA_ELEMENTS)]);

/**
 * Behavioural tags layered on top of the structural tags, keyed by card slug.
 * `01-basic-rules` turns each of these into a rule-pack predicate.
 */
const EXTRA_TAGS: Record<string, CardTag[]> = {
  jiu_sha: ['starts_challenge'],
  jue_dou: ['starts_challenge'],
  weijisifu: ['starts_challenge', 'picks_color'],
  wuzhongshengyou: ['picks_color'],
  nanmanruqin: ['picks_color'],
  le_bu_si_shu: ['turn_skip'],
  toulianghuanzhu: ['affects_hand'],
};

function buildBaseTags(def: RawHandCardAsset, kind: CardKind): CardTag[] {
  const isWild = def.type === 'wild';
  const tags: CardTag[] = [kind, isWild ? 'wild' : 'mono'];
  if (kind === 'trick') tags.push(isWild ? 'wild_trick' : 'mono_trick');

  const element = SHA_ELEMENTS[def.slug];
  if (element) {
    tags.push('sha', `element:${element}`);
  }
  tags.push(def.slug);

  const extra = EXTRA_TAGS[def.slug];
  if (extra) tags.push(...extra);
  return tags;
}

function resolveCardColor(def: RawHandCardAsset): CardColor {
  if (def.type === 'wild') return 'wild';
  if (!def.color) {
    throw new Error(`[asset-loader] monochrome card "${def.id}" has no color`);
  }
  return def.color as MonoColor;
}

const CARD_DEFS_BY_ID: Record<string, RawHandCardAsset> = Object.fromEntries(
  RAW_CARDS_MANIFEST.hand_cards.map((card) => [card.id, card]),
);

export function createCardInstance(defId: string, uid?: string): CardInstance {
  return createCardInstanceFromDef(CARD_DEFS_BY_ID[defId], defId, uid);
}

function createCardInstanceFromDef(
  def: RawHandCardAsset | undefined,
  defId: string,
  uid?: string,
): CardInstance {
  if (!def) throw new Error(`[asset-loader] unknown card definition id "${defId}"`);

  const kind: CardKind = BASIC_SLUGS.has(def.slug) ? 'basic' : 'trick';
  const element = SHA_ELEMENTS[def.slug];
  const instance: CardInstance = {
    uid: uid ?? def.id,
    defId: def.id,
    slug: def.slug,
    nameCn: def.name_cn,
    baseColor: resolveCardColor(def),
    kind,
    baseTags: buildBaseTags(def, kind),
    assetPaths: toCardAssetPaths(def.paths),
  };
  if (element) instance.element = element;
  return instance;
}

/**
 * Expands every hand-card face by its `deck_count`, in manifest order, into the
 * standard 108-card deck. Uids are `${defId}#${indexWithinDef}`.
 */
export function buildStandardDeck(): CardInstance[] {
  const deck: CardInstance[] = [];
  for (const def of RAW_CARDS_MANIFEST.hand_cards) {
    for (let index = 0; index < def.deck_count; index += 1) {
      deck.push(createCardInstanceFromDef(def, def.id, `${def.id}#${index}`));
    }
  }
  return deck;
}
