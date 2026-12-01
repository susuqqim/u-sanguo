import { useMemo } from 'react';
import { ChevronDown, Lock, ScrollText } from 'lucide-react';
import type { RulePolicy } from '@u3k/protocol';

export type PolicyPresetId = 'official_balanced' | 'strict_raw' | 'party_chaos';

export interface PolicyConfigPanelProps {
  policy: RulePolicy;
  readOnly?: boolean;
  onChange: (patch: Partial<RulePolicy>) => void;
  onApplyPreset?: (preset: PolicyPresetId) => void;
}

interface PresetMeta {
  id: PolicyPresetId;
  label: string;
  subtitle: string;
}

const PRESETS: PresetMeta[] = [
  { id: 'official_balanced', label: '官方均衡', subtitle: '推荐 · 原版数值平衡' },
  { id: 'strict_raw', label: '严格原版', subtitle: '零扩展 · 纯卡面判定' },
  { id: 'party_chaos', label: '欢乐乱斗', subtitle: '高联动 · 娱乐向' },
];

const PRESET_NAMES: Record<RulePolicy['presetName'], string> = {
  official_balanced: '官方均衡',
  strict_raw: '严格原版',
  party_chaos: '欢乐乱斗',
  custom: '自定义',
};

interface SelectOption {
  value: string;
  label: string;
}

type FieldControl =
  | {
      kind: 'select';
      value: string;
      options: SelectOption[];
      disabled: boolean;
      onSelect: (next: string) => void;
    }
  | {
      kind: 'toggle';
      value: boolean;
      disabled: boolean;
      onToggle: (next: boolean) => void;
    };

interface PolicyField {
  key: string;
  index: number;
  label: string;
  hint: string;
  control: FieldControl;
}

interface PolicyGroup {
  id: string;
  title: string;
  caption: string;
  fields: PolicyField[];
}

function ToggleSwitch(props: {
  checked: boolean;
  disabled: boolean;
  label: string;
  onToggle: (next: boolean) => void;
}) {
  const { checked, disabled, label, onToggle } = props;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onToggle(!checked)}
      className={[
        'relative h-6 w-11 shrink-0 rounded-full border transition-colors duration-200',
        checked ? 'border-amber-300/60 bg-amber-500/80' : 'border-stone-700 bg-stone-800',
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer hover:border-amber-500/70',
      ].join(' ')}
    >
      <span
        className={[
          'absolute top-0.5 h-5 w-5 rounded-full shadow transition-transform duration-200',
          checked ? 'left-0.5 translate-x-5 bg-stone-950' : 'left-0.5 translate-x-0 bg-stone-500',
        ].join(' ')}
      />
    </button>
  );
}

/**
 * 规则策略配置面板：以中式宪章卡片呈现全部 12 项 RulePolicy。
 */
