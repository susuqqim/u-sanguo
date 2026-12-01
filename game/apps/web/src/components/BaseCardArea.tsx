import type { BaseCardState, ChallengeState, Direction, MonoColor } from '@u3k/protocol';

export interface BaseCardAreaProps {
  baseCard: BaseCardState;
  challenge: ChallengeState | null;
  direction: Direction;
  deckCount: number;
  discardCount: number;
  cardBackPath: string;
  assetBaseUrl?: string;
  canDraw: boolean;
  canDeclareWushuang: boolean;
  onDraw: () => void;
  onDeclareWushuang: () => void;
}

const BASE_GLOW: Record<MonoColor | 'none', string> = {
  red: '#f87171',
  yellow: '#fbbf24',
  blue: '#60a5fa',
  green: '#34d399',
  none: '#94a3b8',
};

const COLOR_LABEL: Record<MonoColor | 'none', string> = {
  red: '红',
  yellow: '黄',
  blue: '蓝',
  green: '绿',
  none: '无',
};

function assetUrl(assetBaseUrl: string | undefined, path: string): string {
  return `${assetBaseUrl ?? ''}/${path}`;
}

/**
 * Table centre: deck, current base card with its dynamic colour halo, flow
 * direction indicator, challenge (决战/决斗) banner and the Wushuang declaration.
 */
