import { useState } from 'react';
import { motion } from 'framer-motion';
import { Crown, Hand, LogOut, RotateCcw, ScrollText, Trophy } from 'lucide-react';
import type { PlayerPublicView, WinnerInfo } from '@u3k/protocol';
import { cardAssetUrl } from '../lib/assetUrl';
import { IdentityBadge } from './IdentityBadge';

/** 结算胜方（协议层 WinnerInfo 的语义别名）。 */
export type MatchWinner = WinnerInfo;
/** 结算时的玩家公开视图（协议层 PlayerPublicView 的语义别名）。 */
export type MaskedPlayerView = PlayerPublicView;

export interface VictoryBannerProps {
  winner: MatchWinner | null;
  players: MaskedPlayerView[];
  onReturnLobby?: () => void;
  onPlayAgain?: () => void;
}

const REASON_LABELS: Record<string, string> = {
  empty_hand: '率先清空手牌，赢得对局',
  buqu: '周泰【不屈】集齐四色不屈标记',
  botu: '吕蒙【博图】连破牌堆，奠定胜局',
  identity_camp: '敌对阵营全员离场',
};

const CAMP_TITLES: Record<string, string> = {
  warm: '暖色阵营大胜',
  cold: '冷色阵营大胜',
};

const CAMP_TAG: Record<string, string> = {
  warm: 'border-amber-400/40 bg-amber-500/15 text-amber-200',
  cold: 'border-indigo-400/40 bg-indigo-500/15 text-indigo-200',
};

const MODE_LABELS: Record<string, string> = {
  uno: 'UNO 模式',
  identity_team: '身份场',
};

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

function PlayerEmblem(props: { player: PlayerPublicView; highlight: boolean }) {
  const { player, highlight } = props;
  const [imageFailed, setImageFailed] = useState(false);
  const general = player.general;
  const monogram = general?.nameCn?.slice(0, 1) ?? player.name.slice(0, 1) ?? '?';

  return (
    <span
      className={cx(
        'relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border text-sm font-bold',
        highlight
          ? 'border-amber-300/70 bg-amber-500/15 text-amber-100 shadow-[0_0_18px_-6px_rgba(251,191,36,0.8)]'
          : 'border-slate-700 bg-slate-800/80 text-slate-300',
      )}
      aria-hidden="true"
    >
      {general && !imageFailed ? (
        <img
          src={cardAssetUrl(general.assetPaths.portraitWebp)}
          alt=""
          draggable={false}
          onError={() => setImageFailed(true)}
          className={cx(
            'h-full w-full object-cover',
            (player.hasLeftGame || player.isFlipped) && 'opacity-40 grayscale',
          )}
        />
      ) : (
        <span>{monogram}</span>
      )}
      {player.isChained && (
        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-zinc-500/80" />
      )}
    </span>
  );
}

/**
 * 对局结算胜利横幅：暗金国风弹窗，展示胜方标题、原因与全员最终状态。
 * `winner` 为空时不渲染任何内容。
 */
