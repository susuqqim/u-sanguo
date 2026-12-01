import { describe, expect, it } from 'vitest';

import {
  CARD_BACK_ASSET,
  GENERAL_CATALOG,
  GENERAL_MAP,
  IDENTITY_ASSETS,
  RAW_CARDS_MANIFEST,
  RAW_GENERALS_MANIFEST,
  buildStandardDeck,
  createCardInstance,
} from '../asset-loader.js';

describe('raw manifests', () => {
  it('exposes the card manifest per the RawCardsManifest contract', () => {
    expect(RAW_CARDS_MANIFEST.stats.hand_deck_total).toBe(108);
    expect(RAW_CARDS_MANIFEST.hand_cards.length).toBeGreaterThan(0);
    expect(RAW_CARDS_MANIFEST.identity_cards).toHaveLength(4);
    expect(RAW_CARDS_MANIFEST.card_back.paths.webp_1x).toBe('webp-1x/card_back.webp');
  });

  it('exposes 32 generals, 4 of them lords', () => {
    expect(RAW_GENERALS_MANIFEST.counts.total).toBe(32);
    expect(RAW_GENERALS_MANIFEST.generals).toHaveLength(32);
    expect(RAW_GENERALS_MANIFEST.generals.filter((g) => g.is_lord)).toHaveLength(4);
  });
});

describe('static assets', () => {
  it('maps identity roles to camps and paths', () => {
    expect(Object.keys(IDENTITY_ASSETS).sort()).toEqual(['fanzei', 'neijian', 'zhongchen', 'zhugong']);
    expect(IDENTITY_ASSETS.zhugong).toEqual({
      nameCn: '主公',
      camp: 'warm',
      paths: {
        webp1x: 'webp-1x/identity_zhugong.webp',
        webp2x: 'webp-2x/identity_zhugong.webp',
        png2x: 'png-2x/identity_zhugong.png',
      },
    });
    expect(IDENTITY_ASSETS.zhongchen.camp).toBe('warm');
    expect(IDENTITY_ASSETS.neijian.camp).toBe('cold');
    expect(IDENTITY_ASSETS.fanzei.camp).toBe('cold');
  });

  it('exposes the shared card back', () => {
    expect(CARD_BACK_ASSET).toEqual({
      webp1x: 'webp-1x/card_back.webp',
      webp2x: 'webp-2x/card_back.webp',
      png2x: 'png-2x/card_back.png',
    });
  });
});

describe('general catalog', () => {
  it('has one entry per general, indexed by slug', () => {
    expect(GENERAL_CATALOG).toHaveLength(32);
    expect(Object.keys(GENERAL_MAP)).toHaveLength(32);
    expect(GENERAL_MAP.caocao?.nameCn).toBe('曹操');
    expect(GENERAL_MAP.caocao?.isLord).toBe(true);
    expect(GENERAL_MAP.gaoshun?.faction).toBe('qun');
  });

  it('prefixes general asset paths with generals/', () => {
    expect(GENERAL_MAP.caocao?.assetPaths).toEqual({
      webp1x: 'generals/webp-1x/caocao.webp',
      webp2x: 'generals/webp-2x/caocao.webp',
      png2x: 'generals/png-2x/caocao.png',
      portraitWebp: 'generals/portraits-webp/caocao.webp',
      artWebp: 'generals/art-webp/caocao.webp',
    });
  });

  it('assigns the canonical deterministic skill ids', () => {
    const skillIds = GENERAL_CATALOG.flatMap((general) => general.skills.map((skill) => skill.id));

    expect(skillIds).toHaveLength(47);
    expect(new Set(skillIds).size).toBe(47);
    expect(skillIds).toEqual(
      expect.arrayContaining([
        'caocao.jianxiong',
        'caocao.hujia',
        'xiahoudun.ganglie',
        'zhangliao.tuxi',
        'xuchu.luoyi',
        'guojia.tiandu',
        'guojia.yiji',
        'zhenji.qingguo',
        'zhenji.luoshen',
        'xiahouyuan.shensu',
        'caoren.jushou',
        'liubei.rende',
        'liubei.jijiang',
        'guanyu.wusheng',
        'zhangfei.paoxiao',
        'zhugeliang.guanxing',
        'zhugeliang.kongcheng',
        'zhaoyun.longdan',
        'huangyueying.jizhi',
        'huangyueying.qicai',
        'weiyan.kuanggu',
        'menghuo.huoshou',
        'menghuo.zaiqi',
        'sunquan.zhiheng',
        'sunquan.jiuyuan',
        'ganning.qixi',
        'lvmeng.botu',
        'huanggai.kurou',
        'zhouyu.yingzi',
        'zhouyu.fanjian',
        'daqiao.guose',
        'daqiao.liuli',
        'luxun.lianying',
        'luxun.qianxun',
        'zhoutai.buqu',
        'huatuo.qingnang',
        'huatuo.jijiu',
        'lvbu.wushuang',
        'diaochan.lijian',
        'diaochan.biyue',
        'yuanshao.luanji',
        'yuanshao.xueyi',
        'yanliangwenchou.shuangxiong',
        'jiaxu.weimu',
        'pangde.mengjin',
        'gaoshun.xianzhen',
        'gaoshun.jinjiu',
      ]),
    );
  });

  it('keeps every skill id namespaced to its general and ordered like the manifest', () => {
    for (const general of GENERAL_CATALOG) {
      const raw = RAW_GENERALS_MANIFEST.generals.find((entry) => entry.slug === general.slug);
      expect(raw).toBeDefined();
      expect(general.skills.map((skill) => skill.name)).toEqual(raw?.skills.map((skill) => skill.name));
      for (const skill of general.skills) {
        expect(skill.id.startsWith(`${general.slug}.`)).toBe(true);
        expect(skill.id.split('.')[1]).toMatch(/^[a-z]+$/);
        expect(skill.name).not.toBe('');
        expect(skill.desc).not.toBe('');
      }
    }
  });
});

