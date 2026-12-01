import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Clock,
  Hand,
  HelpCircle,
  Palette,
  ShieldAlert,
  Sparkles,
  Swords,
  Trophy,
  Users,
} from 'lucide-react';
import type {
  CardInstance,
  ClientAction,
  MonoColor,
  PendingPrompt,
  PlayerPublicView,
  ReorderCardsPrompt,
} from '@u3k/protocol';
import { CARD_BACK_ASSET } from '@u3k/rules-pack';

export interface ResponseModalProps {
  prompt: PendingPrompt | null;
  selfHand: CardInstance[];
  players: PlayerPublicView[];
  assetBaseUrl?: string;
  onDispatch: (action: ClientAction) => void;
}

const DEFAULT_ASSET_BASE = '/assets/cards';

// ---------------------------------------------------------------------------
// Visual helpers
// ---------------------------------------------------------------------------

interface ColorMeta {
  cn: string;
  button: string;
  dot: string;
  text: string;
}

const COLOR_META: Record<MonoColor, ColorMeta> = {
  red: {
    cn: '红',
    button: 'border-red-400/60 bg-red-600 text-white hover:bg-red-500',
    dot: 'bg-red-500',
    text: 'text-red-300',
  },
  yellow: {
    cn: '黄',
    button: 'border-amber-200/70 bg-amber-400 text-amber-950 hover:bg-amber-300',
    dot: 'bg-amber-400',
    text: 'text-amber-300',
  },
  blue: {
    cn: '蓝',
    button: 'border-blue-400/60 bg-blue-600 text-white hover:bg-blue-500',
    dot: 'bg-blue-500',
    text: 'text-blue-300',
  },
  green: {
    cn: '绿',
    button: 'border-emerald-400/60 bg-emerald-600 text-white hover:bg-emerald-500',
    dot: 'bg-emerald-500',
    text: 'text-emerald-300',
  },
};

const FALLBACK_COLOR_META: ColorMeta = {
  cn: '未知',
  button: 'border-slate-500 bg-slate-700 text-slate-100 hover:bg-slate-600',
  dot: 'bg-slate-400',
  text: 'text-slate-300',
};

function colorMeta(color: string): ColorMeta {
  return (COLOR_META as Record<string, ColorMeta | undefined>)[color] ?? FALLBACK_COLOR_META;
}

interface CardFace {
  uid: string;
  nameCn: string;
  baseColor: string;
  imageUrl: string | null;
}

