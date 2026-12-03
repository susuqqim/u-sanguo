import { create } from 'zustand';

export type TableSkin = 'linen' | 'wood';

const SKIN_STORAGE_KEY = 'u3k:table_skin';

function readStoredSkin(): TableSkin {
  if (typeof window === 'undefined') return 'linen';
  try {
    const raw = window.localStorage.getItem(SKIN_STORAGE_KEY);
    return raw === 'wood' ? 'wood' : 'linen';
  } catch {
    return 'linen';
  }
}

function writeStoredSkin(skin: TableSkin): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SKIN_STORAGE_KEY, skin);
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

function syncDocumentSkin(skin: TableSkin): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.tableSkin = skin;
}

const initialSkin = readStoredSkin();
syncDocumentSkin(initialSkin);

interface TableSkinStore {
  skin: TableSkin;
  setSkin: (skin: TableSkin) => void;
  toggleSkin: () => void;
}

export const useTableSkin = create<TableSkinStore>((set) => ({
  skin: initialSkin,
  setSkin: (skin) => {
    writeStoredSkin(skin);
    syncDocumentSkin(skin);
    set({ skin });
  },
  toggleSkin: () =>
    set((state) => {
      const next: TableSkin = state.skin === 'linen' ? 'wood' : 'linen';
      writeStoredSkin(next);
      syncDocumentSkin(next);
      return { skin: next };
    }),
}));

export const TABLE_SKIN_META: Record<
  TableSkin,
  { label: string; shortLabel: string; description: string }
> = {
  linen: {
    label: '浅米亚麻桌布',
    shortLabel: '亚麻桌布',
    description: '实木桌沿 + 浅米亚麻桌布 + 明亮自然光',
  },
  wood: {
    label: '胡桃实木桌',
    shortLabel: '胡桃实木',
    description: '整张深胡桃实木桌板 + 暖黄顶灯光晕',
  },
};

/**
 * Canonical Chinese display names for card slugs so raw English identifiers
 * never leak into table badges, combo pills, or challenge prompts.
 */
export const CARD_SLUG_CN: Record<string, string> = {
  wind_sha: '风杀',
  earth_sha: '土杀',
  fire_sha: '火杀',
  water_sha: '水杀',
  ice_sha: '冰杀',
  thunder_sha: '雷杀',
  sha: '杀',
  jiu: '酒',
  jiu_sha: '酒杀',
  tao: '桃',
  shan: '闪',
  jue_dou: '决斗',
  le_bu_si_shu: '乐不思蜀',
  dou_zhuan_xing_yi: '斗转星移',
  tie_suo_lian_huan: '铁索连环',
  wuzhongshengyou: '无中生有',
  weijisifu: '危机四伏',
  shandian: '闪电',
  wuxiekeji: '无懈可击',
  toulianghuanzhu: '偷梁换柱',
  nanmanruqin: '南蛮入侵',
};

export function cardSlugLabel(slug: string | null | undefined): string {
  if (!slug) return '卡牌';
  return CARD_SLUG_CN[slug] ?? slug;
}

export const MONO_COLOR_META: Record<
  'red' | 'yellow' | 'blue' | 'green',
  {
    cn: string;
    fullCn: string;
    hex: string;
    rgb: string;
    chipBg: string;
    chipBorder: string;
    chipText: string;
  }
> = {
  red: {
    cn: '红',
    fullCn: '红色',
    hex: '#d9383a',
    rgb: '217, 56, 58',
    chipBg: 'linear-gradient(145deg, #e2514e 0%, #b8282c 65%, #84181c 100%)',
    chipBorder: '#f4c694',
    chipText: '#fff6ea',
  },
  yellow: {
    cn: '黄',
    fullCn: '黄色',
    hex: '#d89b28',
    rgb: '216, 155, 40',
    chipBg: 'linear-gradient(145deg, #efc14f 0%, #c88b1e 65%, #8f5c0d 100%)',
    chipBorder: '#fff0c2',
    chipText: '#2c1904',
  },
  blue: {
    cn: '蓝',
    fullCn: '蓝色',
    hex: '#2e74c8',
    rgb: '46, 116, 200',
    chipBg: 'linear-gradient(145deg, #4b94e6 0%, #245ca8 65%, #163b72 100%)',
    chipBorder: '#d7e9ff',
    chipText: '#f4f9ff',
  },
  green: {
    cn: '绿',
    fullCn: '绿色',
    hex: '#278b5b',
    rgb: '39, 139, 91',
    chipBg: 'linear-gradient(145deg, #3ea974 0%, #1f744a 65%, #124b2f 100%)',
    chipBorder: '#d2f5df',
    chipText: '#f2fff7',
  },
};