describe('createCardInstance', () => {
  it('builds a monochrome elemental sha', () => {
    const card = createCardInstance('wind_sha_red');
    expect(card).toEqual({
      uid: 'wind_sha_red',
      defId: 'wind_sha_red',
      slug: 'wind_sha',
      nameCn: '风杀',
      baseColor: 'red',
      kind: 'basic',
      element: 'wind',
      baseTags: ['basic', 'mono', 'sha', 'element:wind', 'wind_sha'],
      assetPaths: {
        webp1x: 'webp-1x/wind_sha_red.webp',
        webp2x: 'webp-2x/wind_sha_red.webp',
        png2x: 'png-2x/wind_sha_red.png',
      },
    });
  });

  it('builds a wild trick with its behaviour tags', () => {
    const card = createCardInstance('wuxiekeji_wild');
    expect(card.baseColor).toBe('wild');
    expect(card.kind).toBe('trick');
    expect(card.element).toBeUndefined();
    expect(card.baseTags).toEqual(['trick', 'wild', 'wild_trick', 'wuxiekeji']);
  });

  it('accepts an explicit uid', () => {
    expect(createCardInstance('tao_green', 'custom').uid).toBe('custom');
  });

  it('tags challenge / colour-picking / skip tricks', () => {
    expect(createCardInstance('jue_dou_red').baseTags).toEqual([
      'trick',
      'mono',
      'mono_trick',
      'jue_dou',
      'starts_challenge',
    ]);
    expect(createCardInstance('le_bu_si_shu_blue').baseTags).toEqual([
      'trick',
      'mono',
      'mono_trick',
      'le_bu_si_shu',
      'turn_skip',
    ]);
    expect(createCardInstance('toulianghuanzhu_wild').baseTags).toEqual([
      'trick',
      'wild',
      'wild_trick',
      'toulianghuanzhu',
      'affects_hand',
    ]);
    expect(createCardInstance('weijisifu_wild').baseTags).toEqual([
      'trick',
      'wild',
      'wild_trick',
      'weijisifu',
      'starts_challenge',
      'picks_color',
    ]);
    expect(createCardInstance('nanmanruqin_wild').baseTags).toContain('picks_color');
    expect(createCardInstance('wuzhongshengyou_wild').baseTags).toContain('picks_color');
  });

  it('tags basic wine / peach / dodge', () => {
    expect(createCardInstance('jiu_sha_green').baseTags).toEqual([
      'basic',
      'mono',
      'jiu_sha',
      'starts_challenge',
    ]);
    expect(createCardInstance('tao_yellow').baseTags).toEqual(['basic', 'mono', 'tao']);
    expect(createCardInstance('shan_wild').baseTags).toEqual(['basic', 'wild', 'shan']);
  });

  it('throws for unknown definition ids', () => {
    expect(() => createCardInstance('nope_wild')).toThrow(/unknown card definition/);
  });
});

describe('buildStandardDeck', () => {
  const deck = buildStandardDeck();

  it('expands to exactly 108 cards with unique uids', () => {
    expect(deck).toHaveLength(108);
    expect(new Set(deck.map((card) => card.uid)).size).toBe(108);
  });

  it('honours each face deck_count and manifest order', () => {
    const counts = new Map<string, number>();
    for (const card of deck) counts.set(card.defId, (counts.get(card.defId) ?? 0) + 1);
    for (const def of RAW_CARDS_MANIFEST.hand_cards) {
      expect(counts.get(def.id)).toBe(def.deck_count);
    }
    expect(deck.slice(0, 2).map((card) => card.uid)).toEqual(['wind_sha_yellow#0', 'wind_sha_yellow#1']);
    expect(deck[deck.length - 1]?.defId).toBe('nanmanruqin_wild');
  });

  it('covers 48 elemental sha, 16 wild and 92 monochrome cards', () => {
    expect(deck.filter((card) => card.element)).toHaveLength(48);
    expect(deck.filter((card) => card.baseColor === 'wild')).toHaveLength(16);
    expect(deck.filter((card) => card.baseColor !== 'wild')).toHaveLength(92);
    expect(new Set(deck.filter((card) => card.element).map((card) => card.element)).size).toBe(6);
  });

  it('keeps every card internally consistent', () => {
    for (const card of deck) {
      expect(card.uid.startsWith(`${card.defId}#`)).toBe(true);
      expect(card.baseTags[0]).toBe(card.kind);
      expect(card.baseTags).toContain(card.baseColor === 'wild' ? 'wild' : 'mono');
      if (!card.element) expect(card.baseTags).toContain(card.slug);
      expect(card.assetPaths.webp1x.length).toBeGreaterThan(0);
      expect(card.assetPaths.webp2x.length).toBeGreaterThan(0);
      expect(card.assetPaths.png2x.length).toBeGreaterThan(0);
      if (card.element) {
        expect(card.baseTags).toContain(`element:${card.element}`);
        expect(card.baseTags).toContain('sha');
        expect(card.kind).toBe('basic');
      }
    }
  });

  it('returns an independent array on every call', () => {
    expect(buildStandardDeck()).not.toBe(buildStandardDeck());
  });
});
