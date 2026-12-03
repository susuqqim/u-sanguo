import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ShieldAlert,
  Sparkles,
  Users,
} from 'lucide-react';
import type {
  CardInstance,
  ChooseCardsPrompt,
  ChooseTargetPrompt,
  ClientAction,
  PendingPrompt,
  PlayerId,
  PlayerPublicView,
  ReorderCardsPrompt,
  RespondChallengePrompt,
  RespondNanmanPrompt,
  RespondPreventWinPrompt,
  RespondSubstitutePrompt,
  RespondWuxiePrompt,
  RespondYesNoPrompt,
} from '@u3k/protocol';
import { CARD_BACK_ASSET } from '@u3k/rules-pack';
import { MONO_COLOR_META } from '../lib/tableSkin';
import { playSoundFx } from '../lib/soundFx';

const DEFAULT_ASSET_BASE = '/assets/cards';

function resolveAsset(base: string | undefined, path: string): string {
  if (/^https?:\/\//.test(path) || path.startsWith('/')) return path;
  return `${(base ?? DEFAULT_ASSET_BASE).replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function isBlindCardPickPrompt(prompt: PendingPrompt | null): boolean {
  if (!prompt || prompt.kind !== 'CHOOSE_CARDS') return false;
  return (
    prompt.purpose === 'qixi_blind_discard' ||
    (prompt.eligibleCardUids.length > 0 &&
      prompt.eligibleCardUids.every((uid) => uid.startsWith('blind:')))
  );
}

/**
 * Slim floating wooden action strip anchored directly above the foreground hand
 * for prompts whose cards or targets are picked directly on the tabletop
 * (`CHOOSE_TARGET`, own-hand `CHOOSE_CARDS`, `RESPOND_CHALLENGE`,
 * `RESPOND_NANMAN`, `RESPOND_SUBSTITUTE`).
 */
export interface HandFloatingBarProps {
  prompt:
    | ChooseTargetPrompt
    | ChooseCardsPrompt
    | RespondChallengePrompt
    | RespondNanmanPrompt
    | RespondSubstitutePrompt;
  players: PlayerPublicView[];
  selectedTargetIds: PlayerId[];
  selectedCardUids: string[];
  onDispatch: (action: ClientAction) => void;
}

export function HandFloatingBar({
  prompt,
  players,
  selectedTargetIds,
  selectedCardUids,
  onDispatch,
}: HandFloatingBarProps) {
  const playerName = (id: PlayerId) => {
    const p = players.find((entry) => entry.id === id);
    return p?.general?.nameCn ? `${p.general.nameCn}（${p.name}）` : p?.name ?? id;
  };

  if (prompt.kind === 'CHOOSE_TARGET') {
    const validTargets = selectedTargetIds.filter((id) => prompt.eligiblePlayerIds.includes(id));
    const canConfirm = validTargets.length >= prompt.minCount && validTargets.length <= prompt.maxCount;
    const instantSingle = prompt.minCount === 1 && prompt.maxCount === 1 && !prompt.canPass;

    return (
      <div className="u3k-tray flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2 text-xs">
        <Users className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <div className="min-w-0">
          <span className="u3k-serif font-bold">{prompt.title}</span>
          <span className="mx-1.5 opacity-40">·</span>
          <span className="opacity-85">
            {instantSingle
              ? '请直接在牌桌上点击 1 名高亮玩家座位'
              : `${prompt.description}（已选 ${validTargets.length}/${prompt.maxCount}）`}
          </span>
        </div>

        {!instantSingle && (
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              disabled={!canConfirm}
              onClick={() => {
                playSoundFx('chip');
                onDispatch({
                  type: 'RESPOND_TARGETS',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  targetIds: validTargets,
                });
              }}
              className="u3k-btn-accent cursor-pointer rounded-xl px-3.5 py-1 text-xs font-bold transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
            >
              确认目标
            </button>
            {prompt.canPass && (
              <button
                type="button"
                onClick={() => {
                  playSoundFx('chip');
                  onDispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
                }}
                className="u3k-plaque cursor-pointer rounded-xl px-3 py-1 text-xs font-medium transition hover:brightness-105"
              >
                跳过
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  if (prompt.kind === 'CHOOSE_CARDS') {
    const validCards = selectedCardUids.filter((uid) => prompt.eligibleCardUids.includes(uid));
    const canConfirm = validCards.length >= prompt.minCount && validCards.length <= prompt.maxCount;

    return (
      <div className="u3k-tray flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2 text-xs">
        <div className="min-w-0">
          <span className="u3k-serif font-bold">{prompt.title}</span>
          <span className="mx-1.5 opacity-40">·</span>
          <span className="opacity-85">
            请在下方手牌中点选 {prompt.minCount === prompt.maxCount ? prompt.minCount : `${prompt.minCount}–${prompt.maxCount}`} 张
            （已选 <strong>{validCards.length}</strong>）
          </span>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            disabled={!canConfirm}
            onClick={() => {
              playSoundFx('card');
              onDispatch({
                type: 'RESPOND_CARDS',
                playerId: prompt.playerId,
                promptId: prompt.id,
                cardUids: validCards,
              });
            }}
            className="u3k-btn-accent cursor-pointer rounded-xl px-3.5 py-1 text-xs font-bold transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            确认选择
          </button>
          {prompt.canPass && (
            <button
              type="button"
              onClick={() => {
                playSoundFx('chip');
                onDispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
              }}
              className="u3k-plaque cursor-pointer rounded-xl px-3 py-1 text-xs font-medium transition hover:brightness-105"
            >
              不选择
            </button>
          )}
        </div>
      </div>
    );
  }

  if (prompt.kind === 'RESPOND_CHALLENGE') {
    return (
      <div className="u3k-tray flex flex-wrap items-center gap-3 rounded-2xl border-rose-500/60 px-4 py-2 text-xs">
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-700 px-2.5 py-0.5 text-[11px] font-bold text-amber-50">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          决战 +{prompt.penalty}
        </span>
        <span className="opacity-90">
          请从下方手牌打出可响应牌（或组合），放弃则摸 <strong>{prompt.penalty}</strong> 张
        </span>

        <div className="ml-auto flex items-center gap-2">
          {prompt.activatableSkills.map((skill) => (
            <button
              key={skill.skillId}
              type="button"
              title={skill.desc}
              onClick={() => {
                playSoundFx('chip');
                onDispatch({
                  type: 'ACTIVATE_SKILL',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  skillId: skill.skillId,
                });
              }}
              className="u3k-btn-wood inline-flex cursor-pointer items-center gap-1 rounded-xl px-3 py-1 text-xs font-semibold transition hover:brightness-110"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {skill.name}
            </button>
          ))}

          {prompt.canPass && (
            <button
              type="button"
              onClick={() => {
                playSoundFx('draw');
                onDispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
              }}
              className="cursor-pointer rounded-xl border border-rose-400/60 bg-rose-700 px-3 py-1 text-xs font-bold text-rose-50 shadow transition hover:brightness-110"
            >
              放弃并摸 {prompt.penalty} 张
            </button>
          )}
        </div>
      </div>
    );
  }

  if (prompt.kind === 'RESPOND_NANMAN') {
    const color = MONO_COLOR_META[prompt.requiredColor];
    return (
      <div className="u3k-tray flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2 text-xs">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold shadow-sm"
          style={{ background: color.chipBg, color: color.chipText }}
        >
          南蛮入侵 · 需【{color.cn}色杀】
        </span>
        <span className="opacity-85">请直接打出符合颜色的【杀】，否则摸 1 张牌</span>

        <div className="ml-auto flex items-center gap-2">
          {prompt.activatableSkills.map((skill) => (
            <button
              key={skill.skillId}
              type="button"
              title={skill.desc}
              onClick={() => {
                playSoundFx('chip');
                onDispatch({
                  type: 'ACTIVATE_SKILL',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  skillId: skill.skillId,
                });
              }}
              className="u3k-btn-wood inline-flex cursor-pointer items-center gap-1 rounded-xl px-3 py-1 text-xs font-semibold"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {skill.name}
            </button>
          ))}
          {prompt.canPass && (
            <button
              type="button"
              onClick={() => {
                playSoundFx('draw');
                onDispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
              }}
              className="u3k-plaque cursor-pointer rounded-xl px-3 py-1 text-xs font-semibold transition hover:brightness-105"
            >
              放弃并摸 1 张
            </button>
          )}
        </div>
      </div>
    );
  }

  // RESPOND_SUBSTITUTE (曹操【护驾】 / 刘备【激将】)
  const slugLabel = prompt.requestedSlug === 'shan' ? '闪' : '杀';
  const reqColor = prompt.requiredColor ? MONO_COLOR_META[prompt.requiredColor] : null;
  return (
    <div className="u3k-tray flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2 text-xs">
      <span className="u3k-serif font-bold">
        {playerName(prompt.requesterId)} 请求你代为打出
        {reqColor ? `${reqColor.fullCn}` : ''}【{slugLabel}】
      </span>
      <span className="opacity-75">请直接从下方手牌打出对应牌</span>
      {prompt.canPass && (
        <button
          type="button"
          onClick={() => {
            playSoundFx('chip');
            onDispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
          }}
          className="u3k-plaque ml-auto cursor-pointer rounded-xl px-3 py-1 text-xs font-semibold transition hover:brightness-105"
        >
          拒绝代出
        </button>
      )}
    </div>
  );
}

/**
 * Low-profile carved tabletop trays (ZERO full-screen dark backdrops!) for:
 * - 甘宁【奇袭】 blind-card fan pull-forward
 * - 【无懈可击】 response tray
 * - `RESPOND_YES_NO` (华佗【青囊】/周泰【不屈】/孙权【救援】/许褚【裸衣】/诸葛亮【空城】/貂蝉【闭月】/曹操【奸雄】/郭嘉【天妒】)
 * - `REORDER_CARDS` (诸葛亮【观星】)
 * - `RESPOND_PREVENT_WIN`
 */
export interface DiegeticTrayProps {
  prompt:
    | ChooseCardsPrompt
    | RespondWuxiePrompt
    | RespondYesNoPrompt
    | ReorderCardsPrompt
    | RespondPreventWinPrompt
    | null;
  selfHand: CardInstance[];
  players: PlayerPublicView[];
  assetBaseUrl?: string;
  onDispatch: (action: ClientAction) => void;
}

export function DiegeticTray({
  prompt,
  selfHand,
  players,
  assetBaseUrl,
  onDispatch,
}: DiegeticTrayProps) {
  const [selectedBlind, setSelectedBlind] = useState<string | null>(null);
  const [reorderList, setReorderList] = useState<ReorderCardsPrompt['cards']>([]);

  useEffect(() => {
    setSelectedBlind(null);
    if (prompt?.kind === 'REORDER_CARDS') {
      setReorderList(prompt.cards);
    } else {
      setReorderList([]);
    }
  }, [prompt?.id, prompt]);

  if (!prompt) return null;

  const playerName = (id: PlayerId) => {
    const p = players.find((entry) => entry.id === id);
    return p?.general?.nameCn ? `${p.general.nameCn}（${p.name}）` : p?.name ?? id;
  };

  const renderContent = () => {
    // 1. 甘宁【奇袭】：pull target's physical face-down fan forward for index pick
    if (prompt.kind === 'CHOOSE_CARDS' && isBlindCardPickPrompt(prompt)) {
      const backSrc = resolveAsset(assetBaseUrl, CARD_BACK_ASSET.webp1x);
      const targetName = prompt.blindTargetId ? playerName(prompt.blindTargetId) : '目标角色';
      const tokens = prompt.eligibleCardUids;
      const mid = (tokens.length - 1) / 2;

      return (
        <div className="flex flex-col items-center gap-3 px-6 py-4">
          <div className="text-center">
            <h3 className="u3k-serif text-base font-bold tracking-wider">{prompt.title}</h3>
            <p className="mt-0.5 text-xs opacity-75">
              已拉近 <strong>{targetName}</strong> 的 {tokens.length} 张暗置手牌，点选 1 张将其弃置
            </p>
          </div>

          <div className="relative flex items-end justify-center gap-2 pt-3 pb-1">
            {tokens.map((token, idx) => {
              const parsed = /^blind:(\d+)$/.exec(token);
              const slotNum = (parsed ? Number.parseInt(parsed[1]!, 10) : idx) + 1;
              const selected = selectedBlind === token;
              const offset = idx - mid;
              return (
                <button
                  key={token}
                  type="button"
                  onClick={() => {
                    playSoundFx('select');
                    setSelectedBlind(token);
                  }}
                  style={{
                    transform: selected
                      ? 'translateY(-16px) scale(1.12) rotate(0deg)'
                      : `translateY(${Math.abs(offset) * 3}px) rotate(${offset * 4}deg)`,
                  }}
                  className="group relative flex cursor-pointer flex-col items-center gap-1 transition-transform duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400"
                >
                  <div className="relative h-[126px] w-[90px]">
                    <img
                      src={backSrc}
                      alt={`第 ${slotNum} 张暗牌`}
                      draggable={false}
                      className="u3k-phys-card h-full w-full object-contain"
                      style={
                        selected
                          ? { filter: 'drop-shadow(0 0 12px rgba(234,179,8,0.95)) var(--u3k-card-shadow-lift)' }
                          : undefined
                      }
                    />
                    {selected && (
                      <span className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-amber-100 bg-amber-500 text-stone-950 shadow">
                        <Check className="h-3.5 w-3.5" strokeWidth={3} />
                      </span>
                    )}
                  </div>
                  <span className={`u3k-plaque rounded-full px-2 py-0.5 text-[11px] font-bold ${selected ? 'ring-1 ring-amber-500' : ''}`}>
                    第 {slotNum} 张
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={!selectedBlind}
            onClick={() => {
              if (!selectedBlind) return;
              playSoundFx('card');
              onDispatch({
                type: 'RESPOND_CARDS',
                playerId: prompt.playerId,
                promptId: prompt.id,
                cardUids: [selectedBlind],
              });
            }}
            className="u3k-btn-accent cursor-pointer rounded-xl px-5 py-1.5 text-xs font-bold tracking-wider transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            确认抽弃所选暗牌
          </button>
        </div>
      );
    }

    // 2. 【无懈可击】 response tray
    if (prompt.kind === 'RESPOND_WUXIE') {
      const wuxieCards = prompt.wuxieCardUids
        .map((uid) => selfHand.find((c) => c.uid === uid))
        .filter((c): c is CardInstance => Boolean(c));

      return (
        <div className="flex items-center gap-5 px-5 py-3.5">
          <div className="min-w-0 max-w-xs">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <h3 className="u3k-serif text-sm font-bold">
                无懈可击询问 · 【{prompt.targetTrickName}】
              </h3>
            </div>
            <p className="mt-1 text-xs opacity-80">
              目标：{playerName(prompt.targetPlayerId)} · 当前状态：
              <strong>{prompt.isCurrentlyCanceled ? '已被抵消（可反无懈）' : '即将生效'}</strong>
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {wuxieCards.map((card) => (
              <button
                key={card.uid}
                type="button"
                onClick={() => {
                  playSoundFx('sha');
                  onDispatch({
                    type: 'RESPOND_CARDS',
                    playerId: prompt.playerId,
                    promptId: prompt.id,
                    cardUids: [card.uid],
                  });
                }}
                className="group relative flex cursor-pointer flex-col items-center gap-1 transition hover:-translate-y-1.5"
              >
                <img
                  src={resolveAsset(assetBaseUrl, card.assetPaths.webp1x)}
                  alt={card.nameCn}
                  draggable={false}
                  className="u3k-phys-card h-[96px] w-[68px] object-contain"
                />
                <span className="u3k-btn-accent rounded-full px-2 py-0.5 text-[10px] font-bold">
                  打出无懈
                </span>
              </button>
            ))}

            {prompt.canPass && (
              <button
                type="button"
                onClick={() => {
                  playSoundFx('chip');
                  onDispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
                }}
                className="u3k-plaque cursor-pointer rounded-xl px-4 py-2 text-xs font-semibold transition hover:brightness-105"
              >
                放弃响应
              </button>
            )}
          </div>
        </div>
      );
    }

    // 3. RESPOND_YES_NO (华佗【青囊】/周泰【不屈】/孙权【救援】/许褚【裸衣】/空城/闭月/奸雄/天妒)
    if (prompt.kind === 'RESPOND_YES_NO') {
      const qingnangColorKey =
        prompt.sourceEffectId === 'huatuo.qingnang' &&
        typeof prompt.contextData?.baseColor === 'string' &&
        prompt.contextData.baseColor in MONO_COLOR_META
          ? (prompt.contextData.baseColor as keyof typeof MONO_COLOR_META)
          : null;
      const qingnangMeta = qingnangColorKey ? MONO_COLOR_META[qingnangColorKey] : null;

      return (
        <div className="flex flex-wrap items-center gap-4 px-5 py-3.5">
          <div className="min-w-0 max-w-md">
            <div className="flex items-center gap-2">
              <h3 className="u3k-serif text-sm font-bold tracking-wider">{prompt.title}</h3>
              {qingnangMeta && (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold"
                  style={{ background: qingnangMeta.chipBg, color: qingnangMeta.chipText }}
                >
                  {qingnangMeta.fullCn}【桃】
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs leading-relaxed opacity-85">{prompt.description}</p>
          </div>

          <div className="ml-auto flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                playSoundFx('chip');
                onDispatch({
                  type: 'RESPOND_YES_NO',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  choice: true,
                });
              }}
              className="u3k-btn-accent cursor-pointer rounded-xl px-4 py-2 text-xs font-bold transition hover:brightness-110 active:scale-[0.98]"
            >
              {prompt.yesLabel}
            </button>
            <button
              type="button"
              onClick={() => {
                playSoundFx('chip');
                onDispatch({
                  type: 'RESPOND_YES_NO',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  choice: false,
                });
              }}
              className="u3k-plaque cursor-pointer rounded-xl px-4 py-2 text-xs font-semibold transition hover:brightness-105 active:scale-[0.98]"
            >
              {prompt.noLabel}
            </button>
          </div>
        </div>
      );
    }

    // 4. REORDER_CARDS (诸葛亮【观星】 — physical cards laid out left-to-right for top-of-deck order!)
    if (prompt.kind === 'REORDER_CARDS') {
      const move = (idx: number, delta: number) => {
        playSoundFx('select');
        setReorderList((prev) => {
          const next = [...prev];
          const [item] = next.splice(idx, 1);
          if (!item) return prev;
          const target = Math.max(0, Math.min(next.length, idx + delta));
          next.splice(target, 0, item);
          return next;
        });
      };

      return (
        <div className="flex flex-col items-center gap-3 px-5 py-4">
          <div className="text-center">
            <h3 className="u3k-serif text-base font-bold tracking-wider">{prompt.title}</h3>
            <p className="mt-0.5 text-xs opacity-80">
              从左（牌堆顶第 1 张，将立即展示打出）到右依次放回牌堆
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3">
            {reorderList.map((card, idx) => (
              <div key={card.uid} className="flex flex-col items-center gap-1.5">
                <span className="u3k-plaque rounded-full px-2 py-0.5 text-[10px] font-bold">
                  {idx === 0 ? '牌堆顶 · 第 1 张' : `第 ${idx + 1} 张`}
                </span>
                <img
                  src={resolveAsset(assetBaseUrl, card.assetWebp1x)}
                  alt={card.nameCn}
                  draggable={false}
                  className="u3k-phys-card h-[126px] w-[90px] object-contain"
                />
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => move(idx, -1)}
                    aria-label="向左移"
                    className="u3k-plaque cursor-pointer rounded-lg p-1 disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === reorderList.length - 1}
                    onClick={() => move(idx, 1)}
                    aria-label="向右移"
                    className="u3k-plaque cursor-pointer rounded-lg p-1 disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              playSoundFx('flip');
              onDispatch({
                type: 'RESPOND_REORDER',
                playerId: prompt.playerId,
                promptId: prompt.id,
                orderedCardUids: reorderList.map((c) => c.uid),
              });
            }}
            className="u3k-btn-accent cursor-pointer rounded-xl px-5 py-1.5 text-xs font-bold tracking-wider transition hover:brightness-110"
          >
            确认牌序并展示牌堆顶
          </button>
        </div>
      );
    }

    // 5. RESPOND_PREVENT_WIN
    if (prompt.kind === 'RESPOND_PREVENT_WIN') {
      const cards = prompt.usableCardUids
        .map((uid) => selfHand.find((c) => c.uid === uid))
        .filter((c): c is CardInstance => Boolean(c));

      return (
        <div className="flex flex-wrap items-center gap-4 px-5 py-3.5">
          <div className="min-w-0 max-w-sm">
            <h3 className="u3k-serif text-sm font-bold text-rose-700 dark:text-rose-300">
              {prompt.title} · {playerName(prompt.winningPlayerId)} 即将获胜！
            </h3>
            <p className="mt-0.5 text-xs opacity-80">{prompt.description}</p>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {prompt.activatableSkills.map((skill) => (
              <button
                key={skill.skillId}
                type="button"
                title={skill.desc}
                onClick={() => {
                  playSoundFx('sha');
                  onDispatch({
                    type: 'ACTIVATE_SKILL',
                    playerId: prompt.playerId,
                    promptId: prompt.id,
                    skillId: skill.skillId,
                  });
                }}
                className="u3k-btn-accent cursor-pointer rounded-xl px-3.5 py-1.5 text-xs font-bold"
              >
                发动【{skill.name}】
              </button>
            ))}
            {cards.map((card) => (
              <button
                key={card.uid}
                type="button"
                onClick={() => {
                  playSoundFx('card');
                  onDispatch({
                    type: 'PLAY_CARD',
                    playerId: prompt.playerId,
                    promptId: prompt.id,
                    cardUid: card.uid,
                  });
                }}
                className="u3k-btn-wood cursor-pointer rounded-xl px-3 py-1.5 text-xs font-semibold"
              >
                打出【{card.nameCn}】
              </button>
            ))}
            {prompt.canPass && (
              <button
                type="button"
                onClick={() => {
                  playSoundFx('chip');
                  onDispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
                }}
                className="u3k-plaque cursor-pointer rounded-xl px-3.5 py-1.5 text-xs font-semibold"
              >
                放弃阻止
              </button>
            )}
          </div>
        </div>
      );
    }

    return null;
  };

  const content = renderContent();
  if (!content) return null;

  return (
    <AnimatePresence>
      <motion.div
        key={prompt.id}
        initial={{ opacity: 0, y: 18, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 12, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 320, damping: 26 }}
        role="dialog"
        aria-label={prompt.title}
        className="u3k-tray pointer-events-auto max-w-[92vw] rounded-2xl"
      >
        {content}
      </motion.div>
    </AnimatePresence>
  );
}

export default DiegeticTray;
