import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Braces,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Home,
  Layers,
  Network,
  RotateCcw,
  Settings2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  ClientAction,
  GeneralInfo,
  MonoColor,
  PendingPrompt,
  RulePolicy,
  TurnActionPrompt,
} from '@u3k/protocol';
import {
  composeRulePacks,
  createEngineHelpers,
  createMatchState,
  drainStack,
  projectStateForPlayer,
  resetTurnTransientState,
  type EngineRegistry,
  type EngineState,
  type InteractionRule,
} from '@u3k/engine';
import {
  BASE_U3K_RULE_PACK,
  CARD_BACK_ASSET,
  POLICY_PRESETS,
  buildStandardDeck,
  createCardInstance,
} from '@u3k/rules-pack';
import { chooseBotAction } from '@u3k/ai';
import { SeatRing } from '../components/SeatRing';
import { BaseCardArea } from '../components/BaseCardArea';
import { CardHand, type PlayableCombo } from '../components/CardHand';
import { ResponseModal } from '../components/ResponseModal';
import { ActionLog } from '../components/ActionLog';
import { ScenarioBuilder, type ScenarioConfig } from '../components/ScenarioBuilder';
import InteractionMatrixView from '../components/InteractionMatrixView';
import PolicyConfigPanel, { type PolicyPresetId } from '../components/PolicyConfigPanel';
import { getAssetBaseUrl, getGeneralPortraitUrl } from '../lib/assetUrl';
import { useGameStore } from '../stores/gameStore';

// ---------------------------------------------------------------------------
// Constants & small helpers
// ---------------------------------------------------------------------------

type SandboxTab = 'scenario' | 'matrix' | 'policy' | 'debug';

interface TabMeta {
  id: SandboxTab;
  label: string;
  icon: LucideIcon;
}

const TABS: TabMeta[] = [
  { id: 'scenario', label: '局面构造', icon: Layers },
  { id: 'matrix', label: '效果矩阵', icon: Network },
  { id: 'policy', label: '边界策略', icon: Settings2 },
  { id: 'debug', label: '栈与导出', icon: Braces },
];

const GOD_VIEW_ID = '__god_view__';
const DEFAULT_SANDBOX_SEED = 20260101;
const SETUP_SEED_CARD_DEF = 'wind_sha_red';

const TOOLBAR_BUTTON_CLASS =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-200 transition hover:border-amber-400/60 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40';

const PHASE_TEXT_CLASS: Record<string, string> = {
  BEFORE: 'text-sky-300',
  RESPONSE: 'text-amber-300',
  APPLY: 'text-emerald-300',
  AFTER: 'text-violet-300',
  CLEANUP: 'text-slate-400',
};

const PROMPT_LABELS: Record<PendingPrompt['kind'], string> = {
  TURN_ACTION: '回合行动',
  CHOOSE_COLOR: '选择颜色',
  CHOOSE_TARGET: '选择目标',
  CHOOSE_CARDS: '选择手牌',
  RESPOND_CHALLENGE: '响应决战',
  RESPOND_WUXIE: '响应锦囊',
  RESPOND_NANMAN: '响应南蛮入侵',
  RESPOND_SUBSTITUTE: '请求代替出牌',
  RESPOND_YES_NO: '选择是/否',
  REORDER_CARDS: '调整牌序',
  RESPOND_PREVENT_WIN: '阻止胜利结算',
};

const SKILL_TYPE_LABELS: Record<string, string> = {
  normal: '普通技',
  limited: '限定技',
  locked: '锁定技',
};

function cloneScenarioConfig(config: ScenarioConfig): ScenarioConfig {
  return {
    ...config,
    players: config.players.map((player) => ({
      ...player,
      handDefIds: [...player.handDefIds],
    })),
    topDeckDefIds: [...config.topDeckDefIds],
  };
}

/** Uids of cards that may be dispatched through CardHand as PLAY_CARD. */
function handPlayableUids(prompt: PendingPrompt | null): string[] {
  if (!prompt) return [];
  if (prompt.kind === 'TURN_ACTION' || prompt.kind === 'RESPOND_CHALLENGE') {
    return prompt.playableCardUids;
  }
  if (prompt.kind === 'RESPOND_NANMAN') return prompt.playableShaUids;
  return [];
}

