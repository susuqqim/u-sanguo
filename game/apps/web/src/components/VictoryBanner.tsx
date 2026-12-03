import { motion } from 'framer-motion';
import { Crown, LogOut, RotateCcw, Trophy } from 'lucide-react';
import type { PlayerPublicView, WinnerInfo } from '@u3k/protocol';
import { IDENTITY_ASSETS } from '@u3k/rules-pack';
import { cardAssetUrl } from '../lib/assetUrl';

export type MatchWinner = WinnerInfo;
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
  botu: '吕蒙【博图】连破牌局，达成特殊胜利',
  identity_camp: '本阵营全员顺利出尽手牌离场',
};

const CAMP_TITLES: Record<string, string> = {
  warm: '暖色阵营大胜',
  cold: '冷色阵营大胜',
};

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

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="对局结算"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.93, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 250, damping: 24 }}
        className="u3k-tray relative flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl p-6"
      >
        <header className="text-center">
          <div className="u3k-btn-accent mx-auto mb-3 inline-flex h-14 w-14 items-center justify-center rounded-full shadow-lg">
            <Trophy className="h-7 w-7" aria-hidden="true" />
          </div>
          <p className="u3k-serif text-xs tracking-[0.35em] opacity-65">对局终了 · 尘埃落定</p>
          <h2 className="u3k-serif mt-1 text-3xl font-black tracking-[0.16em]">{title}</h2>
          <p className="mt-2 text-sm opacity-80">
            {winnerNames.length > 0 ? `胜者：${winnerNames.join('、')} — ` : ''}
            {reasonText}
          </p>
        </header>

        <div className="mt-5 min-h-0 flex-1 overflow-y-auto pr-1">
          <div className="grid grid-cols-2 gap-3">
            {orderedPlayers.map((player) => {
              const isWinner = winningSet.has(player.id);
              const identityInfo = player.identity ? IDENTITY_ASSETS[player.identity] : null;
              return (
                <div
                  key={player.id}
                  className={`u3k-plaque flex items-center gap-3 rounded-2xl p-2.5 ${
                    isWinner ? 'ring-2 ring-amber-500' : 'opacity-80'
                  }`}
                >
                  {player.general ? (
                    <img
                      src={cardAssetUrl(player.general.assetPaths.webp1x)}
                      alt={player.general.nameCn}
                      draggable={false}
                      className="u3k-phys-card h-20 w-14 shrink-0 object-contain"
                    />
                  ) : (
                    <div className="flex h-20 w-14 shrink-0 items-center justify-center rounded-lg border border-current/20 text-lg font-bold">
                      ?
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="u3k-serif truncate text-sm font-bold">
                        {player.general?.nameCn ?? player.name}
                      </span>
                      {isWinner && (
                        <span className="u3k-btn-accent inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold">
                          <Crown className="h-3 w-3" aria-hidden="true" />
                          胜方
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-xs opacity-65">{player.name}</p>
                    <p className="mt-1 text-[11px] opacity-80">
                      剩余手牌 {player.handCount} 张
                      {player.hasLeftGame ? ' · 已离场' : ''}
                    </p>
                  </div>

                  {identityInfo && (
                    <img
                      src={cardAssetUrl(identityInfo.paths.webp1x)}
                      alt={identityInfo.nameCn}
                      title={identityInfo.nameCn}
                      draggable={false}
                      className="u3k-phys-card h-16 w-11 shrink-0 object-contain"
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <footer className="mt-5 flex items-center justify-end gap-3 border-t border-current/15 pt-4">
          {onPlayAgain && (
            <button
              type="button"
              onClick={onPlayAgain}
              className="u3k-btn-accent inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-bold transition hover:brightness-110"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              再来一局
            </button>
          )}
          {onReturnLobby && (
            <button
              type="button"
              onClick={onReturnLobby}
              className="u3k-plaque inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition hover:brightness-105"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              返回大厅
            </button>
          )}
        </footer>
      </motion.div>
    </div>
  );
}

export default VictoryBanner;