export function VictoryBanner({
  winner,
  players,
  onReturnLobby,
  onPlayAgain,
}: VictoryBannerProps) {
  if (!winner) return null;

  const orderedPlayers = [...players].sort((a, b) => a.seatIndex - b.seatIndex);
  const winningSet = new Set(winner.winnerIds);

  const winnerNames = orderedPlayers
    .filter((player) => winningSet.has(player.id))
    .map((player) => player.general?.nameCn ?? player.name);

  const title = winner.winningCamp
    ? CAMP_TITLES[winner.winningCamp] ?? '对局结束'
    : '无双夺魁';
  const reasonText = REASON_LABELS[winner.reason] ?? winner.reason;
  const modeLabel = MODE_LABELS[winner.mode] ?? winner.mode;
  const campLabel =
    winner.winningCamp === 'warm' ? '暖色阵营' : winner.winningCamp === 'cold' ? '冷色阵营' : null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="对局结算"
    >
      <div className="absolute inset-0 bg-stone-950/85 backdrop-blur-sm" />

      <motion.div
        initial={{ opacity: 0, scale: 0.92, y: 24 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 220, damping: 22 }}
        className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-amber-400/40 bg-gradient-to-b from-[#241b0e] via-[#14100a] to-[#0b0906] shadow-[0_0_90px_rgba(251,191,36,0.22)]"
      >
        <div className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-[radial-gradient(ellipse_at_top,rgba(251,191,36,0.32),transparent_70%)]" />
        <div className="pointer-events-none absolute inset-0 rounded-3xl ring-1 ring-inset ring-amber-200/10" />

        <header className="relative px-6 pt-7 text-center">
          <div className="mx-auto mb-3 inline-flex h-16 w-16 items-center justify-center rounded-full border border-amber-300/60 bg-amber-400/15 shadow-[0_0_36px_rgba(251,191,36,0.5)]">
            <Trophy className="h-8 w-8 text-amber-300" aria-hidden="true" />
          </div>

          <p className="text-[11px] tracking-[0.45em] text-amber-300/80">对局结束 · 天命已定</p>
          <h2 className="mt-1 text-3xl font-black tracking-[0.15em] text-amber-100 drop-shadow-[0_2px_12px_rgba(251,191,36,0.35)]">
            {title}
          </h2>

          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-[11px] font-semibold text-amber-200">
              {modeLabel}
            </span>
            {campLabel && winner.winningCamp && (
              <span
                className={cx(
                  'rounded-full border px-3 py-1 text-[11px] font-semibold',
                  CAMP_TAG[winner.winningCamp],
                )}
              >
                {campLabel}
              </span>
            )}
            {winnerNames.length > 0 && (
              <span className="rounded-full border border-stone-700/80 bg-stone-900/70 px-3 py-1 text-[11px] text-stone-300">
                胜者 · {winnerNames.join(' · ')}
              </span>
            )}
          </div>

          <p className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-amber-100/70">
            {reasonText}
          </p>
        </header>

        <div className="relative mt-5 min-h-0 flex-1 overflow-y-auto px-5 pb-1">
          <div className="mb-2 flex items-center justify-between px-1">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.25em] text-amber-600/90">
              <ScrollText className="h-3.5 w-3.5" aria-hidden="true" />
              全员结算
            </h3>
            <span className="text-[11px] text-stone-500">
              共 <span className="font-mono text-stone-400">{orderedPlayers.length}</span> 人
            </span>
          </div>

          <ul className="space-y-2">
            {orderedPlayers.map((player) => {
              const isWinner = winningSet.has(player.id);
              return (
                <li
                  key={player.id}
                  className={cx(
                    'flex flex-wrap items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors',
                    isWinner
                      ? 'border-amber-400/55 bg-amber-500/[0.08] shadow-[0_0_24px_-14px_rgba(251,191,36,0.9)]'
                      : 'border-stone-800/80 bg-stone-900/40',
                    player.hasLeftGame && 'opacity-70',
                  )}
                >
                  <span className="w-5 shrink-0 text-center font-mono text-[10px] text-stone-500">
                    {player.seatIndex + 1}
                  </span>

                  <PlayerEmblem player={player} highlight={isWinner} />

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cx(
                          'truncate text-sm font-semibold',
                          isWinner ? 'text-amber-100' : 'text-stone-200',
                        )}
                      >
                        {player.general?.nameCn ?? '未选将'}
                      </span>
                      {isWinner && (
                        <Crown
                          className="h-3.5 w-3.5 shrink-0 text-amber-300"
                          aria-label="获胜"
                        />
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-stone-500">
                      <span className="truncate">{player.name}</span>
                      {player.general?.factionCn && (
                        <span className="rounded bg-stone-800 px-1 py-px text-stone-300">
                          {player.general.factionCn}
                        </span>
                      )}
                      {player.isBot && (
                        <span className="rounded bg-stone-800 px-1 py-px text-stone-400">AI</span>
                      )}
                      {player.hasLeftGame && (
                        <span className="rounded bg-stone-800 px-1 py-px text-rose-300/80">已离场</span>
                      )}
                    </div>
                  </div>

                  <IdentityBadge
                    identity={player.identity}
                    revealed={player.identityRevealed || isWinner}
                    size="sm"
                  />

                  <span
                    className={cx(
                      'inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px]',
                      isWinner
                        ? 'border-amber-400/40 bg-amber-400/10 text-amber-100'
                        : 'border-stone-700/80 bg-stone-800/60 text-stone-300',
                    )}
                    title="剩余手牌数"
                  >
                    <Hand className="h-3 w-3" aria-hidden="true" />
                    {player.handCount}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        {(onPlayAgain || onReturnLobby) && (
          <footer className="relative flex flex-col gap-2 border-t border-amber-900/40 px-6 py-4 sm:flex-row sm:justify-center">
            {onPlayAgain && (
              <button
                type="button"
                onClick={onPlayAgain}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 px-6 py-2.5 text-sm font-bold text-stone-950 shadow-lg shadow-amber-500/30 transition hover:from-amber-300 hover:to-amber-400 active:scale-[0.98]"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                再来一局
              </button>
            )}
            {onReturnLobby && (
              <button
                type="button"
                onClick={onReturnLobby}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-stone-600 bg-stone-800/70 px-5 py-2.5 text-sm text-stone-200 transition hover:border-amber-300/50 hover:text-amber-100 active:scale-[0.98]"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                返回大厅
              </button>
            )}
          </footer>
        )}
      </motion.div>
    </div>
  );
}

export default VictoryBanner;
