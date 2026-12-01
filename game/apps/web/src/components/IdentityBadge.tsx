import { useState } from 'react';
import { Lock } from 'lucide-react';
import type { IdentityCamp, IdentityRole } from '@u3k/protocol';
import { IDENTITY_ASSETS } from '@u3k/rules-pack';
import { cardAssetUrl } from '../lib/assetUrl';

export interface IdentityBadgeProps {
  identity?: IdentityRole | null;
  revealed?: boolean;
  isSelf?: boolean;
  size?: 'sm' | 'md';
}

interface IdentityMeta {
  /** 身份中文名 */
  label: string;
  /** 印章单字 */
  seal: string;
  camp: IdentityCamp;
  campLabel: string;
  /** 缩略图失败时的纯 CSS 徽章 */
  fallbackClass: string;
  /** 明置徽章外框 / 光泽 */
  frameClass: string;
  glowClass: string;
  textClass: string;
}

const IDENTITY_META: Record<IdentityRole, IdentityMeta> = {
  zhugong: {
    label: '主公',
    seal: '主',
    camp: 'warm',
    campLabel: '暖色',
    fallbackClass: 'bg-gradient-to-br from-amber-400 via-yellow-300 to-amber-600 text-stone-950',
    frameClass: 'border-amber-300/70 shadow-[0_0_18px_-4px_rgba(251,191,36,0.75)]',
    glowClass: 'from-amber-400/25',
    textClass: 'text-amber-100',
  },
  zhongchen: {
    label: '忠臣',
    seal: '忠',
    camp: 'warm',
    campLabel: '暖色',
    fallbackClass: 'bg-gradient-to-br from-rose-500 via-orange-500 to-amber-600 text-orange-50',
    frameClass: 'border-rose-300/60 shadow-[0_0_16px_-5px_rgba(251,113,133,0.7)]',
    glowClass: 'from-rose-400/25',
    textClass: 'text-rose-100',
  },
  fanzei: {
    label: '反贼',
    seal: '反',
    camp: 'cold',
    campLabel: '冷色',
    fallbackClass: 'bg-gradient-to-br from-indigo-500 via-blue-600 to-sky-700 text-sky-50',
    frameClass: 'border-indigo-300/60 shadow-[0_0_16px_-5px_rgba(99,102,241,0.7)]',
    glowClass: 'from-indigo-400/25',
    textClass: 'text-indigo-100',
  },
  neijian: {
    label: '内奸',
    seal: '内',
    camp: 'cold',
    campLabel: '冷色',
    fallbackClass: 'bg-gradient-to-br from-violet-600 via-purple-600 to-fuchsia-700 text-violet-50',
    frameClass: 'border-violet-300/60 shadow-[0_0_16px_-5px_rgba(167,139,250,0.7)]',
    glowClass: 'from-violet-400/25',
    textClass: 'text-violet-100',
  },
};

const CAMP_CHIP: Record<IdentityCamp, string> = {
  warm: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
  cold: 'border-indigo-400/40 bg-indigo-500/15 text-indigo-200',
};

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

/**
 * 身份徽章：明置时展示身份牌缩略图 + 阵营标；未公开时展示「暗置身份」印章。
 * 身份牌图片加载失败会自动回退到纯 CSS 渐变徽章。
 */
export function IdentityBadge({
  identity,
  revealed = false,
  isSelf = false,
  size = 'md',
}: IdentityBadgeProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const meta = identity ? IDENTITY_META[identity] : null;
  const visible = Boolean(identity) && Boolean(meta) && (revealed || isSelf);
  const isSmall = size === 'sm';

  if (!visible || !meta || !identity) {
    return (
      <span
        className={cx(
          'inline-flex select-none items-center rounded-lg border border-stone-700/80 bg-stone-900/80',
          isSmall ? 'gap-1 px-1 py-0.5' : 'gap-2 px-2 py-1.5',
        )}
        title="身份未公开"
        aria-label="暗置身份"
      >
        <span
          className={cx(
            'relative flex shrink-0 -rotate-3 items-center justify-center rounded-[4px] border-2 border-amber-800/50 bg-stone-950/90 text-amber-700/80',
            isSmall ? 'h-4 w-4' : 'h-9 w-9',
          )}
        >
          <span className="pointer-events-none absolute inset-0.5 rounded-[2px] border border-amber-800/30" />
          <Lock className={isSmall ? 'h-2 w-2' : 'h-3.5 w-3.5'} aria-hidden="true" />
        </span>
        <span className={cx('leading-tight', isSmall ? 'text-[10px]' : 'text-left')}>
          <span className="block font-semibold tracking-wide text-stone-300">暗置身份</span>
          {!isSmall && (
            <span className="block text-[9px] tracking-[0.25em] text-stone-500">未公开</span>
          )}
        </span>
      </span>
    );
  }

  const assetUrl = cardAssetUrl(IDENTITY_ASSETS[identity].paths.webp1x);
  const showImage = failedUrl !== assetUrl;

  return (
    <span
      className={cx(
        'inline-flex select-none items-center rounded-lg border bg-stone-950/85',
        meta.frameClass,
        isSmall ? 'gap-1.5 px-1 py-0.5' : 'gap-2 px-1.5 py-1.5',
      )}
      title={`身份：${meta.label}（${meta.campLabel}阵营）`}
      aria-label={`身份 ${meta.label}`}
    >
      {showImage ? (
        <img
          src={assetUrl}
          alt={`${meta.label}身份牌`}
          draggable={false}
          onError={() => setFailedUrl(assetUrl)}
          className={cx(
            'shrink-0 rounded-[3px] object-cover',
            isSmall ? 'h-6 w-[17px]' : 'h-[54px] w-[38px]',
          )}
        />
      ) : (
        <span
          className={cx(
            'flex shrink-0 items-center justify-center rounded-[3px] font-black',
            meta.fallbackClass,
            isSmall ? 'h-6 w-[17px] text-[10px]' : 'h-[54px] w-[38px] text-xl',
          )}
          aria-hidden="true"
        >
          {meta.seal}
        </span>
      )}

      <span className={cx('flex flex-col leading-tight', meta.textClass)}>
        <span className={cx('font-bold tracking-widest', isSmall ? 'text-[10px]' : 'text-sm')}>
          {meta.label}
        </span>
        <span
          className={cx(
            'mt-0.5 self-start rounded border px-1 py-px font-semibold',
            CAMP_CHIP[meta.camp],
            isSmall ? 'text-[8px]' : 'text-[9px]',
          )}
        >
          {meta.campLabel}
        </span>
        {!isSmall && isSelf && (
          <span className="mt-0.5 text-[9px] text-stone-400">自己</span>
        )}
      </span>
    </span>
  );
}

export default IdentityBadge;
