import type { CardColor } from '@u3k/protocol';
import { CARD_BACK_ASSET, GENERAL_MAP } from '@u3k/rules-pack';

/** Card-art resolution tier used by the pipeline (`375x525` vs `750x1050`). */
export type AssetTier = '1x' | '2x';

/** Public path the Vite dev middleware / static host serves pipeline output from. */
export const DEFAULT_ASSET_BASE_PATH = '/assets/cards';

/**
 * Tailwind class bundle for one card colour. Classes are kept as static strings
 * (never constructed dynamically) so Tailwind's scanner can see every utility.
 */
export interface ColorTheme {
  key: CardColor;
  /** Display name used in prompts / legends, e.g. "红色". */
  nameCn: string;
  /** Compact name used inside badges, e.g. "红". */
  shortNameCn: string;
  hex: string;
  textClass: string;
  bgClass: string;
  softBgClass: string;
  borderClass: string;
  ringClass: string;
  gradientClass: string;
  glowClass: string;
  badgeClass: string;
}

/** 红 / 黄 / 蓝 / 绿 / 多色 (wild) themes shared by table, hand and lobby UIs. */
export const COLOR_THEME_MAP: Record<CardColor, ColorTheme> = {
  red: {
    key: 'red',
    nameCn: '红色',
    shortNameCn: '红',
    hex: '#e2434b',
    textClass: 'text-red-300',
    bgClass: 'bg-red-500',
    softBgClass: 'bg-red-500/15',
    borderClass: 'border-red-400/60',
    ringClass: 'ring-red-400/70',
    gradientClass: 'bg-linear-to-br from-red-600 to-rose-500',
    glowClass: 'shadow-red-500/40',
    badgeClass: 'bg-red-500 text-white',
  },
  yellow: {
    key: 'yellow',
    nameCn: '黄色',
    shortNameCn: '黄',
    hex: '#e9b949',
    textClass: 'text-amber-300',
    bgClass: 'bg-amber-400',
    softBgClass: 'bg-amber-400/15',
    borderClass: 'border-amber-300/60',
    ringClass: 'ring-amber-300/70',
    gradientClass: 'bg-linear-to-br from-amber-500 to-yellow-300',
    glowClass: 'shadow-amber-400/40',
    badgeClass: 'bg-amber-400 text-slate-950',
  },
  blue: {
    key: 'blue',
    nameCn: '蓝色',
    shortNameCn: '蓝',
    hex: '#3b82f6',
    textClass: 'text-sky-300',
    bgClass: 'bg-sky-500',
    softBgClass: 'bg-sky-500/15',
    borderClass: 'border-sky-400/60',
    ringClass: 'ring-sky-400/70',
    gradientClass: 'bg-linear-to-br from-sky-600 to-blue-400',
    glowClass: 'shadow-sky-500/40',
    badgeClass: 'bg-sky-500 text-white',
  },
  green: {
    key: 'green',
    nameCn: '绿色',
    shortNameCn: '绿',
    hex: '#22c55e',
    textClass: 'text-emerald-300',
    bgClass: 'bg-emerald-500',
    softBgClass: 'bg-emerald-500/15',
    borderClass: 'border-emerald-400/60',
    ringClass: 'ring-emerald-400/70',
    gradientClass: 'bg-linear-to-br from-emerald-600 to-lime-400',
    glowClass: 'shadow-emerald-500/40',
    badgeClass: 'bg-emerald-500 text-slate-950',
  },
  wild: {
    key: 'wild',
    nameCn: '多色',
    shortNameCn: '多',
    hex: '#a855f7',
    textClass: 'text-fuchsia-300',
    bgClass: 'bg-slate-800',
    softBgClass: 'bg-fuchsia-500/15',
    borderClass: 'border-fuchsia-400/60',
    ringClass: 'ring-fuchsia-400/70',
    gradientClass: 'bg-linear-to-br from-red-500 via-amber-400 to-sky-500',
    glowClass: 'shadow-fuchsia-500/40',
    badgeClass: 'bg-linear-to-r from-red-500 via-amber-400 to-sky-500 text-slate-950',
  },
};

/** Stable lookup that treats a missing colour as the wild/multi-colour theme. */
export function getColorTheme(color?: CardColor | null): ColorTheme {
  return COLOR_THEME_MAP[color ?? 'wild'] ?? COLOR_THEME_MAP.wild;
}

const ABSOLUTE_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function isAbsoluteUrl(value: string): boolean {
  return ABSOLUTE_URL_RE.test(value);
}

/**
 * Reduce a configured room-server URL to an absolute origin. Relative values
 * (`''`, `/ws`) mean "same origin as the web app" and therefore return null.
 */
function resolveServerOrigin(serverUrl?: string): string | null {
  if (!serverUrl) return null;
  const trimmed = serverUrl.trim();
  if (trimmed === '') return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.protocol}//${parsed.host}`;
    }
    if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
      return `${parsed.protocol === 'wss:' ? 'https:' : 'http:'}//${parsed.host}`;
    }
    return null;
  } catch {
    // Not an absolute URL — fall through to tolerant handling.
  }

  if (trimmed.startsWith('//')) return trimmed.replace(/\/+$/, '');
  if (trimmed.startsWith('/')) return null;

  const host = trimmed.replace(/^\/+/, '').split('/')[0];
  return host ? `//${host}` : null;
}

/**
 * Base URL for card/general art.
 *
 * Defaults to the same-origin `/assets/cards` served by Vite (dev middleware)
 * or the production static host. When a remote room server is configured its
 * origin is used instead, so assets travel with that deployment.
 */
export function getAssetBaseUrl(serverUrl?: string): string {
  const origin = resolveServerOrigin(serverUrl);
  return origin ? `${origin}${DEFAULT_ASSET_BASE_PATH}` : DEFAULT_ASSET_BASE_PATH;
}

/** Normalise manifest paths: `\` → `/`, collapse leading/duplicate slashes. */
function normalizeRelPath(relPath: string): string {
  return relPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

/** Join a manifest-relative path (`webp-1x/card_back.webp`) onto the asset base. */
export function cardAssetUrl(relPath: string, serverUrl?: string): string {
  const trimmed = relPath.trim();
  if (trimmed === '') return getAssetBaseUrl(serverUrl);
  if (isAbsoluteUrl(trimmed) || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }
  return `${getAssetBaseUrl(serverUrl)}/${normalizeRelPath(trimmed)}`;
}

/** URL of the shared card back at the requested resolution. */
export function getCardBackUrl(tier: AssetTier = '1x', serverUrl?: string): string {
  return cardAssetUrl(tier === '2x' ? CARD_BACK_ASSET.webp2x : CARD_BACK_ASSET.webp1x, serverUrl);
}

function requireGeneral(slug: string) {
  const general = GENERAL_MAP[slug];
  if (!general) throw new Error(`[assetUrl] unknown general slug "${slug}"`);
  return general;
}

/** Circular/square portrait WebP for a general (`portraits-webp/<slug>.webp`). */
export function getGeneralPortraitUrl(slug: string, serverUrl?: string): string {
  return cardAssetUrl(requireGeneral(slug).assetPaths.portraitWebp, serverUrl);
}

/** Full general card face WebP at the requested resolution. */
export function getGeneralCardUrl(
  slug: string,
  tier: AssetTier = '1x',
  serverUrl?: string,
): string {
  const paths = requireGeneral(slug).assetPaths;
  return cardAssetUrl(tier === '2x' ? paths.webp2x : paths.webp1x, serverUrl);
}