function joinAssetUrl(base: string, path: string | undefined): string | null {
  if (!path) return null;
  if (/^(?:https?:)?\/\//i.test(path) || path.startsWith('data:')) return path;
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function cardFaceFromInstance(card: CardInstance, assetBaseUrl: string): CardFace {
  return {
    uid: card.uid,
    nameCn: card.nameCn,
    baseColor: card.baseColor,
    imageUrl: joinAssetUrl(assetBaseUrl, card.assetPaths.webp1x),
  };
}

const PURPOSE_LABELS: Record<string, string> = {
  jiu_followup_sha: '酒：追加杀',
  tao_discard: '桃：弃置同色牌',
  qingnang_tao_discard: '青囊：弃置同色牌',
  qixi_blind_discard: '奇袭：点选弃置暗牌',
  luoyi_pick_jiu: '裸衣：选择【酒】',
  zhiheng_discard: '制衡：弃置手牌',
  jiuyuan_discard: '救援：弃置手牌',
  jijiu_wild_cost: '急救：弃置多色牌',
  discard: '弃置手牌',
};

function purposeLabel(purpose: string): string {
  return PURPOSE_LABELS[purpose] ?? purpose;
}

function passLabelFor(prompt: PendingPrompt): string {
  switch (prompt.kind) {
    case 'RESPOND_CHALLENGE':
      return `放弃并摸 ${prompt.penalty} 张`;
    case 'RESPOND_NANMAN':
      return '放弃并摸 1 张';
    case 'RESPOND_WUXIE':
      return '放弃响应';
    case 'RESPOND_PREVENT_WIN':
      return '放弃阻止';
    case 'RESPOND_SUBSTITUTE':
      return '拒绝请求';
    case 'CHOOSE_CARDS':
      return '不选择';
    case 'CHOOSE_TARGET':
      return '取消选择';
    default:
      return '放弃';
  }
}

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

function PromptIcon({ kind }: { kind: PendingPrompt['kind'] }) {
  const cls = 'h-5 w-5';
  switch (kind) {
    case 'CHOOSE_COLOR':
      return <Palette className={cls} />;
    case 'CHOOSE_TARGET':
      return <Users className={cls} />;
    case 'CHOOSE_CARDS':
      return <Hand className={cls} />;
    case 'RESPOND_CHALLENGE':
      return <Swords className={cls} />;
    case 'RESPOND_WUXIE':
      return <ShieldAlert className={cls} />;
    case 'RESPOND_NANMAN':
      return <Sparkles className={cls} />;
    case 'RESPOND_SUBSTITUTE':
      return <Hand className={cls} />;
    case 'RESPOND_YES_NO':
      return <HelpCircle className={cls} />;
    case 'REORDER_CARDS':
      return <ArrowUpDown className={cls} />;
    case 'RESPOND_PREVENT_WIN':
      return <Trophy className={cls} />;
    default:
      return <Swords className={cls} />;
  }
}

function CardImage({ src, alt }: { src: string | null; alt: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [src]);

  if (!src || broken) {
    return <span className="px-1 text-center text-[10px] leading-tight text-slate-400">{alt}</span>;
  }
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      draggable={false}
      onError={() => setBroken(true)}
      className="h-full w-full object-cover"
    />
  );
}

function CardTile({
  face,
  selected,
  onClick,
}: {
  face: CardFace;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`group relative flex w-[74px] shrink-0 flex-col overflow-hidden rounded-lg border bg-slate-800 text-left transition ${
        selected
          ? 'border-amber-300 ring-2 ring-amber-300/70 shadow-lg shadow-amber-500/20'
          : 'border-slate-700 hover:-translate-y-0.5 hover:border-amber-300/60'
      }`}
    >
      <span className="relative flex h-24 w-full items-center justify-center overflow-hidden bg-slate-900/80">
        <CardImage src={face.imageUrl} alt={face.nameCn} />
        <span
          className={`absolute left-1 top-1 h-2 w-2 rounded-full ring-1 ring-black/40 ${colorMeta(face.baseColor).dot}`}
        />
        {selected && (
          <span className="absolute right-1 top-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-amber-300 text-slate-950">
            <Check className="h-3 w-3" />
          </span>
        )}
      </span>
      <span className="truncate px-1 py-1 text-center text-[11px] text-slate-200">{face.nameCn}</span>
    </button>
  );
}

function PlayerAvatar({
  player,
  assetBaseUrl,
}: {
  player: PlayerPublicView;
  assetBaseUrl: string;
}) {
  const src = joinAssetUrl(assetBaseUrl, player.general?.assetPaths.portraitWebp);
  return (
    <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-600 bg-slate-800 text-sm font-semibold text-amber-200">
      {src ? <CardImage src={src} alt={player.name.slice(0, 1)} /> : player.name.slice(0, 1)}
    </span>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
      {children}
    </h3>
  );
}

function PrimaryButton({
  children,
  disabled,
  onClick,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg shadow-amber-500/20 transition hover:from-amber-300 hover:to-amber-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
    >
      {children}
    </button>
  );
}