export default function PolicyConfigPanel(props: PolicyConfigPanelProps) {
  const { policy, readOnly = false, onChange, onApplyPreset } = props;

  const groups = useMemo<PolicyGroup[]>(() => {
    const locked = readOnly;

    const initialBaseCardPolicy: PolicyField = {
      key: 'initialBaseCardPolicy',
      index: 1,
      label: '开局首牌判定',
      hint: '发牌后翻开的基础牌若不是普通单色牌时，如何处理开局。',
      control: {
        kind: 'select',
        value: policy.initialBaseCardPolicy,
        disabled: locked,
        options: [
          { value: 'redraw_until_normal_mono', label: '重抽至普通单色' },
          { value: 'allow_any_start_player_picks_color', label: '任意牌开局 · 首动指定颜色' },
        ],
        onSelect: (next) =>
          onChange({ initialBaseCardPolicy: next as RulePolicy['initialBaseCardPolicy'] }),
      },
    };

    const nonColorWildBasePolicy: PolicyField = {
      key: 'nonColorWildBasePolicy',
      index: 2,
      label: '无色万能牌基础牌',
      hint: '无内容的多色万能牌成为基础牌时，如何处理其牌面与颜色。',
      control: {
        kind: 'select',
        value: policy.nonColorWildBasePolicy,
        disabled: locked,
        options: [
          { value: 'keep_previous_base', label: '保留上一张基础牌' },
          { value: 'wild_clears_content_keeps_color', label: '清空牌面 · 保留颜色' },
          { value: 'overwrite_base', label: '直接覆盖为基础牌' },
        ],
        onSelect: (next) =>
          onChange({ nonColorWildBasePolicy: next as RulePolicy['nonColorWildBasePolicy'] }),
      },
    };

    const wuxieCanCounterWuxie: PolicyField = {
      key: 'wuxieCanCounterWuxie',
      index: 3,
      label: '无懈反制无懈',
      hint: '允许其他角色使用【无懈可击】抵消已生效的【无懈可击】。',
      control: {
        kind: 'toggle',
        value: policy.wuxieCanCounterWuxie,
        disabled: locked,
        onToggle: (next) => onChange({ wuxieCanCounterWuxie: next }),
      },
    };

    const wuxieScope: PolicyField = {
      key: 'wuxieScope',
      index: 4,
      label: '无懈可击作用范围',
      hint: '限定【无懈可击】的合法使用时机：仅自保，还是可干预任意锦囊。',
      control: {
        kind: 'select',
        value: policy.wuxieScope,
        disabled: locked,
        options: [
          { value: 'trick_affecting_self', label: '仅影响自身的锦囊' },
          { value: 'any_trick_cast', label: '任意锦囊使用' },
        ],
        onSelect: (next) => onChange({ wuxieScope: next as RulePolicy['wuxieScope'] }),
      },
    };

    const wuxieBouncesLastTrick: PolicyField = {
      key: 'wuxieBouncesLastTrick',
      index: 5,
      label: '无懈回弹最后锦囊',
      hint: '无懈链结算后，最后一张被无懈的锦囊是否回弹至使用者的处理区。',
      control: {
        kind: 'toggle',
        value: policy.wuxieBouncesLastTrick,
        disabled: locked,
        onToggle: (next) => onChange({ wuxieBouncesLastTrick: next }),
      },
    };

    const duelAllowedResponses: PolicyField = {
      key: 'duelAllowedResponses',
      index: 6,
      label: '决斗合法响应',
      hint: '【决斗】中每轮可提交的响应牌组合，决定决斗的节奏与强度。',
      control: {
        kind: 'select',
        value: policy.duelAllowedResponses,
        disabled: locked,
        options: [
          { value: 'jiusha_or_jiu_plus_sha_or_shan', label: '酒杀 / 酒+杀 / 闪 均可' },
          { value: 'jiusha_only', label: '仅【酒杀】' },
        ],
        onSelect: (next) =>
          onChange({ duelAllowedResponses: next as RulePolicy['duelAllowedResponses'] }),
      },
    };

    const xueyiOverflowPolicy: PolicyField = {
      key: 'xueyiOverflowPolicy',
      index: 7,
      label: '血裔溢出处理',
      hint: '手牌上限溢出时的结算方式：立即弃牌，还是限制额外摸牌。',
      control: {
        kind: 'select',
        value: policy.xueyiOverflowPolicy,
        disabled: locked,
        options: [
          { value: 'discard_to_cap_immediately', label: '立即弃至上限' },
          { value: 'block_extra_draw', label: '阻止额外摸牌' },
        ],
        onSelect: (next) =>
          onChange({ xueyiOverflowPolicy: next as RulePolicy['xueyiOverflowPolicy'] }),
      },
    };

    const jijiuTiming: PolicyField = {
      key: 'jijiuTiming',
      index: 8,
      label: '急救发动时机',
      hint: '【急救】将红色牌当【桃】使用的时机窗口。',
      control: {
        kind: 'select',
        value: policy.jijiuTiming,
        disabled: locked,
        options: [
          { value: 'own_turn_action', label: '仅自己回合出牌阶段' },
          { value: 'any_response_window', label: '任意响应窗口' },
        ],
        onSelect: (next) => onChange({ jijiuTiming: next as RulePolicy['jijiuTiming'] }),
      },
    };

    const yijiOddSplitPolicy: PolicyField = {
      key: 'yijiOddSplitPolicy',
      index: 9,
      label: '遗计奇数分配',
      hint: '【遗计】分配余牌为奇数时的取整规则。',
      control: {
        kind: 'select',
        value: policy.yijiOddSplitPolicy,
        disabled: locked,
        options: [
          { value: 'balanced_diff_at_most_1', label: '两侧差不超过 1' },
          { value: 'floor_remainder_kept', label: '余数原位保留' },
        ],
        onSelect: (next) =>
          onChange({ yijiOddSplitPolicy: next as RulePolicy['yijiOddSplitPolicy'] }),
      },
    };

    const jinjiuAppliesInDuel: PolicyField = {
      key: 'jinjiuAppliesInDuel',
      index: 10,
      label: '禁酒在决斗中生效',
      hint: '【禁酒】将【酒】视为普通【杀】的转化，是否同样作用于决斗流程。',
      control: {
        kind: 'toggle',
        value: policy.jinjiuAppliesInDuel,
        disabled: locked,
        onToggle: (next) => onChange({ jinjiuAppliesInDuel: next }),
      },
    };

    const weimuMatchMode: PolicyField = {
      key: 'weimuMatchMode',
      index: 11,
      label: '帷幕匹配模式',
      hint: '免疫判定依据动态有效属性（可被转化影响），还是原始卡面标签。',
      control: {
        kind: 'select',
        value: policy.weimuMatchMode,
        disabled: locked,
        options: [
          { value: 'effective', label: '动态有效属性' },
          { value: 'base', label: '原始卡面' },
        ],
        onSelect: (next) => onChange({ weimuMatchMode: next as RulePolicy['weimuMatchMode'] }),
      },
    };

    const unoPreventWinWindow: PolicyField = {
      key: 'unoPreventWinWindow',
      index: 12,
      label: 'UNO 阻止胜利窗口',
      hint: '出完手牌即将宣告胜利时，可被打断的时间窗口。',
      control: {
        kind: 'select',
        value: policy.unoPreventWinWindow,
        disabled: locked,
        options: [
          { value: 'reactive_chain_only', label: '仅反应链' },
          { value: 'allow_active_interrupt_skills', label: '允许主动打断技能' },
        ],
        onSelect: (next) =>
          onChange({ unoPreventWinWindow: next as RulePolicy['unoPreventWinWindow'] }),
      },
    };

    return [
      {
        id: 'setup',
        title: '开局与基础牌',
        caption: '发牌、首牌判定与基础牌继承',
        fields: [initialBaseCardPolicy, nonColorWildBasePolicy],
      },
      {
        id: 'tricks',
        title: '锦囊与响应',
        caption: '无懈链、决斗窗口与响应合法性',
        fields: [wuxieCanCounterWuxie, wuxieScope, wuxieBouncesLastTrick, duelAllowedResponses],
      },
      {
        id: 'skills',
        title: '技能结算',
        caption: '血裔、急救、遗计、禁酒与帷幕',
        fields: [
          xueyiOverflowPolicy,
          jijiuTiming,
          yijiOddSplitPolicy,
          jinjiuAppliesInDuel,
          weimuMatchMode,
        ],
      },
      {
        id: 'mode',
        title: '模式与胜负',
        caption: 'UNO 模式胜利宣告窗口',
        fields: [unoPreventWinWindow],
      },
    ];
  }, [policy, readOnly, onChange]);

  const currentPreset = PRESET_NAMES[policy.presetName];

  return (
    <section className="rounded-2xl border border-amber-900/40 bg-gradient-to-b from-[#1a150e] via-[#131009] to-[#0c0a07] p-5 shadow-[0_24px_70px_-40px_rgba(217,162,58,0.55)] ring-1 ring-inset ring-amber-500/5">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-amber-900/30 pb-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-10 w-10 items-center justify-center rounded-lg border border-amber-700/50 bg-amber-500/10 text-amber-300">
            <ScrollText className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-lg font-semibold tracking-wide text-amber-100">天命宪章 · 规则策略</h2>
            <p className="mt-1 text-xs text-stone-400">
              共 <span className="font-mono text-amber-300/90">12</span> 项策略 · 当前预设：
              <span className="ml-1 rounded border border-amber-700/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-200">
                {currentPreset}
              </span>
            </p>
          </div>
        </div>
        {readOnly && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-700 bg-stone-900/80 px-3 py-1 text-[11px] text-stone-400">
            <Lock className="h-3 w-3" /> 只读模式
          </span>
        )}
      </header>

      <div className="mt-4">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-medium uppercase tracking-[0.2em] text-amber-600/80">策略预设</h3>
          <span className="text-[11px] text-stone-500">一键套用，可继续微调</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {PRESETS.map((preset) => {
            const active = policy.presetName === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={readOnly || !onApplyPreset}
                onClick={() => onApplyPreset?.(preset.id)}
                className={[
                  'rounded-xl border px-3 py-2.5 text-left transition-all duration-200',
                  active
                    ? 'border-amber-400/70 bg-amber-500/15 text-amber-100 shadow-[0_0_24px_-8px_rgba(245,190,80,0.7)]'
                    : 'border-stone-700/70 bg-stone-900/50 text-stone-300 hover:border-amber-700/60 hover:text-amber-100',
                  readOnly || !onApplyPreset ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
                ].join(' ')}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold tracking-wide">{preset.label}</span>
                  {active && <span className="h-1.5 w-1.5 rounded-full bg-amber-300 shadow-[0_0_8px_2px_rgba(252,211,77,0.6)]" />}
                </div>
                <p className="mt-0.5 text-[11px] opacity-70">{preset.subtitle}</p>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-6 space-y-6">
        {groups.map((group) => (
          <div key={group.id}>
            <div className="mb-3 flex items-baseline gap-3">
              <h3 className="text-sm font-semibold tracking-wider text-amber-200/90">{group.title}</h3>
              <span className="text-[11px] text-stone-500">{group.caption}</span>
              <span className="h-px flex-1 bg-gradient-to-r from-amber-800/60 to-transparent" />
            </div>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {group.fields.map((field) => {
                const control = field.control;
                return (
                  <article
                    key={field.key}
                    className="rounded-xl border border-amber-900/30 bg-stone-900/40 p-3.5 transition-colors hover:border-amber-700/50 hover:bg-stone-900/60"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10px] tracking-widest text-amber-700">
                            {String(field.index).padStart(2, '0')}
                          </span>
                          <h4 className="truncate text-sm font-semibold text-amber-100">{field.label}</h4>
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-stone-400">{field.hint}</p>
                      </div>
                      {control.kind === 'toggle' && (
                        <ToggleSwitch
                          checked={control.value}
                          disabled={control.disabled}
                          label={field.label}
                          onToggle={control.onToggle}
                        />
                      )}
                    </div>

                    {control.kind === 'select' && (
                      <div className="relative mt-3">
                        <select
                          aria-label={field.label}
                          value={control.value}
                          disabled={control.disabled}
                          onChange={(event) => control.onSelect(event.target.value)}
                          className="w-full appearance-none rounded-lg border border-amber-900/50 bg-stone-950/80 py-2 pl-3 pr-9 text-xs text-amber-100 outline-none transition-colors hover:border-amber-700/60 focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {control.options.map((option) => (
                            <option key={option.value} value={option.value} className="bg-stone-900 text-amber-100">
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-amber-700" />
                      </div>
                    )}

                    {control.kind === 'toggle' && (
                      <div className="mt-2 flex items-center justify-end">
                        <span className={`text-[11px] ${control.value ? 'text-amber-300/80' : 'text-stone-500'}`}>
                          {control.value ? '已启用' : '已关闭'}
                        </span>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <footer className="mt-6 border-t border-amber-900/30 pt-3 text-[11px] text-stone-500">
        策略改动会即时写入对局配置；联机房间由房主策略覆盖，其他玩家只读。
      </footer>
    </section>
  );
}