function handPlayableCombos(prompt: PendingPrompt | null): PlayableCombo[] {
  if (!prompt) return [];
  if (prompt.kind === 'TURN_ACTION' || prompt.kind === 'RESPOND_CHALLENGE') {
    return prompt.playableCombos;
  }
  return [];
}

function isHandPrompt(prompt: PendingPrompt | null): prompt is PendingPrompt {
  return (
    prompt !== null &&
    (prompt.kind === 'TURN_ACTION' ||
      prompt.kind === 'RESPOND_CHALLENGE' ||
      prompt.kind === 'RESPOND_NANMAN')
  );
}

/**
 * Build a fully staged sandbox match from a ScenarioBuilder config:
 * exact hands, base card, ordered top deck, chain/lightning flags, chosen
 * starting seat. The engine setup runs first on a throwaway deck, then the
 * table is rebuilt and the opening TURN_START is replayed so the prompt sees
 * the staged hands.
 */
function buildScenarioState(config: ScenarioConfig, registry: EngineRegistry): EngineState {
  if (config.players.length === 0) throw new Error('场景至少需要一名玩家');

  const baseCard = createCardInstance(config.baseCardDefId, `scn_base_${config.seed}`);
  const topDeckCards = config.topDeckDefIds.map((defId, index) =>
    createCardInstance(defId, `scn_top_${config.seed}_${index}`),
  );
  const hands = config.players.map((player, playerIndex) =>
    player.handDefIds.map((defId, cardIndex) =>
      createCardInstance(defId, `scn_hand_${config.seed}_${playerIndex}_${cardIndex}`),
    ),
  );

  const startingPlayerId =
    config.players.find((player) => player.hasLightning !== true)?.id ?? config.players[0]!.id;

  const state = createMatchState(registry, {
    matchId: `sandbox_scenario_${config.seed}_${Date.now().toString(36)}`,
    seed: config.seed,
    mode: 'uno',
    players: config.players.map((player) => ({
      id: player.id,
      name: player.name,
      isBot: false,
      ...(player.generalSlug ? { generalSlug: player.generalSlug } : {}),
    })),
    startingPlayerId,
    skipInitialDeal: true,
    customDeck: [createCardInstance(SETUP_SEED_CARD_DEF, `scn_setup_${config.seed}`)],
  });

  state.players.forEach((player, index) => {
    const spec = config.players[index];
    if (!spec) return;
    player.hand = hands[index] ?? [];
    player.isChained = spec.isChained === true;
    player.hasLightning = spec.hasLightning === true;
    player.isFlipped = false;
    player.hasLeftGame = false;
    player.wushuangDeclared = false;
    player.wushuangVulnerable = false;
    player.wushuangMissedLastCycle = false;
    player.markers = {};
    player.usedLimitedSkills = [];
    player.lostSkills = [];
    player.identityRevealed = false;
    player.turnFlags = {};
    player.matchFlags = {};
  });

  const wildBase = baseCard.baseColor === 'wild';
  const baseColor: MonoColor = wildBase ? 'red' : (baseCard.baseColor as MonoColor);
  state.baseCard = { card: baseCard, effectiveColor: baseColor, matchContent: true };
  state.deck = [...topDeckCards, ...buildStandardDeck()];
  state.discardPile = [];
  state.challenge = null;
  state.winner = null;
  state.phase = 'playing';
  state.turnNumber = 0;
  state.direction = 'ccw';
  state.currentPlayerId = startingPlayerId;
  state.turnPhase = 'TURN_START';
  state.stack = [];
  state.pendingPrompt = null;
  state.pendingContinuation = null;
  state.logs = [];
  resetTurnTransientState(state);

  const helpers = createEngineHelpers(state, registry);
  helpers.addLog({
    type: 'system',
    text: `沙盒局面载入：${config.players.length} 名玩家，基准牌 ${baseCard.nameCn}${
      wildBase ? '（多色基准牌默认取红色）' : ''
    }`,
  });
  helpers.pushEvent({ type: 'TURN_START', playerId: startingPlayerId });
  drainStack(state, registry);

  return state;
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function SandboxPage() {
  const store = useGameStore();

  const [tab, setTab] = useState<SandboxTab>('scenario');
  const [panelOpen, setPanelOpen] = useState(true);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [inspectGeneral, setInspectGeneral] = useState<GeneralInfo | null>(null);
  const [overlayText, setOverlayText] = useState('');
  const lastScenarioRef = useRef<ScenarioConfig | null>(null);

  const assetBaseUrl = getAssetBaseUrl();
  const sandboxState = store.sandboxState;
  const view = store.sandboxView;
  const viewer = store.sandboxViewerId;

  useEffect(() => {
    const current = useGameStore.getState();
    if (!current.sandboxState) {
      current.initSandboxMatch({ seed: DEFAULT_SANDBOX_SEED });
    }
    setOverlayText(useGameStore.getState().exportOverlayJson());
  }, []);

  useEffect(() => {
    if (!inspectGeneral) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspectGeneral(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectGeneral]);

  const registry = useMemo(() => {
    try {
      return composeRulePacks([BASE_U3K_RULE_PACK], {
        policyOverrides: store.policyOverrides,
        overlay: store.overlay,
      });
    } catch {
      return null;
    }
  }, [store.policyOverrides, store.overlay]);

  const rules = useMemo<InteractionRule[]>(
    () => (registry ? Array.from(registry.interactions.values()) : []),
    [registry],
  );

  const policy: RulePolicy = sandboxState?.policy ?? registry?.policy ?? POLICY_PRESETS.official_balanced;
  const players = view?.players ?? [];
  const currentPlayer = players.find((player) => player.id === view?.currentPlayerId) ?? null;
  const waitingPlayer = view?.waitingForPlayerId
    ? players.find((player) => player.id === view.waitingForPlayerId) ?? null
    : null;

  const viewerPlayer = viewer ? players.find((player) => player.id === viewer) ?? null : null;
  const pendingPrompt = view?.pendingPrompt ?? null;
  const viewerPrompt =
    pendingPrompt && viewer !== null && pendingPrompt.playerId === viewer ? pendingPrompt : null;
  const turnPrompt: TurnActionPrompt | null =
    viewerPrompt?.kind === 'TURN_ACTION' ? viewerPrompt : null;
  const responsePrompt =
    viewerPrompt !== null && viewerPrompt.kind !== 'TURN_ACTION' ? viewerPrompt : null;

  const selfHand = viewerPlayer?.visibleHand ?? [];
  const playableUids = handPlayableUids(viewerPrompt);
  const playableCombos = handPlayableCombos(viewerPrompt);
  const handEnabled = Boolean(viewer && isHandPrompt(viewerPrompt));

  const canDraw = Boolean(turnPrompt?.canDraw && view?.phase === 'playing' && view?.winner === null);
  const canDeclareWushuang = Boolean(
    turnPrompt?.canDeclareWushuang && view?.phase === 'playing' && view?.winner === null,
  );

  const stackFrames = sandboxState ? [...sandboxState.stack].reverse() : [];
  const promptJson = JSON.stringify(sandboxState?.pendingPrompt ?? null, null, 2);

  const showNotice = useCallback((tone: 'ok' | 'err', text: string) => {
    setNotice({ tone, text });
  }, []);

  const dispatchAction = useCallback((action: ClientAction) => {
    const result = useGameStore.getState().dispatchSandboxAction(action);
    if (result && !result.ok) {
      setNotice({ tone: 'err', text: result.error ?? '沙盒操作被拒绝' });
    } else {
      setNotice(null);
    }
  }, []);

  const handleViewerChange = (value: string) => {
    useGameStore.getState().setSandboxViewerId(value === GOD_VIEW_ID ? null : value);
    setNotice(null);
  };

  const handleUndo = () => {
    const ok = useGameStore.getState().undoSandboxStep();
    if (!ok) showNotice('err', '没有可撤销的步骤');
    else setNotice(null);
  };

  const handleAiStep = () => {
    const current = useGameStore.getState();
    const state = current.sandboxState;
    const currentView = current.sandboxView;
    if (!state || !currentView) return;

    const botId = currentView.pendingPrompt?.playerId ?? currentView.currentPlayerId;
    const botView = projectStateForPlayer(state, botId, {
      includeDebug: true,
      recentLogLimit: 200,
    });
    const action = chooseBotAction(botView, botId, 'normal');
    if (!action) {
      showNotice('err', `${botId} 当前没有可执行的合法动作`);
      return;
    }

    const result = current.dispatchSandboxAction(action);
    if (result && !result.ok) {
      showNotice('err', result.error ?? 'AI 动作被拒绝');
    } else {
      showNotice('ok', `AI 已代 ${botId} 执行 ${action.type}`);
    }
  };

  const handleReset = () => {
    const current = useGameStore.getState();
    const scenario = lastScenarioRef.current;
    if (scenario) {
      loadScenario(cloneScenarioConfig(scenario));
      return;
    }

    const state = current.sandboxState;
    if (!state) {
      current.initSandboxMatch({ seed: DEFAULT_SANDBOX_SEED });
      setNotice(null);
      return;
    }

    current.initSandboxMatch({
      seed: state.seed,
      players: state.players.map((player) => ({
        id: player.id,
        name: player.name,
        isBot: player.isBot,
        ...(player.general ? { generalSlug: player.general.slug } : {}),
      })),
      viewerId: current.sandboxViewerId,
      policyOverrides: current.policyOverrides,
      overlay: current.overlay,
    });
    setNotice(null);
  };

  function loadScenario(config: ScenarioConfig) {
    try {
      const current = useGameStore.getState();
      const composedRegistry = composeRulePacks([BASE_U3K_RULE_PACK], {
        policyOverrides: current.policyOverrides,
        overlay: current.overlay,
      });
      const previousViewer = current.sandboxViewerId;
      const state = buildScenarioState(config, composedRegistry);

      lastScenarioRef.current = cloneScenarioConfig(config);
      current.setSandboxState(state);

      const desiredViewer =
        previousViewer === null
          ? null
          : config.players.some((player) => player.id === previousViewer)
            ? previousViewer
            : state.currentPlayerId;
      current.setSandboxViewerId(desiredViewer);
      setNotice(null);
    } catch (error) {
      showNotice('err', error instanceof Error ? error.message : String(error));
    }
  }

  const handlePlayCard = (uid: string) => {
    if (!viewer || !viewerPrompt || !playableUids.includes(uid)) return;
    dispatchAction({
      type: 'PLAY_CARD',
      playerId: viewer,
      cardUid: uid,
      promptId: viewerPrompt.id,
    });
  };

  const handlePlayCombo = (combo: { cardUids: string[]; asSlug: string }) => {
    if (!viewer || !viewerPrompt) return;
    dispatchAction({
      type: 'PLAY_COMBO',
      playerId: viewer,
      cardUids: combo.cardUids,
      asSlug: combo.asSlug,
      promptId: viewerPrompt.id,
    });
  };

  const handleDraw = () => {
    if (!viewer || !turnPrompt || !canDraw) return;
    dispatchAction({ type: 'DRAW_CARD', playerId: viewer, promptId: turnPrompt.id });
  };

  const handleDeclareWushuang = () => {
    if (!viewer || !canDeclareWushuang) return;
    dispatchAction({ type: 'DECLARE_WUSHUANG', playerId: viewer });
  };

  const handleCatchWushuang = (targetId: string) => {
    const actor = viewer ?? view?.pendingPrompt?.playerId ?? view?.currentPlayerId ?? null;
    if (!actor) return;
    if (actor === targetId) {
      showNotice('err', '不能抓自己的无双，请切换到其他玩家视角');
      return;
    }
    dispatchAction({ type: 'CATCH_WUSHUANG', playerId: actor, targetId });
  };

  const handleActivateSkill = (skillId: string) => {
    if (!viewer || !turnPrompt) return;
    dispatchAction({
      type: 'ACTIVATE_SKILL',
      playerId: viewer,
      skillId,
      promptId: turnPrompt.id,
    });
  };

  const handleEndTurn = () => {
    if (!viewer || !turnPrompt || !turnPrompt.canPass) return;
    dispatchAction({ type: 'PASS', playerId: viewer, promptId: turnPrompt.id });
  };

  const handleToggleRule = (ruleId: string, enabled: boolean) => {
    useGameStore.getState().toggleInteractionRule(ruleId, enabled);
  };

  const handleChangePriority = (ruleId: string, priority: number) => {
    useGameStore.getState().setInteractionPriority(ruleId, priority);
  };

  const handleChangeMatchMode = (ruleId: string, mode: 'effective' | 'base') => {
    const current = useGameStore.getState();
    const { overlay } = current;
    const overrides = overlay.interactionOverrides ?? [];
    const interactionOverrides = overrides.some((entry) => entry.id === ruleId)
      ? overrides.map((entry) => (entry.id === ruleId ? { ...entry, matchMode: mode } : entry))
      : [...overrides, { id: ruleId, matchMode: mode }];
    useGameStore.setState({ overlay: { ...overlay, interactionOverrides } });
  };

  const handlePolicyChange = (patch: Partial<RulePolicy>) => {
    useGameStore.getState().updateSandboxPolicy(patch);
  };

  const handleApplyPolicyPreset = (preset: PolicyPresetId) => {
    useGameStore.getState().updateSandboxPolicy(POLICY_PRESETS[preset]);
  };

  const handleResetPolicy = () => {
    useGameStore.getState().resetSandboxPolicy();
    showNotice('ok', '边界策略已恢复默认');
  };

  const handleExportOverlay = () => {
    setOverlayText(useGameStore.getState().exportOverlayJson());
    showNotice('ok', '已生成当前 Overlay JSON');
  };

  const handleCopyOverlay = async () => {
    const text = overlayText || useGameStore.getState().exportOverlayJson();
    setOverlayText(text);
    try {
      await navigator.clipboard.writeText(text);
      showNotice('ok', 'Overlay JSON 已复制到剪贴板');
    } catch {
      showNotice('err', '复制失败，请手动选择文本框内容');
    }
  };

  const handleImportOverlay = () => {
    const current = useGameStore.getState();
    const ok = current.importOverlayJson(overlayText);
    if (!ok) {
      showNotice('err', useGameStore.getState().sandboxError ?? 'Overlay JSON 导入失败');
      return;
    }
    setOverlayText(useGameStore.getState().exportOverlayJson());
    showNotice('ok', 'Overlay 已导入并立即作用于沙盒引擎');
  };

  const alert = notice ?? (store.sandboxError ? { tone: 'err' as const, text: store.sandboxError } : null);

  return (
    <div className="min-h-dvh bg-slate-950 text-amber-50">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(120,53,15,0.28),transparent_55%),radial-gradient(ellipse_at_bottom,rgba(2,6,23,0.98),rgba(2,6,23,1))]"
      />

      {/* ------------------------------------------------------------ toolbar */}
      <header className="sticky top-0 z-40 border-b border-amber-500/20 bg-slate-950/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1800px] flex-wrap items-center gap-2 px-3 py-2">
          <button
            type="button"
            onClick={() => store.setActivePage('lobby')}
            className={TOOLBAR_BUTTON_CLASS}
          >
            <Home className="h-3.5 w-3.5" aria-hidden="true" />
            返回大厅
          </button>

          <span className="hidden items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-xs font-semibold text-amber-200 sm:inline-flex">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            规则调试沙盒
          </span>

          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-300">
            <Eye className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
            <span className="text-slate-500">视角</span>
            <select
              value={viewer ?? GOD_VIEW_ID}
              onChange={(event) => handleViewerChange(event.target.value)}
              className="max-w-[9rem] bg-transparent text-xs text-slate-100 outline-none"
              aria-label="切换沙盒视角"
            >
              <option value={GOD_VIEW_ID} className="bg-slate-900">
                上帝视角
              </option>
              {players.map((player) => (
                <option key={player.id} value={player.id} className="bg-slate-900">
                  {player.name}
                  {player.general ? ` · ${player.general.nameCn}` : ''}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={handleUndo}
            disabled={store.sandboxHistory.length === 0}
            className={TOOLBAR_BUTTON_CLASS}
            title="回退到上一个操作前"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            撤销一步
          </button>

          <button
            type="button"
            onClick={handleAiStep}
            disabled={!sandboxState}
            className={TOOLBAR_BUTTON_CLASS}
            title="让 AI 为当前需要行动的玩家执行一步"
          >
            <Bot className="h-3.5 w-3.5" aria-hidden="true" />
            AI 代走一步
          </button>

          <button
            type="button"
            onClick={handleReset}
            disabled={!sandboxState}
            className={TOOLBAR_BUTTON_CLASS}
            title="按当前场景重新开局"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            重置当前局
          </button>

          <div className="ml-auto flex items-center gap-2 text-[11px] text-slate-500">
            <span className="rounded border border-slate-700 px-1.5 py-0.5 tabular-nums">
              种子 {sandboxState?.seed ?? '—'}
            </span>
            <span className="rounded border border-slate-700 px-1.5 py-0.5 tabular-nums">
              第 {view?.turnNumber ?? 0} 回合
            </span>
            {view?.waitingForPlayerId && (
              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-amber-200">
                等待 {waitingPlayer?.name ?? view.waitingForPlayerId}
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="relative mx-auto flex w-full max-w-[1800px] flex-col gap-3 p-3 lg:flex-row lg:items-start">
        {/* ------------------------------------------------------ control panel */}
        <aside
          className={[
            'shrink-0 lg:sticky lg:top-[4.75rem]',
            panelOpen ? 'w-full lg:w-[430px]' : 'w-full lg:w-12',
          ].join(' ')}
        >
          {panelOpen ? (
            <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-700/70 bg-slate-950/80 shadow-xl lg:max-h-[calc(100dvh-5.5rem)]">
              <div className="flex items-center gap-1 border-b border-slate-800 px-1.5 py-1.5">
                {TABS.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      className={[
                        'inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition',
                        active
                          ? 'bg-amber-400/15 text-amber-200'
                          : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200',
                      ].join(' ')}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline lg:inline">{item.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setPanelOpen(false)}
                  className="ml-auto rounded-lg p-1.5 text-slate-500 hover:bg-slate-800/70 hover:text-amber-200"
                  title="折叠控制面板"
                  aria-label="折叠控制面板"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3">
                {tab === 'scenario' && <ScenarioBuilder onLoadScenario={loadScenario} />}

                {tab === 'matrix' && (
                  <div className="space-y-2">
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      实时开关任意交互规则、调整 priority、切换动态有效属性 / 原始卡面。变更在本地沙盒引擎的下一帧结算时立即生效。
                    </p>
                    <InteractionMatrixView
                      rules={rules}
                      editable
                      onToggleRule={handleToggleRule}
                      onChangePriority={handleChangePriority}
                      onChangeMatchMode={handleChangeMatchMode}
                    />
                  </div>
                )}

                {tab === 'policy' && (
                  <div className="space-y-2">
                    <PolicyConfigPanel
                      policy={policy}
                      onChange={handlePolicyChange}
                      onApplyPreset={handleApplyPolicyPreset}
                    />
                    <button
                      type="button"
                      onClick={handleResetPolicy}
                      className="w-full rounded-lg border border-slate-700 px-3 py-1.5 text-[11px] text-slate-300 hover:border-amber-400/60 hover:text-amber-200"
                    >
                      恢复默认边界策略
                    </button>
                  </div>
                )}

                {tab === 'debug' && (
                  <div className="space-y-4">
                    <section>
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-amber-100">
                        <Braces className="h-3.5 w-3.5" aria-hidden="true" />
                        结算栈 EngineState.stack（{stackFrames.length}）
                      </h3>
                      {stackFrames.length === 0 ? (
                        <p className="mt-1 text-[11px] text-slate-500">栈为空 — 当前没有挂起的结算帧。</p>
                      ) : (
                        <ol className="mt-1 space-y-1">
                          {stackFrames.map((frame) => (
                            <li
                              key={frame.frameId}
                              className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2 py-1 text-[10px]"
                            >
                              <span className="font-mono text-slate-600">{frame.frameId}</span>
                              <span
                                className={`font-semibold ${PHASE_TEXT_CLASS[frame.phase] ?? 'text-slate-300'}`}
                              >
                                {frame.phase}
                              </span>
                              <span className="font-mono text-sky-300">{frame.event.type}</span>
                              {frame.canceled && (
                                <span className="rounded bg-rose-500/20 px-1 text-rose-300">canceled</span>
                              )}
                              <span className="ml-auto text-slate-600">cursor {frame.cursor}</span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </section>

                    <section>
                      <h3 className="text-xs font-semibold text-amber-100">pendingPrompt JSON</h3>
                      <pre className="mt-1 max-h-56 overflow-auto rounded-lg border border-slate-800 bg-slate-950/90 p-2 font-mono text-[10px] leading-relaxed text-slate-300">
                        {promptJson}
                      </pre>
                    </section>

                    <section>
                      <h3 className="text-xs font-semibold text-amber-100">Overlay JSON（导出 / 粘贴导入）</h3>
                      <p className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
                        导出后发给联机房主即可在正式对局中加载同一套规则覆盖层。
                      </p>
                      <textarea
                        value={overlayText}
                        onChange={(event) => setOverlayText(event.target.value)}
                        rows={12}
                        spellCheck={false}
                        aria-label="Overlay JSON"
                        className="mt-1 w-full resize-y rounded-lg border border-slate-700 bg-slate-950/90 p-2 font-mono text-[10px] leading-relaxed text-emerald-100 outline-none focus:border-amber-400/60"
                      />
                      <div className="mt-1 flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={handleExportOverlay}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[10px] text-slate-200 hover:border-amber-400/60 hover:text-amber-200"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          导出当前 Overlay
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyOverlay()}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[10px] text-slate-200 hover:border-amber-400/60 hover:text-amber-200"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          一键复制
                        </button>
                        <button
                          type="button"
                          onClick={handleImportOverlay}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-200 hover:bg-emerald-500/20"
                        >
                          <Upload className="h-3 w-3" aria-hidden="true" />
                          导入并生效
                        </button>
                      </div>
                    </section>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-row items-center gap-1 rounded-2xl border border-slate-700/70 bg-slate-950/80 p-1.5 lg:flex-col">
              <button
                type="button"
                onClick={() => setPanelOpen(true)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800/70 hover:text-amber-200"
                title="展开控制面板"
                aria-label="展开控制面板"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              {TABS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTab(item.id);
                      setPanelOpen(true);
                    }}
                    className={[
                      'rounded-lg p-1.5 transition',
                      tab === item.id
                        ? 'bg-amber-400/15 text-amber-200'
                        : 'text-slate-500 hover:bg-slate-800/70 hover:text-slate-200',
                    ].join(' ')}
                    title={item.label}
                    aria-label={item.label}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* ------------------------------------------------------------ table */}
        <section className="min-w-0 flex-1 space-y-3">
          {alert && (
            <div
              className={[
                'flex items-start gap-2 rounded-xl border px-3 py-2 text-xs',
                alert.tone === 'err'
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
              ].join(' ')}
            >
              {alert.tone === 'err' ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1 break-words">{alert.text}</span>
              {notice && (
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="rounded p-0.5 text-current/70 hover:text-current"
                  aria-label="关闭提示"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          <div className="rounded-2xl border border-slate-700/70 bg-slate-950/60 p-3 shadow-lg">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
              <span>牌桌座位（主视角在下方操作区）</span>
              <span>
                当前行动：
                <span className="text-amber-200">{currentPlayer?.name ?? '—'}</span>
              </span>
            </div>
            {view ? (
              <SeatRing
                players={players}
                currentPlayerId={view.currentPlayerId}
                waitingForPlayerId={view.waitingForPlayerId}
                viewerId={viewer}
                assetBaseUrl={assetBaseUrl}
                onCatchWushuang={handleCatchWushuang}
                onInspectGeneral={setInspectGeneral}
              />
            ) : (
              <p className="rounded-xl border border-dashed border-slate-700 px-4 py-6 text-center text-xs text-slate-500">
                沙盒尚未初始化…
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-slate-700/70 bg-slate-950/50 px-3 py-4 shadow-lg">
            {view ? (
              <BaseCardArea
                baseCard={view.baseCard}
                challenge={view.challenge}
                direction={view.direction}
                deckCount={view.deckCount}
                discardCount={view.discardCount}
                cardBackPath={CARD_BACK_ASSET.webp1x}
                assetBaseUrl={assetBaseUrl}
                canDraw={canDraw}
                canDeclareWushuang={canDeclareWushuang}
                onDraw={handleDraw}
                onDeclareWushuang={handleDeclareWushuang}
              />
            ) : (
              <p className="py-8 text-center text-xs text-slate-500">等待沙盒状态…</p>
            )}
          </div>

          <div className="rounded-2xl border border-slate-700/70 bg-slate-950/60 p-3 shadow-lg">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">
                {viewer ? `视角：${viewerPlayer?.name ?? viewer}` : '上帝视角'}
              </span>
              {viewerPlayer?.general && (
                <span className="rounded bg-amber-400/10 px-1.5 py-0.5 text-amber-200">
                  {viewerPlayer.general.nameCn} · {viewerPlayer.general.factionCn}
                </span>
              )}
              {viewerPlayer?.isChained && (
                <span className="rounded bg-zinc-600/70 px-1.5 py-0.5 text-zinc-100">横置</span>
              )}
              {viewerPlayer?.hasLightning && (
                <span className="rounded bg-violet-600/80 px-1.5 py-0.5 text-violet-50">闪电</span>
              )}
              {viewerPlayer?.isFlipped && (
                <span className="rounded bg-slate-700 px-1.5 py-0.5 text-slate-200">翻面</span>
              )}
              {viewerPlayer && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-amber-200">
                  手牌 {viewerPlayer.handCount}
                </span>
              )}
              {viewerPlayer?.wushuangDeclared && (
                <span className="rounded bg-fuchsia-700/80 px-1.5 py-0.5 text-fuchsia-50">
                  无双已宣告
                </span>
              )}
            </div>

            {view?.waitingForPlayerId && view.waitingForPlayerId !== viewer && (
              <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
                等待 <span className="font-semibold">{waitingPlayer?.name ?? view.waitingForPlayerId}</span>
                {pendingPrompt && ` 执行「${PROMPT_LABELS[pendingPrompt.kind]}」`}
                {viewer === null && ' — 切换到该玩家视角即可亲自操作'}
              </div>
            )}

            {turnPrompt && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2">
                <span className="text-xs font-semibold text-amber-200">回合行动</span>
                <span className="text-[11px] text-amber-100/70">{turnPrompt.description}</span>
                <div className="ml-auto flex flex-wrap gap-1">
                  {turnPrompt.activatableSkills.map((skill) => (
                    <button
                      key={skill.skillId}
                      type="button"
                      onClick={() => handleActivateSkill(skill.skillId)}
                      title={skill.desc}
                      className="rounded-lg border border-violet-400/50 bg-violet-500/15 px-2 py-1 text-[10px] font-semibold text-violet-100 hover:bg-violet-500/25"
                    >
                      {skill.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={handleEndTurn}
                    disabled={!turnPrompt.canPass}
                    className="rounded-lg border border-slate-600 bg-slate-800/80 px-2 py-1 text-[10px] text-slate-200 hover:border-amber-400/60 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    结束回合
                  </button>
                </div>
              </div>
            )}

            {viewerPlayer ? (
              <div className="mt-2">
                <CardHand
                  cards={selfHand}
                  playableUids={playableUids}
                  playableCombos={playableCombos}
                  assetBaseUrl={assetBaseUrl}
                  disabled={!handEnabled}
                  onPlayCard={handlePlayCard}
                  onPlayCombo={handlePlayCombo}
                />
              </div>
            ) : (
              <p className="mt-3 rounded-lg border border-dashed border-slate-700 px-3 py-6 text-center text-[11px] leading-relaxed text-slate-500">
                当前为上帝视角，可观察全部手牌与提示。
                <br />
                在顶部「视角」下拉中选择一名玩家，即可亲自出牌 / 响应。
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-slate-700/70 bg-slate-950/60 p-3 shadow-lg">
            <ActionLog logs={view?.recentLogs ?? []} maxHeightClass="max-h-64" />
          </div>
        </section>
      </main>

      <ResponseModal
        prompt={responsePrompt}
        selfHand={selfHand}
        players={players}
        assetBaseUrl={assetBaseUrl}
        onDispatch={dispatchAction}
      />

      {inspectGeneral && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`武将详情：${inspectGeneral.nameCn}`}
          onClick={() => setInspectGeneral(null)}
        >
          <div
            className="max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-amber-400/30 bg-slate-900 p-4 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <img
                src={getGeneralPortraitUrl(inspectGeneral.slug)}
                alt={inspectGeneral.nameCn}
                className="h-40 w-32 shrink-0 rounded-lg border border-slate-700 object-cover"
                draggable={false}
              />
              <div className="min-w-0">
                <h3 className="text-lg font-bold text-amber-100">{inspectGeneral.nameCn}</h3>
                <p className="text-[11px] text-slate-400">{inspectGeneral.titleCn}</p>
                <p className="mt-1 text-[11px] text-slate-300">
                  {inspectGeneral.factionCn} · {inspectGeneral.gender === 'F' ? '女' : '男'}
                </p>
                {inspectGeneral.isLord && (
                  <span className="mt-1 inline-block rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
                    主公
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setInspectGeneral(null)}
                className="ml-auto rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                aria-label="关闭武将详情"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-3 space-y-2">
              {inspectGeneral.skills.map((skill) => (
                <div
                  key={skill.id}
                  className="rounded-lg border border-slate-700 bg-slate-950/60 p-2"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-amber-200">{skill.name}</span>
                    <span className="rounded border border-slate-700 px-1 py-px text-[9px] text-slate-400">
                      {SKILL_TYPE_LABELS[skill.type] ?? skill.type}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-300">{skill.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default SandboxPage;
