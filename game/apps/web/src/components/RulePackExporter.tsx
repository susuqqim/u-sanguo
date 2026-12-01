import { useEffect, useMemo, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileJson,
  Flame,
  Shield,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { RulePolicy } from '@u3k/protocol';
import type { RulePackOverlay } from '@u3k/engine';
import { DEFAULT_RULE_POLICY } from '@u3k/rules-pack';
import { useGameStore } from '../stores/gameStore';

export interface RulePackExporterProps {
  /** Explicit overlay source (e.g. a lobby draft). When omitted, the sandbox store is used. */
  overlay?: RulePackOverlay;
  /**
   * Called with the applied overlay (LobbyPage online room setup). When omitted,
   * the overlay is hot-applied to the local sandbox engine via the store.
   */
  onApplyOverlay?: (overlay: RulePackOverlay) => void;
}

// ---------------------------------------------------------------------------
// Example policies (mirror the sandbox preset families)
// ---------------------------------------------------------------------------

const FAST_FUN_POLICY: RulePolicy = {
  ...DEFAULT_RULE_POLICY,
  presetName: 'party_chaos',
  initialBaseCardPolicy: 'allow_any_start_player_picks_color',
  nonColorWildBasePolicy: 'wild_clears_content_keeps_color',
  wuxieCanCounterWuxie: true,
  wuxieScope: 'any_trick_cast',
  duelAllowedResponses: 'jiusha_or_jiu_plus_sha_or_shan',
  xueyiOverflowPolicy: 'discard_to_cap_immediately',
  jijiuTiming: 'any_response_window',
  yijiOddSplitPolicy: 'balanced_diff_at_most_1',
  jinjiuAppliesInDuel: false,
  unoPreventWinWindow: 'allow_active_interrupt_skills',
  wuxieBouncesLastTrick: true,
  weimuMatchMode: 'effective',
};

const COMPETITIVE_POLICY: RulePolicy = {
  ...DEFAULT_RULE_POLICY,
  presetName: 'strict_raw',
  initialBaseCardPolicy: 'redraw_until_normal_mono',
  nonColorWildBasePolicy: 'keep_previous_base',
  wuxieCanCounterWuxie: false,
  wuxieScope: 'trick_affecting_self',
  duelAllowedResponses: 'jiusha_only',
  xueyiOverflowPolicy: 'block_extra_draw',
  jijiuTiming: 'own_turn_action',
  yijiOddSplitPolicy: 'floor_remainder_kept',
  jinjiuAppliesInDuel: true,
  unoPreventWinWindow: 'reactive_chain_only',
  wuxieBouncesLastTrick: true,
  weimuMatchMode: 'base',
};

interface OverlayTemplate {
  id: string;
  name: string;
  description: string;
  icon: LucideIcon;
  overlay: RulePackOverlay;
}

const TEMPLATES: OverlayTemplate[] = [
  {
    id: 'official',
    name: '官方标准',
    description: 'DEFAULT_RULE_POLICY · 无额外覆盖',
    icon: Sparkles,
    overlay: {
      overlayId: 'official-standard',
      nameCn: '官方标准',
      policyOverrides: {},
    },
  },
  {
    id: 'fast-fun',
    name: '快节奏爽局',
    description: 'FAST_FUN_POLICY · 高联动，额外摸牌与无懈互反',
    icon: Flame,
    overlay: {
      overlayId: 'fast-fun',
      nameCn: '快节奏爽局',
      policyOverrides: { ...FAST_FUN_POLICY },
    },
  },
  {
    id: 'competitive',
    name: '硬核竞技',
    description: 'COMPETITIVE_POLICY · 严格原版，仅酒杀响应',
    icon: Shield,
    overlay: {
      overlayId: 'competitive',
      nameCn: '硬核竞技',
      policyOverrides: { ...COMPETITIVE_POLICY },
    },
  },
  {
    id: 'daqiao-weimu',
    name: '大乔国色不可破帷幕',
    description: '将贾诩【帷幕】规则改为原始卡面匹配，显式效果关联热改',
    icon: Wand2,
    overlay: {
      overlayId: 'daqiao-weimu',
      nameCn: '大乔国色不可破帷幕',
      policyOverrides: {},
      interactionOverrides: [
        { id: 'interact:jiaxu.weimu:immune_mono_trick', matchMode: 'base' },
      ],
    },
  },
];

// ---------------------------------------------------------------------------
// Parsing / validation
// ---------------------------------------------------------------------------

type InteractionOverride = NonNullable<RulePackOverlay['interactionOverrides']>[number];

interface ParsedOverlay {
  overlay: RulePackOverlay | null;
  error: string | null;
  policyCount: number;
  interactionCount: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function parseInteractionOverrides(value: unknown): InteractionOverride[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const parsed: InteractionOverride[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string') return null;
    parsed.push(entry as unknown as InteractionOverride);
  }
  return parsed;
}

function parseOverlayText(text: string): ParsedOverlay {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      overlay: null,
      error: `JSON 语法错误：${error instanceof Error ? error.message : String(error)}`,
      policyCount: 0,
      interactionCount: 0,
    };
  }

  if (!isRecord(raw)) {
    return { overlay: null, error: '根节点必须是 JSON 对象', policyCount: 0, interactionCount: 0 };
  }

  const policyRaw = raw.policyOverrides === undefined ? {} : raw.policyOverrides;
  if (!isRecord(policyRaw)) {
    return {
      overlay: null,
      error: 'policyOverrides 必须是 JSON 对象',
      policyCount: 0,
      interactionCount: 0,
    };
  }
  const policyOverrides = policyRaw as unknown as Partial<RulePolicy>;

  const interactionOverrides = parseInteractionOverrides(raw.interactionOverrides);
  if (interactionOverrides === null) {
    return {
      overlay: null,
      error: 'interactionOverrides 必须是数组，且每项都包含字符串 id',
      policyCount: Object.keys(policyOverrides).length,
      interactionCount: 0,
    };
  }

  const extraInteractions = Array.isArray(raw.extraInteractions)
    ? (raw.extraInteractions as unknown as NonNullable<RulePackOverlay['extraInteractions']>)
    : undefined;
  const disabledSkillIds = parseStringArray(raw.disabledSkillIds);
  const disabledCardSlugs = parseStringArray(raw.disabledCardSlugs);

  const overlay: RulePackOverlay = {
    overlayId:
      typeof raw.overlayId === 'string' && raw.overlayId.trim() !== ''
        ? raw.overlayId
        : 'custom-overlay',
    nameCn:
      typeof raw.nameCn === 'string' && raw.nameCn.trim() !== '' ? raw.nameCn : '自定义规则包',
    policyOverrides,
    ...(interactionOverrides.length > 0 ? { interactionOverrides } : {}),
    ...(extraInteractions !== undefined ? { extraInteractions } : {}),
    ...(disabledSkillIds !== undefined ? { disabledSkillIds } : {}),
    ...(disabledCardSlugs !== undefined ? { disabledCardSlugs } : {}),
  };

  return {
    overlay,
    error: null,
    policyCount: Object.keys(policyOverrides).length,
    interactionCount: interactionOverrides.length,
  };
}

