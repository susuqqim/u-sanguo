import { useMemo, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import type { EffectMatcher, InteractionRelation, InteractionRule } from '@u3k/engine';

export interface InteractionMatrixViewProps {
  rules: InteractionRule[];
  editable?: boolean;
  onToggleRule?: (id: string, enabled: boolean) => void;
  onChangePriority?: (id: string, priority: number) => void;
  onChangeMatchMode?: (id: string, mode: 'effective' | 'base') => void;
}

type RelationFilter = InteractionRelation | 'all';

interface RelationMeta {
  label: string;
  badge: string;
  dot: string;
}

const RELATION_META: Record<InteractionRelation, RelationMeta> = {
  immune: {
    label: '免疫',
    badge: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    dot: 'bg-emerald-400',
  },
  cancel: {
    label: '抵消',
    badge: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
    dot: 'bg-rose-400',
  },
  substitute_play: {
    label: '代打',
    badge: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
    dot: 'bg-sky-400',
  },
  convert_as: {
    label: '视同转化',
    badge: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
    dot: 'bg-violet-400',
  },
  redirect_turn: {
    label: '改写行动',
    badge: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    dot: 'bg-amber-400',
  },
  chain_trigger: {
    label: '连锁触发',
    badge: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
    dot: 'bg-cyan-400',
  },
  override_priority: {
    label: '优先级覆盖',
    badge: 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300',
    dot: 'bg-fuchsia-400',
  },
};

const RELATION_ORDER: InteractionRelation[] = [
  'immune',
  'cancel',
  'substitute_play',
  'convert_as',
  'redirect_turn',
  'chain_trigger',
  'override_priority',
];

const MATCHER_KIND_LABELS: Record<string, string> = {
  skill: '技能',
  card: '卡牌',
  tag: '标签',
  event: '事件',
  state: '状态',
  any: '任意',
};

const MATCHER_VALUE_LABELS: Record<string, string> = {
  // 卡牌
  wuxiekeji: '无懈可击',
  le_bu_si_shu: '乐不思蜀',
  nanmanruqin: '南蛮入侵',
  thunder_sha: '雷杀',
  jiusha: '酒杀',
  jiu_sha: '酒杀',
  jiu: '酒',
  sha: '杀',
  shan: '闪',
  tao: '桃',
  // 标签
  trick: '锦囊牌',
  mono_trick: '单色锦囊',
  affects_hand: '影响手牌',
  // 事件
  DRAW_CARDS: '摸牌事件',
  RESOLVE_TRICK: '锦囊结算',
  // 状态
  chained: '横置状态',
  // 技能
  'jiaxu.weimu': '贾诩·帷幕',
  'luxun.qianxun': '陆逊·谦逊',
  'menghuo.huoshou': '孟获·祸首',
  'zhugeliang.kongcheng': '诸葛亮·空城',
  'daqiao.guose': '大乔·国色',
  'zhenji.qingguo': '甄姬·倾国',
  'zhaoyun.longdan': '赵云·龙胆',
  'gaoshun.jinjiu': '高顺·禁酒',
  'caocao.hujia': '曹操·护驾',
  'liubei.jijiang': '刘备·激将',
  'guojia.yiji': '郭嘉·遗计',
  'zhoutai.buqu': '周泰·不屈',
  'pangde.mengjin': '庞德·猛进',
  'xiahoudun.ganglie': '夏侯惇·刚烈',
  'weiyan.kuanggu': '魏延·狂骨',
  'caocao.jianxiong': '曹操·奸雄',
  'sunquan.jiuyuan': '孙权·救援',
};

const MATCH_MODE_LABELS: Record<'effective' | 'base', string> = {
  effective: '动态有效属性',
  base: '原始卡面',
};

function matcherName(matcher: EffectMatcher): string {
  return MATCHER_VALUE_LABELS[matcher.value] ?? matcher.value;
}

function matcherKindName(matcher: EffectMatcher): string {
  return MATCHER_KIND_LABELS[matcher.kind] ?? matcher.kind;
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
        'relative h-5 w-9 shrink-0 rounded-full border transition-colors duration-200',
        checked ? 'border-amber-300/60 bg-amber-500/80' : 'border-stone-700 bg-stone-800',
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer hover:border-amber-500/70',
      ].join(' ')}
    >
      <span
        className={[
          'absolute left-0.5 top-0.5 h-4 w-4 rounded-full shadow transition-transform duration-200',
          checked ? 'translate-x-4 bg-stone-950' : 'translate-x-0 bg-stone-500',
        ].join(' ')}
      />
    </button>
  );
}