function SkillButton({
  name,
  desc,
  onClick,
}: {
  name: string;
  desc: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-start gap-2 rounded-xl border border-violet-400/30 bg-violet-500/10 px-3 py-2 text-left transition hover:border-violet-300/60 hover:bg-violet-500/20"
    >
      <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-violet-300" />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-violet-100">{name}</span>
        <span className="block text-[11px] leading-relaxed text-slate-400">{desc}</span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function ResponseModal({
  prompt: promptProp,
  selfHand,
  players,
  assetBaseUrl = DEFAULT_ASSET_BASE,
  onDispatch,
}: ResponseModalProps) {
  const [selectedCardUids, setSelectedCardUids] = useState<string[]>([]);
  const [selectedPlayerIds, setSelectedPlayerIds] = useState<string[]>([]);
  const [reorderCards, setReorderCards] = useState<ReorderCardsPrompt['cards']>([]);

  const promptId = promptProp?.id ?? null;

  const handByUid = useMemo(
    () => new Map(selfHand.map((card) => [card.uid, card] as const)),
    [selfHand],
  );
  const playerById = useMemo(
    () => new Map(players.map((player) => [player.id, player] as const)),
    [players],
  );

  // A new prompt always starts from a clean selection.
  useEffect(() => {
    setSelectedCardUids([]);
    setSelectedPlayerIds([]);
    setReorderCards(
      promptProp?.kind === 'REORDER_CARDS' ? promptProp.cards.map((card) => ({ ...card })) : [],
    );
  }, [promptId]);

  // Bind to a const so TypeScript keeps the narrowed type inside closures.
  const prompt = promptProp;
  if (!prompt || prompt.kind === 'TURN_ACTION') return null;

  const dispatch = (action: ClientAction) => onDispatch(action);

  const pass = () => {
    dispatch({ type: 'PASS', playerId: prompt.playerId, promptId: prompt.id });
  };

  const toggleCard = (uid: string, maxCount: number) => {
    setSelectedCardUids((prev) => {
      if (prev.includes(uid)) return prev.filter((item) => item !== uid);
      if (maxCount <= 1) return [uid];
      if (prev.length >= maxCount) return prev;
      return [...prev, uid];
    });
  };

  const togglePlayer = (id: string, maxCount: number) => {
    setSelectedPlayerIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (maxCount <= 1) return [id];
      if (prev.length >= maxCount) return prev;
      return [...prev, id];
    });
  };

  const facesFor = (uids: readonly string[]): CardFace[] =>
    uids
      .map((uid) => handByUid.get(uid))
      .filter((card): card is CardInstance => card !== undefined)
      .map((card) => cardFaceFromInstance(card, assetBaseUrl));

  const playerName = (id: string) => playerById.get(id)?.name ?? id;

  const buildView = (): { body: ReactNode; hint: string; confirm: ReactNode | null } => {
    switch (prompt.kind) {
      // -------------------------------------------------------------------
      case 'CHOOSE_COLOR': {
        return {
          body: (
            <div className="grid grid-cols-2 gap-3">
              {prompt.allowedColors.map((color) => {
                const meta = colorMeta(color);
                return (
                  <button
                    key={color}
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: 'RESPOND_COLOR',
                        playerId: prompt.playerId,
                        promptId: prompt.id,
                        color,
                      })
                    }
                    className={`flex h-24 items-center justify-center gap-2 rounded-2xl border text-xl font-bold shadow-lg shadow-black/30 transition active:scale-[0.98] ${meta.button}`}
                  >
                    <span className={`h-4 w-4 rounded-full ring-2 ring-white/70 ${meta.dot}`} />
                    {meta.cn}
                  </button>
                );
              })}
            </div>
          ),
          hint: '选择后立即生效',
          confirm: null,
        };
      }

      // -------------------------------------------------------------------
      case 'CHOOSE_TARGET': {
        const eligiblePlayers = prompt.eligiblePlayerIds
          .map((id) => playerById.get(id))
          .filter((player): player is PlayerPublicView => player !== undefined);
        const targetIds = selectedPlayerIds.filter((id) => prompt.eligiblePlayerIds.includes(id));
        const canConfirm = targetIds.length >= prompt.minCount && targetIds.length <= prompt.maxCount;

        return {
          body: (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {eligiblePlayers.map((player) => {
                  const selected = selectedPlayerIds.includes(player.id);
                  const maxed = !selected && selectedPlayerIds.length >= prompt.maxCount;
                  return (
                    <button
                      key={player.id}
                      type="button"
                      disabled={maxed}
                      aria-pressed={selected}
                      onClick={() => togglePlayer(player.id, prompt.maxCount)}
                      className={`flex min-w-[9.5rem] flex-1 items-center gap-2 rounded-xl border px-3 py-2 text-left transition ${
                        selected
                          ? 'border-amber-300/80 bg-amber-400/10 ring-1 ring-amber-300/50'
                          : 'border-slate-700 bg-slate-800/60 hover:border-amber-300/50'
                      } ${maxed ? 'cursor-not-allowed opacity-40' : ''}`}
                    >
                      <PlayerAvatar player={player} assetBaseUrl={assetBaseUrl} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-100">
                          {player.name}
                        </span>
                        <span className="block text-[11px] text-slate-400">
                          座位 {player.seatIndex + 1} · 手牌 {player.handCount}
                          {player.general ? ` · ${player.general.nameCn}` : ''}
                        </span>
                      </span>
                      {selected && <Check className="h-4 w-4 shrink-0 text-amber-300" />}
                    </button>
                  );
                })}
                {eligiblePlayers.length === 0 && (
                  <p className="text-xs text-slate-500">没有可选目标。</p>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                需选择 {prompt.minCount}
                {prompt.minCount === prompt.maxCount ? '' : `–${prompt.maxCount}`} 名目标 · 已选{' '}
                {targetIds.length}
              </p>
            </div>
          ),
          hint: `需选择 ${prompt.minCount}–${prompt.maxCount} 名目标`,
          confirm: (
            <PrimaryButton
              disabled={!canConfirm}
              onClick={() =>
                dispatch({
                  type: 'RESPOND_TARGETS',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  targetIds,
                })
              }
            >
              确认目标
            </PrimaryButton>
          ),
        };
      }

      // -------------------------------------------------------------------
      case 'CHOOSE_CARDS': {
        const cardUids = selectedCardUids.filter((uid) => prompt.eligibleCardUids.includes(uid));
        const canConfirm = cardUids.length >= prompt.minCount && cardUids.length <= prompt.maxCount;
        const isBlindPick =
          prompt.purpose === 'qixi_blind_discard' ||
          (prompt.eligibleCardUids.length > 0 &&
            prompt.eligibleCardUids.every((uid) => uid.startsWith('blind:')));

        if (isBlindPick) {
          const backUrl = joinAssetUrl(assetBaseUrl, CARD_BACK_ASSET.webp1x);
          const targetLabel = prompt.blindTargetId ? playerName(prompt.blindTargetId) : '目标角色';

          return {
            body: (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 ring-1 ring-inset ring-amber-400/40">
                    {purposeLabel(prompt.purpose)}
                  </span>
                  <span className="text-xs text-slate-300">
                    目标：<strong className="text-amber-100">{targetLabel}</strong>（共{' '}
                    {prompt.eligibleCardUids.length} 张暗牌）
                  </span>
                </div>

                <div className="flex flex-wrap gap-3">
                  {prompt.eligibleCardUids.map((token, fallbackIdx) => {
                    const parsed = /^blind:(\d+)$/.exec(token);
                    const slotNum = (parsed ? Number.parseInt(parsed[1]!, 10) : fallbackIdx) + 1;
                    const selected = selectedCardUids.includes(token);
                    return (
                      <button
                        key={token}
                        type="button"
                        aria-pressed={selected}
                        aria-label={`第 ${slotNum} 张暗牌`}
                        onClick={() => toggleCard(token, prompt.maxCount)}
                        className={`group relative flex flex-col items-center gap-1 rounded-xl border p-1.5 transition ${
                          selected
                            ? 'border-amber-300 bg-amber-400/20 shadow-[0_0_16px_rgba(251,191,36,0.35)] -translate-y-1'
                            : 'border-slate-700 bg-slate-800/70 hover:-translate-y-0.5 hover:border-amber-400/60 hover:bg-slate-800'
                        }`}
                      >
                        <div className="relative h-28 w-20 overflow-hidden rounded-lg">
                          {backUrl ? (
                            <img
                              src={backUrl}
                              alt={`暗牌 ${slotNum}`}
                              draggable={false}
                              className="h-full w-full object-contain"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center rounded-lg border border-amber-500/30 bg-slate-900 text-lg font-bold text-amber-300">
                              ?
                            </div>
                          )}
                          {selected && (
                            <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-amber-400 text-slate-950 shadow">
                              <Check className="h-3.5 w-3.5" strokeWidth={3} />
                            </span>
                          )}
                        </div>
                        <span
                          className={`text-[11px] font-semibold ${
                            selected ? 'text-amber-200' : 'text-slate-300'
                          }`}
                        >
                          第 {slotNum} 张
                        </span>
                      </button>
                    );
                  })}
                </div>

                <p className="text-[11px] text-slate-400">
                  点击任意暗牌槽位，确认后将弃置对应位置的牌（已选 {cardUids.length}/{prompt.maxCount}）。
                </p>
              </div>
            ),
            hint: '点选 1 张暗牌后确认弃置',
            confirm: (
              <PrimaryButton
                disabled={!canConfirm}
                onClick={() =>
                  dispatch({
                    type: 'RESPOND_CARDS',
                    playerId: prompt.playerId,
                    promptId: prompt.id,
                    cardUids,
                  })
                }
              >
                确认弃置
              </PrimaryButton>
            ),
          };
        }

        const faces = facesFor(prompt.eligibleCardUids);

        return {
          body: (
            <div className="space-y-3">
              <span className="inline-flex rounded-full bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 ring-1 ring-inset ring-slate-600/50">
                {purposeLabel(prompt.purpose)}
              </span>
              <div className="flex flex-wrap gap-2">
                {faces.map((face) => (
                  <CardTile
                    key={face.uid}
                    face={face}
                    selected={selectedCardUids.includes(face.uid)}
                    onClick={() => toggleCard(face.uid, prompt.maxCount)}
                  />
                ))}
                {faces.length === 0 && <p className="text-xs text-slate-500">没有可选的手牌。</p>}
              </div>
              <p className="text-[11px] text-slate-500">
                需选择 {prompt.minCount}
                {prompt.minCount === prompt.maxCount ? '' : `–${prompt.maxCount}`} 张 · 已选{' '}
                {cardUids.length}
              </p>
            </div>
          ),
          hint: '选择手牌后确认',
          confirm: (
            <PrimaryButton
              disabled={!canConfirm}
              onClick={() =>
                dispatch({
                  type: 'RESPOND_CARDS',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  cardUids,
                })
              }
            >
              确认选择
            </PrimaryButton>
          ),
        };
      }

      // -------------------------------------------------------------------
      case 'RESPOND_CHALLENGE': {
        const faces = facesFor(prompt.playableCardUids);
        const cardUid = selectedCardUids.find((uid) => prompt.playableCardUids.includes(uid));

        return {
          body: (
            <div className="space-y-4">
              <div className="flex items-center gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  响应失败将摸 <strong className="text-rose-100">{prompt.penalty}</strong> 张牌
                </span>
              </div>

              <section>
                <SectionTitle>可响应手牌</SectionTitle>
                <div className="flex flex-wrap gap-2">
                  {faces.map((face) => (
                    <CardTile
                      key={face.uid}
                      face={face}
                      selected={selectedCardUids.includes(face.uid)}
                      onClick={() => toggleCard(face.uid, 1)}
                    />
                  ))}
                  {faces.length === 0 && (
                    <p className="text-xs text-slate-500">没有可直接响应的手牌。</p>
                  )}
                </div>
              </section>

              {prompt.playableCombos.length > 0 && (
                <section>
                  <SectionTitle>可组合出牌</SectionTitle>
                  <div className="space-y-1.5">
                    {prompt.playableCombos.map((combo) => (
                      <button
                        key={combo.comboId}
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: 'PLAY_COMBO',
                            playerId: prompt.playerId,
                            promptId: prompt.id,
                            cardUids: combo.cardUids,
                            asSlug: combo.asSlug,
                          })
                        }
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-3 py-2 text-left transition hover:border-amber-300/50 hover:bg-slate-800"
                      >
                        <span className="text-sm text-slate-100">{combo.label}</span>
                        <span className="shrink-0 rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                          {combo.asSlug}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {prompt.activatableSkills.length > 0 && (
                <section>
                  <SectionTitle>可发动技能</SectionTitle>
                  <div className="space-y-1.5">
                    {prompt.activatableSkills.map((skill) => (
                      <SkillButton
                        key={skill.skillId}
                        name={skill.name}
                        desc={skill.desc}
                        onClick={() =>
                          dispatch({
                            type: 'ACTIVATE_SKILL',
                            playerId: prompt.playerId,
                            promptId: prompt.id,
                            skillId: skill.skillId,
                          })
                        }
                      />
                    ))}
                  </div>
                </section>
              )}
            </div>
          ),
          hint: '打出一张牌 / 组合或发动技能；放弃则承受惩罚',
          confirm: (
            <PrimaryButton
              disabled={!cardUid}
              onClick={() => {
                if (!cardUid) return;
                dispatch({
                  type: 'PLAY_CARD',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  cardUid,
                });
              }}
            >
              打出所选牌
            </PrimaryButton>
          ),
        };
      }

      // -------------------------------------------------------------------
      case 'RESPOND_WUXIE': {
        const faces = facesFor(prompt.wuxieCardUids);

        return {
          body: (
            <div className="space-y-4">
              <div
                className={`rounded-xl border px-4 py-3 ${
                  prompt.isCurrentlyCanceled
                    ? 'border-emerald-400/40 bg-emerald-500/10'
                    : 'border-amber-400/40 bg-amber-500/10'
                }`}
              >
                <p className="text-sm text-slate-100">
                  目标锦囊：<strong className="text-amber-100">{prompt.targetTrickName}</strong>
                </p>
                <p className="mt-1 text-[11px] text-slate-400">
                  作用于 {playerName(prompt.targetPlayerId)}
                </p>
                <span
                  className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${
                    prompt.isCurrentlyCanceled
                      ? 'bg-emerald-500/20 text-emerald-200 ring-emerald-400/40'
                      : 'bg-amber-500/20 text-amber-200 ring-amber-400/40'
                  }`}
                >
                  {prompt.isCurrentlyCanceled ? '当前已被抵消' : '当前生效中'}
                </span>
              </div>

              <section>
                <SectionTitle>手中的【无懈可击】</SectionTitle>
                <div className="flex flex-wrap gap-2">
                  {faces.map((face) => (
                    <CardTile
                      key={face.uid}
                      face={face}
                      selected={false}
                      onClick={() =>
                        dispatch({
                          type: 'PLAY_CARD',
                          playerId: prompt.playerId,
                          promptId: prompt.id,
                          cardUid: face.uid,
                        })
                      }
                    />
                  ))}
                  {faces.length === 0 && (
                    <p className="text-xs text-slate-500">你手中没有【无懈可击】。</p>
                  )}
                </div>
              </section>

              <p className="text-[11px] leading-relaxed text-slate-500">
                打出【无懈可击】会翻转此锦囊的结算状态；也可以放弃响应。
              </p>
            </div>
          ),
          hint: prompt.isCurrentlyCanceled ? '可再次抵消，恢复锦囊生效' : '可打出【无懈可击】抵消此锦囊',
          confirm: null,
        };
      }

      // -------------------------------------------------------------------
      case 'RESPOND_NANMAN': {
        const meta = colorMeta(prompt.requiredColor);
        const faces = facesFor(prompt.playableShaUids);

        return {
          body: (
            <div className="space-y-4">
              <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-3 text-sm text-slate-200">
                <span className={`h-3 w-3 rounded-full ring-1 ring-black/40 ${meta.dot}`} />
                要求颜色：<strong className={meta.text}>{meta.cn}色</strong>【杀】
              </div>

              <section>
                <SectionTitle>可打出的【杀】</SectionTitle>
                <div className="flex flex-wrap gap-2">
                  {faces.map((face) => (
                    <CardTile
                      key={face.uid}
                      face={face}
                      selected={false}
                      onClick={() =>
                        dispatch({
                          type: 'PLAY_CARD',
                          playerId: prompt.playerId,
                          promptId: prompt.id,
                          cardUid: face.uid,
                        })
                      }
                    />
                  ))}
                  {faces.length === 0 && (
                    <p className="text-xs text-slate-500">没有符合颜色要求的【杀】。</p>
                  )}
                </div>
              </section>

              {prompt.activatableSkills.length > 0 && (
                <section>
                  <SectionTitle>可发动技能</SectionTitle>
                  <div className="space-y-1.5">
                    {prompt.activatableSkills.map((skill) => (
                      <SkillButton
                        key={skill.skillId}
                        name={skill.name}
                        desc={skill.desc}
                        onClick={() =>
                          dispatch({
                            type: 'ACTIVATE_SKILL',
                            playerId: prompt.playerId,
                            promptId: prompt.id,
                            skillId: skill.skillId,
                          })
                        }
                      />
                    ))}
                  </div>
                </section>
              )}

              <p className="text-[11px] leading-relaxed text-slate-500">
                打出一张符合颜色要求的【杀】；若放弃则摸 1 张牌。
              </p>
            </div>
          ),
          hint: `打出${meta.cn}色【杀】或放弃摸牌`,
          confirm: null,
        };
      }

      // -------------------------------------------------------------------
      case 'RESPOND_SUBSTITUTE': {
        const faces = facesFor(prompt.eligibleCardUids);
        const cardUid = selectedCardUids.find((uid) => prompt.eligibleCardUids.includes(uid));
        const slugLabel = prompt.requestedSlug === 'shan' ? '闪' : '杀';
        const requiredColor = prompt.requiredColor ? colorMeta(prompt.requiredColor) : null;

        return {
          body: (
            <div className="space-y-4">
              <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-4 py-3">
                <p className="text-sm text-slate-100">
                  {playerName(prompt.requesterId)} 发动{' '}
                  <strong className="text-sky-200">【{prompt.skillId}】</strong>
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-slate-400">
                  请求你代替打出
                  {requiredColor && (
                    <span className="inline-flex items-center gap-1">
                      <span className={`h-2 w-2 rounded-full ${requiredColor.dot}`} />
                      <span className={requiredColor.text}>{requiredColor.cn}色</span>
                    </span>
                  )}
                  【{slugLabel}】
                </p>
              </div>

              <section>
                <SectionTitle>可代替打出的手牌</SectionTitle>
                <div className="flex flex-wrap gap-2">
                  {faces.map((face) => (
                    <CardTile
                      key={face.uid}
                      face={face}
                      selected={selectedCardUids.includes(face.uid)}
                      onClick={() => toggleCard(face.uid, 1)}
                    />
                  ))}
                  {faces.length === 0 && (
                    <p className="text-xs text-slate-500">没有可作为【{slugLabel}】打出的手牌。</p>
                  )}
                </div>
              </section>
            </div>
          ),
          hint: `选择一张手牌视为【${slugLabel}】打出`,
          confirm: (
            <PrimaryButton
              disabled={!cardUid}
              onClick={() => {
                if (!cardUid) return;
                dispatch({
                  type: 'PLAY_CARD',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  cardUid,
                  asSlug: prompt.requestedSlug,
                  ...(prompt.requiredColor ? { chosenColor: prompt.requiredColor } : {}),
                });
              }}
            >
              代替打出
            </PrimaryButton>
          ),
        };
      }

      // -------------------------------------------------------------------
      case 'RESPOND_YES_NO': {
        const qingnangColor =
          prompt.sourceEffectId === 'huatuo.qingnang' &&
          typeof prompt.contextData?.baseColor === 'string'
            ? colorMeta(prompt.contextData.baseColor)
            : null;

        return {
          body: (
            <div className="space-y-3">
              {qingnangColor && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${qingnangColor.dot}`} />
                  <span>
                    当前基准色：<strong className={qingnangColor.text}>{qingnangColor.cn}色</strong>
                    （视同为其打出一张{qingnangColor.cn}色【桃】，可弃任意张同色牌并结束其本轮出牌）
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: 'RESPOND_YES_NO',
                      playerId: prompt.playerId,
                      promptId: prompt.id,
                      choice: true,
                    })
                  }
                  className="flex h-20 items-center justify-center rounded-2xl border border-emerald-400/50 bg-emerald-600/20 text-base font-bold text-emerald-100 transition hover:bg-emerald-600/30 active:scale-[0.98]"
                >
                  {prompt.yesLabel}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: 'RESPOND_YES_NO',
                      playerId: prompt.playerId,
                      promptId: prompt.id,
                      choice: false,
                    })
                  }
                  className="flex h-20 items-center justify-center rounded-2xl border border-slate-500/60 bg-slate-700/40 text-base font-bold text-slate-200 transition hover:bg-slate-700/70 active:scale-[0.98]"
                >
                  {prompt.noLabel}
                </button>
              </div>
            </div>
          ),
          hint: '请做出选择',
          confirm: null,
        };
      }

      // -------------------------------------------------------------------
      case 'REORDER_CARDS': {
        const list = reorderCards.length > 0 ? reorderCards : prompt.cards;

        const move = (index: number, delta: number) => {
          setReorderCards((prev) => {
            const base = prev.length > 0 ? prev : prompt.cards;
            const next = [...base];
            const [item] = next.splice(index, 1);
            if (!item) return next;
            const target = Math.min(Math.max(index + delta, 0), next.length);
            next.splice(target, 0, item);
            return next;
          });
        };

        return {
          body: (
            <div className="space-y-3">
              <p className="text-[11px] text-slate-500">从上（牌堆顶）到下（牌堆底）调整顺序。</p>
              <ol className="space-y-1.5">
                {list.map((card, index) => (
                  <li
                    key={card.uid}
                    className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-2 py-1.5"
                  >
                    <span className="w-5 shrink-0 text-center text-[11px] tabular-nums text-slate-500">
                      {index + 1}
                    </span>
                    <span className="flex h-12 w-9 shrink-0 items-center justify-center overflow-hidden rounded bg-slate-900">
                      <CardImage
                        src={joinAssetUrl(assetBaseUrl, card.assetWebp1x)}
                        alt={card.nameCn}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-200">
                      {card.nameCn}
                    </span>
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/40 ${colorMeta(card.baseColor).dot}`}
                    />
                    <button
                      type="button"
                      aria-label={`上移 ${card.nameCn}`}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-600 text-slate-300 transition hover:border-amber-300/60 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`下移 ${card.nameCn}`}
                      disabled={index === list.length - 1}
                      onClick={() => move(index, 1)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-600 text-slate-300 transition hover:border-amber-300/60 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                onClick={() => setReorderCards(prompt.cards.map((card) => ({ ...card })))}
                className="text-[11px] text-slate-400 underline decoration-slate-600 underline-offset-2 transition hover:text-amber-300"
              >
                重置为原顺序
              </button>
            </div>
          ),
          hint: '确认后按此顺序放回牌堆顶',
          confirm: (
            <PrimaryButton
              onClick={() =>
                dispatch({
                  type: 'RESPOND_REORDER',
                  playerId: prompt.playerId,
                  promptId: prompt.id,
                  orderedCardUids: list.map((card) => card.uid),
                })
              }
            >
              确认顺序
            </PrimaryButton>
          ),
        };
      }

      // -------------------------------------------------------------------
      case 'RESPOND_PREVENT_WIN': {
        const faces = facesFor(prompt.usableCardUids);
        const chosenCards = selectedCardUids.filter((uid) => prompt.usableCardUids.includes(uid));

        return {
          body: (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3">
                <p className="flex items-center gap-2 text-sm font-semibold text-amber-100">
                  <Trophy className="h-4 w-4" />
                  {playerName(prompt.winningPlayerId)} 即将获胜
                </p>
                <p className="mt-1 text-[11px] text-amber-200/80">
                  发动技能可阻止其胜利结算，否则对局立即结束。
                </p>
              </div>

              <section>
                <SectionTitle>可发动技能</SectionTitle>
                <div className="space-y-1.5">
                  {prompt.activatableSkills.map((skill) => (
                    <SkillButton
                      key={skill.skillId}
                      name={skill.name}
                      desc={skill.desc}
                      onClick={() =>
                        dispatch({
                          type: 'ACTIVATE_SKILL',
                          playerId: prompt.playerId,
                          promptId: prompt.id,
                          skillId: skill.skillId,
                          ...(chosenCards.length > 0 ? { cardUids: chosenCards } : {}),
                        })
                      }
                    />
                  ))}
                  {prompt.activatableSkills.length === 0 && (
                    <p className="text-xs text-slate-500">没有可发动的阻止技能。</p>
                  )}
                </div>
              </section>

              {faces.length > 0 && (
                <section>
                  <SectionTitle>可用于发动的手牌</SectionTitle>
                  <div className="flex flex-wrap gap-2">
                    {faces.map((face) => (
                      <CardTile
                        key={face.uid}
                        face={face}
                        selected={selectedCardUids.includes(face.uid)}
                        onClick={() => toggleCard(face.uid, 2)}
                      />
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    部分技能需要弃置手牌，可先选牌再发动技能。
                  </p>
                </section>
              )}
            </div>
          ),
          hint: '发动技能阻止胜利结算',
          confirm: null,
        };
      }

      // -------------------------------------------------------------------
      default:
        return { body: null, hint: '', confirm: null };
    }
  };

  const view = buildView();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="response-modal-title"
    >
      <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-sm" />
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 280, damping: 26 }}
        className="relative flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-amber-400/25 bg-slate-900/95 text-slate-100 shadow-2xl shadow-black/70"
      >
        <header className="flex items-start gap-3 border-b border-amber-400/15 bg-gradient-to-r from-amber-500/15 via-slate-900/0 to-slate-900/0 px-5 py-4">
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300 ring-1 ring-inset ring-amber-300/30">
            <PromptIcon kind={prompt.kind} />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              id="response-modal-title"
              className="text-base font-semibold tracking-wide text-amber-100"
            >
              {prompt.title}
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-400">{prompt.description}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {prompt.timeoutMs !== undefined && (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-400 ring-1 ring-inset ring-slate-600/50">
                  <Clock className="h-3 w-3" />
                  限时 {Math.ceil(prompt.timeoutMs / 1000)}s
                </span>
              )}
              {prompt.sourceEffectId && (
                <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-300 ring-1 ring-inset ring-indigo-400/25">
                  effect:{prompt.sourceEffectId}
                </span>
              )}
              {prompt.sourceEventId && (
                <span className="rounded-full bg-slate-800/80 px-2 py-0.5 font-mono text-[10px] text-slate-500 ring-1 ring-inset ring-slate-600/40">
                  event:{prompt.sourceEventId}
                </span>
              )}
            </div>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{view.body}</div>

        <footer className="flex items-center justify-between gap-3 border-t border-slate-700/60 bg-slate-950/40 px-5 py-3">
          <p className="min-w-0 text-[11px] leading-relaxed text-slate-500">{view.hint}</p>
          <div className="flex shrink-0 items-center gap-2">
            {prompt.canPass && (
              <button
                type="button"
                onClick={pass}
                className="rounded-xl border border-slate-600 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-slate-100 active:scale-[0.98]"
              >
                {passLabelFor(prompt)}
              </button>
            )}
            {view.confirm}
          </div>
        </footer>
      </motion.div>
    </div>
  );
}

export default ResponseModal;