function cloneOverlay(overlay: RulePackOverlay): RulePackOverlay {
  return JSON.parse(JSON.stringify(overlay)) as RulePackOverlay;
}

/** Merge the store's policy overrides into the overlay for a faithful preview. */
function readStoreOverlay(
  storeOverlay: RulePackOverlay,
  policyOverrides: Partial<RulePolicy>,
): RulePackOverlay {
  const mergedPolicy: Partial<RulePolicy> = {
    ...(storeOverlay.policyOverrides ?? {}),
    ...policyOverrides,
  };
  const mergedFlags = {
    ...(storeOverlay.policyOverrides?.customFlags ?? {}),
    ...(policyOverrides.customFlags ?? {}),
  };
  if (Object.keys(mergedFlags).length > 0) mergedPolicy.customFlags = mergedFlags;

  return {
    overlayId: storeOverlay.overlayId,
    nameCn: storeOverlay.nameCn,
    policyOverrides: mergedPolicy,
    ...(storeOverlay.interactionOverrides
      ? { interactionOverrides: storeOverlay.interactionOverrides }
      : {}),
    ...(storeOverlay.extraInteractions ? { extraInteractions: storeOverlay.extraInteractions } : {}),
    ...(storeOverlay.disabledSkillIds ? { disabledSkillIds: storeOverlay.disabledSkillIds } : {}),
    ...(storeOverlay.disabledCardSlugs ? { disabledCardSlugs: storeOverlay.disabledCardSlugs } : {}),
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function RulePackExporter({ overlay, onApplyOverlay }: RulePackExporterProps) {
  const storeOverlay = useGameStore((state) => state.overlay);
  const storePolicyOverrides = useGameStore((state) => state.policyOverrides);

  const sourceOverlay = useMemo<RulePackOverlay>(() => {
    if (overlay) return overlay;
    return readStoreOverlay(storeOverlay, storePolicyOverrides);
  }, [overlay, storeOverlay, storePolicyOverrides]);

  const sourceJson = useMemo(() => JSON.stringify(sourceOverlay, null, 2), [sourceOverlay]);

  const [jsonText, setJsonText] = useState(sourceJson);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setJsonText(sourceJson);
  }, [sourceJson]);

  const parsed = useMemo(() => parseOverlayText(jsonText), [jsonText]);
  const isLobbyMode = typeof onApplyOverlay === 'function';

  function applyOverlayPayload(nextOverlay: RulePackOverlay) {
    const payload = cloneOverlay(nextOverlay);
    const pretty = JSON.stringify(payload, null, 2);
    setJsonText(pretty);

    if (onApplyOverlay) {
      onApplyOverlay(payload);
      setNotice({ tone: 'ok', text: `已应用「${payload.nameCn}」规则包` });
      return;
    }

    const applied = useGameStore.getState().importOverlayJson(pretty);
    if (!applied) {
      setNotice({
        tone: 'err',
        text: useGameStore.getState().sandboxError ?? '规则包应用失败',
      });
      return;
    }
    setNotice({ tone: 'ok', text: `「${payload.nameCn}」已热更至本地沙盒引擎` });
  }

  const handleApply = () => {
    if (!parsed.overlay) {
      setNotice({ tone: 'err', text: parsed.error ?? '当前 JSON 无法应用' });
      return;
    }
    applyOverlayPayload(parsed.overlay);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      setNotice({ tone: 'ok', text: '规则包 JSON 已复制到剪贴板' });
    } catch {
      setNotice({ tone: 'err', text: '复制失败，请手动选择文本内容' });
    }
  };

  const handleDownload = () => {
    if (!parsed.overlay) {
      setNotice({ tone: 'err', text: '请先修正 JSON 语法后再导出' });
      return;
    }
    const fileName = `${parsed.overlay.overlayId.replace(/[^\w.-]+/g, '-') || 'rule-pack-overlay'}.json`;
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice({ tone: 'ok', text: `已导出 ${fileName}` });
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setJsonText(text);
      const check = parseOverlayText(text);
      setNotice(
        check.overlay
          ? { tone: 'ok', text: `已载入 ${file.name}，确认后点击「应用规则包」` }
          : { tone: 'err', text: check.error ?? '文件内容不是合法的规则包 JSON' },
      );
    } catch (error) {
      setNotice({
        tone: 'err',
        text: `读取文件失败：${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  return (
    <section className="rounded-2xl border border-amber-500/25 bg-gradient-to-b from-stone-950 via-slate-950 to-stone-950 p-4 text-amber-50 shadow-xl">
      <div className="flex flex-wrap items-start gap-2">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-400/10 text-amber-300">
          <FileJson className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-bold tracking-wide text-amber-100">规则包 Overlay 导出 / 导入</h2>
          <p className="text-[11px] text-slate-400">
            编辑策略覆盖与显式效果关联，一键导出 JSON 交给联机房主加载。
          </p>
        </div>
        <span className="ml-auto rounded-full border border-slate-700 bg-slate-900/80 px-2 py-0.5 text-[10px] text-slate-300">
          {isLobbyMode ? '联机建房模式' : '沙盒热重载模式'}
        </span>
      </div>

      {/* --------------------------------------------------------- templates */}
      <div className="mt-3">
        <div className="mb-1.5 text-[10px] uppercase tracking-widest text-slate-500">
          一键示例模板
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {TEMPLATES.map((template) => {
            const Icon = template.icon;
            return (
              <button
                key={template.id}
                type="button"
                onClick={() => applyOverlayPayload(template.overlay)}
                className="group flex items-start gap-2 rounded-xl border border-slate-700/80 bg-slate-900/60 p-2.5 text-left transition hover:border-amber-400/50 hover:bg-amber-400/5"
              >
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-400/30 bg-amber-400/10 text-amber-300">
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-amber-100 group-hover:text-amber-50">
                    {template.name}
                  </span>
                  <span className="mt-0.5 block text-[10px] leading-relaxed text-slate-400">
                    {template.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ------------------------------------------------------------ editor */}
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] uppercase tracking-widest text-slate-500">Overlay JSON</span>
          <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-200">
            policyOverrides {parsed.policyCount} 项
          </span>
          <span className="rounded border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[10px] text-violet-200">
            interactionOverrides {parsed.interactionCount} 条
          </span>
          {parsed.error ? (
            <span className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-200">
              <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
              JSON 无效
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-200">
              <Check className="h-2.5 w-2.5" aria-hidden="true" />
              语法校验通过
            </span>
          )}
        </div>

        <textarea
          value={jsonText}
          onChange={(event) => setJsonText(event.target.value)}
          rows={14}
          spellCheck={false}
          aria-label="规则包 Overlay JSON"
          className={[
            'mt-1.5 w-full resize-y rounded-xl border bg-slate-950/90 p-3 font-mono text-[11px] leading-relaxed text-emerald-100 outline-none transition',
            parsed.error
              ? 'border-rose-500/50 focus:border-rose-400'
              : 'border-slate-700 focus:border-amber-400/60',
          ].join(' ')}
        />

        {parsed.error && (
          <p className="mt-1 flex items-start gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] leading-relaxed text-rose-200">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="break-words">{parsed.error}</span>
          </p>
        )}
      </div>

      {/* ----------------------------------------------------------- actions */}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handleApply}
          disabled={!parsed.overlay}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg shadow-amber-900/30 transition hover:from-amber-400 hover:to-orange-400 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
          应用规则包
        </button>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/70 px-3 py-2 text-xs text-slate-200 transition hover:border-amber-400/60 hover:text-amber-200"
        >
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          复制 JSON
        </button>
        <button
          type="button"
          onClick={handleDownload}
          disabled={!parsed.overlay}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/70 px-3 py-2 text-xs text-slate-200 transition hover:border-amber-400/60 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          导出 .json
        </button>
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/70 px-3 py-2 text-xs text-slate-200 transition hover:border-amber-400/60 hover:text-amber-200">
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          导入 .json
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => void handleFileChange(event)}
            className="sr-only"
          />
        </label>
      </div>

      {notice && (
        <div
          className={[
            'mt-2 flex items-start gap-1.5 rounded-lg border px-2 py-1.5 text-[11px]',
            notice.tone === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200',
          ].join(' ')}
        >
          {notice.tone === 'ok' ? (
            <Check className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span className="break-words">{notice.text}</span>
        </div>
      )}
    </section>
  );
}

export default RulePackExporter;