function MatcherCell(props: { matcher: EffectMatcher; align?: 'left' | 'right' }) {
  const { matcher, align = 'left' } = props;
  return (
    <div className={align === 'right' ? 'text-right' : ''}>
      <div className={`flex items-center gap-1.5 ${align === 'right' ? 'justify-end' : ''}`}>
        <span className="rounded border border-stone-700 bg-stone-800/70 px-1.5 py-0.5 text-[10px] text-stone-400">
          {matcherKindName(matcher)}
        </span>
        <span className="text-xs font-medium text-amber-100">{matcherName(matcher)}</span>
      </div>
      <div className="mt-0.5 font-mono text-[10px] text-stone-500">{matcher.value}</div>
    </div>
  );
}

/**
 * 效果关联矩阵：以表格 + 彩色关系徽章呈现 InteractionRule 全量配置，
 * 支持按关系类型筛选、关键词搜索，并在 editable 时实时改写规则。
 */
export default function InteractionMatrixView(props: InteractionMatrixViewProps) {
  const { rules, editable = false, onToggleRule, onChangePriority, onChangeMatchMode } = props;

  const [search, setSearch] = useState('');
  const [relationFilter, setRelationFilter] = useState<RelationFilter>('all');

  const relationCounts = useMemo(() => {
    const counts: Partial<Record<InteractionRelation, number>> = {};
    for (const rule of rules) {
      counts[rule.relation] = (counts[rule.relation] ?? 0) + 1;
    }
    return counts;
  }, [rules]);

  const keyword = search.trim().toLowerCase();

  const filteredRules = useMemo(() => {
    return rules
      .filter((rule) => relationFilter === 'all' || rule.relation === relationFilter)
      .filter((rule) => {
        if (!keyword) return true;
        const haystack = [
          rule.id,
          rule.note,
          rule.relation,
          RELATION_META[rule.relation].label,
          rule.source.value,
          rule.target.value,
          matcherName(rule.source),
          matcherName(rule.target),
          matcherKindName(rule.source),
          matcherKindName(rule.target),
          rule.enabledByPolicy ?? '',
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(keyword);
      })
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  }, [rules, relationFilter, keyword]);

  const enabledCount = filteredRules.filter((rule) => rule.enabled).length;

  return (
    <section className="rounded-2xl border border-amber-900/40 bg-gradient-to-b from-[#1a150e] via-[#131009] to-[#0c0a07] p-5 shadow-[0_24px_70px_-40px_rgba(217,162,58,0.55)] ring-1 ring-inset ring-amber-500/5">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-amber-900/30 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold tracking-wide text-amber-100">
            <SlidersHorizontal className="h-4 w-4 text-amber-400/80" />
            效果关联矩阵
            <span className="font-mono text-[11px] font-normal tracking-widest text-amber-700">Interaction Matrix</span>
          </h2>
          <p className="mt-1 text-xs text-stone-400">
            共 <span className="font-mono text-amber-300/90">{rules.length}</span> 条规则 · 当前展示{' '}
            <span className="font-mono text-amber-300/90">{filteredRules.length}</span> 条 · 启用{' '}
            <span className="font-mono text-emerald-300/90">{enabledCount}</span> 条
            {!editable && <span className="ml-2 rounded border border-stone-700 bg-stone-900/70 px-1.5 py-0.5 text-[10px] text-stone-400">只读</span>}
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-500" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索技能 / 卡牌 / 说明…"
            aria-label="搜索关联规则"
            className="w-full rounded-lg border border-amber-900/50 bg-stone-950/80 py-2 pl-9 pr-8 text-xs text-amber-100 placeholder:text-stone-500 outline-none transition-colors hover:border-amber-700/60 focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/20"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="清空搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-stone-500 transition-colors hover:text-amber-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      <div className="mt-4 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setRelationFilter('all')}
          className={[
            'rounded-full border px-3 py-1 text-[11px] transition-colors',
            relationFilter === 'all'
              ? 'border-amber-400/70 bg-amber-500/15 text-amber-100'
              : 'border-stone-700/70 bg-stone-900/50 text-stone-400 hover:border-amber-700/60 hover:text-amber-100',
          ].join(' ')}
        >
          全部
          <span className="ml-1 font-mono opacity-60">{rules.length}</span>
        </button>
        {RELATION_ORDER.map((relation) => {
          const meta = RELATION_META[relation];
          const active = relationFilter === relation;
          return (
            <button
              key={relation}
              type="button"
              onClick={() => setRelationFilter(relation)}
              className={[
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] transition-colors',
                active
                  ? meta.badge
                  : 'border-stone-700/70 bg-stone-900/50 text-stone-400 hover:border-amber-700/60 hover:text-amber-100',
              ].join(' ')}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
              {meta.label}
              <span className="font-mono opacity-60">{relationCounts[relation] ?? 0}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 overflow-x-auto rounded-xl border border-amber-900/30">
        <table className="w-full min-w-[960px] border-collapse text-left">
          <thead>
            <tr className="bg-[#171309] text-[11px] uppercase tracking-wider text-amber-700/90">
              <th className="w-[72px] px-3 py-2.5 font-medium">状态</th>
              <th className="w-[210px] px-3 py-2.5 font-medium">发起方</th>
              <th className="w-[130px] px-3 py-2.5 font-medium">关系</th>
              <th className="w-[210px] px-3 py-2.5 font-medium">作用对象</th>
              <th className="w-[110px] px-3 py-2.5 font-medium">优先级</th>
              <th className="w-[140px] px-3 py-2.5 font-medium">匹配模式</th>
              <th className="px-3 py-2.5 font-medium">说明</th>
            </tr>
          </thead>
          <tbody>
            {filteredRules.map((rule) => {
              const meta = RELATION_META[rule.relation];
              return (
                <tr
                  key={rule.id}
                  className={[
                    'border-t border-stone-800/70 align-top transition-colors',
                    rule.enabled ? 'hover:bg-amber-500/[0.03]' : 'opacity-55 hover:bg-stone-900/40',
                  ].join(' ')}
                >
                  <td className="px-3 py-3">
                    <ToggleSwitch
                      checked={rule.enabled}
                      disabled={!editable || !onToggleRule}
                      label={`${matcherName(rule.source)} 规则开关`}
                      onToggle={(next) => onToggleRule?.(rule.id, next)}
                    />
                  </td>

                  <td className="px-3 py-3">
                    <MatcherCell matcher={rule.source} />
                  </td>

                  <td className="px-3 py-3">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${meta.badge}`}
                    >
                      <span className="text-amber-500/60">→</span>
                      {meta.label}
                      <span className="text-amber-500/60">→</span>
                    </span>
                    <div className="mt-1 font-mono text-[10px] text-stone-600">{rule.relation}</div>
                  </td>

                  <td className="px-3 py-3">
                    <MatcherCell matcher={rule.target} />
                  </td>

                  <td className="px-3 py-3">
                    {editable && onChangePriority ? (
                      <input
                        type="number"
                        min={0}
                        value={rule.priority}
                        aria-label="调整优先级"
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          if (Number.isFinite(next)) onChangePriority(rule.id, Math.trunc(next));
                        }}
                        className="w-16 rounded-md border border-amber-900/50 bg-stone-950/80 px-2 py-1 text-center font-mono text-xs text-amber-100 outline-none transition-colors hover:border-amber-700/60 focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/20"
                      />
                    ) : (
                      <span className="font-mono text-xs text-amber-200/90">{rule.priority}</span>
                    )}
                  </td>

                  <td className="px-3 py-3">
                    {editable && onChangeMatchMode ? (
                      <select
                        value={rule.matchMode ?? 'effective'}
                        aria-label="切换匹配模式"
                        onChange={(event) => {
                          const next = event.target.value === 'base' ? 'base' : 'effective';
                          onChangeMatchMode(rule.id, next);
                        }}
                        className="w-full rounded-md border border-amber-900/50 bg-stone-950/80 px-2 py-1 text-[11px] text-amber-100 outline-none transition-colors hover:border-amber-700/60 focus:border-amber-500/70 focus:ring-2 focus:ring-amber-500/20"
                      >
                        <option value="effective" className="bg-stone-900">
                          动态有效属性
                        </option>
                        <option value="base" className="bg-stone-900">
                          原始卡面
                        </option>
                      </select>
                    ) : rule.matchMode ? (
                      <span className="rounded border border-stone-700 bg-stone-800/60 px-1.5 py-0.5 text-[10px] text-stone-300">
                        {MATCH_MODE_LABELS[rule.matchMode]}
                      </span>
                    ) : (
                      <span className="text-[11px] text-stone-600">—</span>
                    )}
                  </td>

                  <td className="px-3 py-3">
                    <p className="text-[11px] leading-relaxed text-stone-300">{rule.note}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10px] text-stone-600">{rule.id}</span>
                      {rule.enabledByPolicy && (
                        <span
                          className="rounded border border-amber-800/50 bg-amber-500/5 px-1.5 py-0.5 font-mono text-[10px] text-amber-500/80"
                          title="该规则受规则策略控制"
                        >
                          策略 {rule.enabledByPolicy}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {filteredRules.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-1 px-4 py-12 text-center">
            <p className="text-sm text-stone-400">没有匹配的关联规则</p>
            <p className="text-[11px] text-stone-600">尝试更换关系类型筛选，或清空关键词。</p>
          </div>
        )}
      </div>

      <footer className="mt-3 flex items-center justify-between text-[11px] text-stone-500">
        <span>优先级数值越小越先生效；同一优先级按规则 ID 稳定排序。</span>
        <span>{editable ? '改动即时生效，可导出为 Overlay 同步房间。' : '切换到沙盒模式后可编辑。'}</span>
      </footer>
    </section>
  );
}