export function BaseCardArea({
  baseCard,
  challenge,
  direction,
  deckCount,
  discardCount,
  cardBackPath,
  assetBaseUrl,
  canDraw,
  canDeclareWushuang,
  onDraw,
  onDeclareWushuang,
}: BaseCardAreaProps) {
  const glowColor = BASE_GLOW[baseCard.effectiveColor ?? 'none'];
  const isCw = direction === 'cw';
  const challengeActive = challenge?.active === true;

  return (
    <section aria-label="牌桌中央区" className="relative flex flex-col items-center gap-4">
      <style>{`
        @keyframes u3k-halo-pulse {
          0%, 100% { opacity: .55; transform: scale(.97); }
          50%      { opacity: 1;   transform: scale(1.03); }
        }
        @keyframes u3k-flow-spin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
        @keyframes u3k-flame-flicker {
          0%, 100% { transform: translateY(0) scale(1); filter: brightness(1); }
          35%      { transform: translateY(-1px) scale(1.03); filter: brightness(1.18); }
          70%      { transform: translateY(0) scale(.99); filter: brightness(.94); }
        }
        @keyframes u3k-wushuang-sheen {
          0%, 100% { box-shadow: 0 0 0 rgba(251,191,36,0), 0 0 14px rgba(251,191,36,.45); }
          50%      { box-shadow: 0 0 0 4px rgba(251,191,36,.18), 0 0 32px rgba(251,191,36,.85); }
        }
        @media (prefers-reduced-motion: reduce) {
          .u3k-anim { animation: none !important; }
        }
      `}</style>

      {/* 决战 / 决斗 烈焰徽章 */}
      {challengeActive && challenge && (
        <div className="u3k-anim z-20 flex items-center gap-2 rounded-full border border-red-400/70 bg-gradient-to-r from-red-700/90 via-orange-600/90 to-red-700/90 px-4 py-1.5 shadow-[0_0_26px_rgba(248,113,113,0.75)]">
          <span
            aria-hidden="true"
            className="u3k-anim text-lg leading-none"
            style={{ animation: 'u3k-flame-flicker 1.1s ease-in-out infinite' }}
          >
            🔥
          </span>
          <span className="text-sm font-black tracking-[0.2em] text-amber-50 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]">
            {challenge.kind === 'duel' ? '决斗' : '决战'} +{challenge.penalty}
          </span>
          <span className="rounded-full bg-black/35 px-2 py-0.5 text-[11px] text-amber-100/90">
            {challenge.onlyWeijisifuAllowed ? '仅可跟危机四伏/闪' : `需跟同色/${challenge.lastCardSlug}`}
          </span>
        </div>
      )}

      <div className="relative flex items-center justify-center gap-6 sm:gap-10">
        {/* 弃牌堆 */}
        <div className="flex flex-col items-center gap-2">
          <div className="relative h-[112px] w-20">
            <div className="absolute inset-0 translate-x-1.5 -translate-y-1 rotate-[6deg] rounded-lg border border-slate-600/60 bg-slate-800/60" />
            <div className="absolute inset-0 rotate-[2deg] rounded-lg border border-slate-500/60 bg-slate-700/50" />
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 rounded-lg border border-slate-400/50 bg-slate-900/80 text-slate-300">
              <span className="text-[11px] tracking-widest text-slate-400">弃牌</span>
              <span className="text-xl font-bold tabular-nums">{discardCount}</span>
            </div>
          </div>
          <span className="text-[11px] tracking-widest text-slate-500">弃牌堆</span>
        </div>

        {/* 基准牌 + 动态基准色光环 */}
        <div className="relative">
          <div
            aria-hidden="true"
            className="u3k-anim pointer-events-none absolute -inset-6 rounded-[32px]"
            style={{
              animation: 'u3k-halo-pulse 2.8s ease-in-out infinite',
              boxShadow: `0 0 0 2px ${glowColor}cc, 0 0 34px 10px ${glowColor}66, inset 0 0 26px ${glowColor}33`,
            }}
          />

          <div className="relative aspect-[5/7] w-[124px] sm:w-[140px]">
            {baseCard.card ? (
              <img
                src={assetUrl(assetBaseUrl, baseCard.card.assetPaths.webp1x)}
                alt={`当前基准牌：${baseCard.card.nameCn}`}
                draggable={false}
                className="h-full w-full object-contain drop-shadow-[0_10px_18px_rgba(0,0,0,0.6)]"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-slate-500/70 text-center">
                <span className="text-[11px] tracking-widest text-slate-400">基准牌</span>
                <span className="text-xs text-slate-500">待定</span>
              </div>
            )}

            {/* 吕布【无双】仅留色徽章 */}
            {baseCard.card && !baseCard.matchContent && (
              <span
                className="absolute -left-2 -top-2 rounded-full border border-fuchsia-300/80 bg-fuchsia-700/90 px-2 py-0.5 text-[10px] font-bold tracking-widest text-fuchsia-50 shadow-[0_0_14px_rgba(232,121,249,0.7)]"
                title="吕布【无双】：仅颜色生效，牌面内容无效"
              >
                仅留色
              </span>
            )}
          </div>

          <div className="mt-2 flex items-center justify-center gap-1.5 text-[11px] tracking-widest text-slate-400">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: glowColor, boxShadow: `0 0 8px ${glowColor}` }}
            />
            <span>
              基准色 · {COLOR_LABEL[baseCard.effectiveColor ?? 'none']}
              {!baseCard.matchContent ? '（仅色）' : ''}
            </span>
          </div>
        </div>

        {/* 牌堆（可点击摸牌） */}
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            disabled={!canDraw}
            onClick={onDraw}
            aria-label={canDraw ? `摸牌，剩余 ${deckCount} 张` : `牌堆剩余 ${deckCount} 张，当前不可摸牌`}
            className={[
              'group relative h-[112px] w-20 rounded-lg transition-transform duration-200',
              canDraw
                ? 'cursor-pointer hover:-translate-y-1.5 hover:scale-[1.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300'
                : 'cursor-not-allowed opacity-60',
            ].join(' ')}
          >
            <img
              src={assetUrl(assetBaseUrl, cardBackPath)}
              alt="牌堆"
              draggable={false}
              className={[
                'h-full w-full rounded-lg object-cover transition-shadow duration-200',
                canDraw
                  ? 'shadow-[0_0_18px_rgba(52,211,153,0.45)] group-hover:shadow-[0_0_30px_rgba(52,211,153,0.8)]'
                  : 'shadow-[0_6px_12px_rgba(0,0,0,0.6)]',
              ].join(' ')}
            />
            <span className="absolute -bottom-2 -right-2 min-w-8 rounded-full border border-amber-300/70 bg-slate-950/95 px-2 py-0.5 text-center text-xs font-bold tabular-nums text-amber-200 shadow-[0_0_10px_rgba(0,0,0,0.7)]">
              {deckCount}
            </span>
          </button>
          <span
            className={`text-[11px] tracking-widest ${canDraw ? 'text-emerald-300' : 'text-slate-500'}`}
          >
            {canDraw ? '点击摸牌' : '牌堆'}
          </span>
        </div>

        {/* 顺 / 逆时针流向指示器 */}
        <div className="absolute -right-2 -top-3 flex flex-col items-center gap-1 sm:-right-6">
          <div
            className="relative h-11 w-11 rounded-full border border-cyan-300/40 bg-slate-950/70 shadow-[0_0_14px_rgba(34,211,238,0.35)]"
            title={isCw ? '顺时针' : '逆时针'}
          >
            <svg
              viewBox="0 0 48 48"
              className="u3k-anim h-full w-full"
              style={{
                animation: `u3k-flow-spin ${isCw ? '3.6s' : '3.6s'} linear infinite`,
                animationDirection: isCw ? 'normal' : 'reverse',
              }}
              aria-hidden="true"
            >
              <path
                d="M24 7a17 17 0 1 1-15.4 10"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                className="text-cyan-300"
              />
              <path d="M24 2.5 30 8l-6 5.5z" fill="currentColor" className="text-cyan-300" />
              <circle cx="24" cy="24" r="3" className="fill-cyan-200/80" />
            </svg>
          </div>
          <span className="text-[10px] tracking-widest text-cyan-300/80">
            {isCw ? '顺时针' : '逆时针'}
          </span>
        </div>
      </div>

      {/* 【无双！】宣告 */}
      <button
        type="button"
        disabled={!canDeclareWushuang}
        onClick={onDeclareWushuang}
        aria-label="宣告无双"
        className={[
          'u3k-anim group relative mt-1 flex items-center gap-2 rounded-xl border px-7 py-2.5 text-base font-black tracking-[0.28em] transition-all duration-200',
          canDeclareWushuang
            ? 'border-amber-200 bg-gradient-to-r from-amber-500 via-yellow-400 to-amber-500 text-slate-900 hover:scale-[1.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-200'
            : 'cursor-not-allowed border-slate-700 bg-slate-800/70 text-slate-500',
        ].join(' ')}
        style={canDeclareWushuang ? { animation: 'u3k-wushuang-sheen 1.5s ease-in-out infinite' } : undefined}
      >
        <span aria-hidden="true" className={canDeclareWushuang ? 'text-lg' : 'text-lg opacity-50'}>
          ⚔
        </span>
        <span>无双！</span>
        <span
          className={`text-[10px] font-medium tracking-normal ${
            canDeclareWushuang ? 'text-slate-800/80' : 'text-slate-600'
          }`}
        >
          {canDeclareWushuang ? '抢先宣告' : '暂不可宣告'}
        </span>
      </button>
    </section>
  );
}

export default BaseCardArea;
