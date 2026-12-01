import { useRef, useState } from 'react';
import { Dices, Link2, Play, Plus, Trash2, Wand2, X, Zap } from 'lucide-react';
import { GENERAL_CATALOG, RAW_CARDS_MANIFEST } from '@u3k/rules-pack';

export interface ScenarioPlayerInput {
  id: string;
  name: string;
  generalSlug?: string;
  handDefIds: string[];
  isChained?: boolean;
  hasLightning?: boolean;
}

export interface ScenarioConfig {
  players: ScenarioPlayerInput[];
  baseCardDefId: string;
  topDeckDefIds: string[];
  seed: number;
}

export interface ScenarioBuilderProps {
  onLoadScenario: (config: ScenarioConfig) => void;
}

type HandCardDef = (typeof RAW_CARDS_MANIFEST.hand_cards)[number];

const HAND_CARD_DEFS: readonly HandCardDef[] = RAW_CARDS_MANIFEST.hand_cards;
const CARD_DEF_MAP: ReadonlyMap<string, HandCardDef> = new Map(
  HAND_CARD_DEFS.map((def) => [def.id, def]),
);

const BASIC_CARD_SLUGS = new Set([
  'jiu',
  'jiu_sha',
  'tao',
  'shan',
  'wind_sha',
  'earth_sha',
  'fire_sha',
  'water_sha',
  'ice_sha',
  'thunder_sha',
]);

const BASIC_CARD_DEFS = HAND_CARD_DEFS.filter((def) => BASIC_CARD_SLUGS.has(def.slug));
const TRICK_CARD_DEFS = HAND_CARD_DEFS.filter((def) => !BASIC_CARD_SLUGS.has(def.slug));

const CARD_COLOR_DOTS: Record<string, string> = {
  red: 'bg-rose-500',
  yellow: 'bg-amber-400',
  blue: 'bg-sky-500',
  green: 'bg-emerald-500',
  wild: 'bg-fuchsia-500',
};

const SELECT_CLASS =
  'rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-amber-400/70';
const INPUT_CLASS =
  'rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1.5 text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-amber-400/70';

function cardOptionLabel(def: HandCardDef): string {
  return `${def.name_cn} · ${def.color_cn ?? '万能'}`;
}

function cardDotClass(def: HandCardDef | undefined): string {
  if (!def) return 'bg-slate-500';
  return CARD_COLOR_DOTS[def.type === 'wild' ? 'wild' : (def.color ?? '')] ?? 'bg-slate-500';
}

function CardOptionGroups() {
  return (
    <>
      <optgroup label="基本牌">
        {BASIC_CARD_DEFS.map((def) => (
          <option key={def.id} value={def.id}>
            {cardOptionLabel(def)}
          </option>
        ))}
      </optgroup>
      <optgroup label="锦囊牌">
        {TRICK_CARD_DEFS.map((def) => (
          <option key={def.id} value={def.id}>
            {cardOptionLabel(def)}
          </option>
        ))}
      </optgroup>
    </>
  );
}

function cloneScenario(config: ScenarioConfig): ScenarioConfig {
  return {
    ...config,
    players: config.players.map((player) => ({
      ...player,
      handDefIds: [...player.handDefIds],
    })),
    topDeckDefIds: [...config.topDeckDefIds],
  };
}

function scenarioSummary(config: ScenarioConfig): string {
  const handTotal = config.players.reduce((total, player) => total + player.handDefIds.length, 0);
  return `${config.players.length} 人 · 手牌 ${handTotal} 张 · 牌堆顶 ${config.topDeckDefIds.length} 张 · 种子 ${config.seed}`;
}

interface PresetScenario {
  key: string;
  index: string;
  title: string;
  description: string;
  config: ScenarioConfig;
}

const PRESETS: PresetScenario[] = [
  {
    key: 'duel-chain',
    index: '①',
    title: '决斗累加 · 闪延续',
    description: '决斗惩罚逐层累加，用【闪】续链把压力推回给对手。',
    config: {
      players: [
        {
          id: 'p1',
          name: '曹操',
          generalSlug: 'caocao',
          handDefIds: ['jue_dou_red', 'jiu_red', 'shan_wild'],
        },
        {
          id: 'p2',
          name: '刘备',
          generalSlug: 'liubei',
          handDefIds: ['jue_dou_blue', 'shan_wild', 'shan_wild'],
        },
      ],
      baseCardDefId: 'jue_dou_red',
      topDeckDefIds: ['shan_wild', 'jue_dou_green', 'jiu_red'],
      seed: 11,
    },
  },
  {
    key: 'chain-conduction',
    index: '②',
    title: '铁索连环 · 横置传导',
    description: '多人横置连锁，元素杀命中后向铁索上的所有目标传导伤害。',
    config: {
      players: [
        {
          id: 'p1',
          name: '周瑜',
          generalSlug: 'zhouyu',
          handDefIds: ['tie_suo_lian_huan_red', 'fire_sha_green', 'thunder_sha_blue'],
        },
        {
          id: 'p2',
          name: '黄盖',
          generalSlug: 'huanggai',
          handDefIds: ['shan_wild', 'tie_suo_lian_huan_blue'],
          isChained: true,
        },
        {
          id: 'p3',
          name: '大乔',
          generalSlug: 'daqiao',
          handDefIds: ['shan_wild', 'thunder_sha_yellow'],
          isChained: true,
        },
      ],
      baseCardDefId: 'tie_suo_lian_huan_green',
      topDeckDefIds: ['fire_sha_red', 'shan_wild'],
      seed: 23,
    },
  },
  {
    key: 'wuxie-counter',
    index: '③',
    title: '乐不思蜀 · 无懈反无懈',
    description: '乐不思蜀判定链上双方连续打出【无懈可击】，验证响应窗口与作用域。',
    config: {
      players: [
        {
          id: 'p1',
          name: '诸葛亮',
          generalSlug: 'zhugeliang',
          handDefIds: ['le_bu_si_shu_red', 'wuxiekeji_wild', 'wuzhongshengyou_wild'],
        },
        {
          id: 'p2',
          name: '郭嘉',
          generalSlug: 'guojia',
          handDefIds: ['wuxiekeji_wild', 'wuxiekeji_wild', 'shan_wild'],
        },
      ],
      baseCardDefId: 'le_bu_si_shu_yellow',
      topDeckDefIds: ['wuxiekeji_wild', 'wuzhongshengyou_wild', 'shan_wild'],
      seed: 42,
    },
  },
  {
    key: 'lightning-wushuang',
    index: '④',
    title: '闪电雷杀 · 无双绝杀',
    description: '闪电判定落雷 + 雷杀连击，吕布【无双】逼迫双闪并暴露抓无双窗口。',
    config: {
      players: [
        {
          id: 'p1',
          name: '吕布',
          generalSlug: 'lvbu',
          handDefIds: ['shandian_wild', 'thunder_sha_red', 'jiu_sha_green'],
          hasLightning: true,
        },
        {
          id: 'p2',
          name: '赵云',
          generalSlug: 'zhaoyun',
          handDefIds: ['shan_wild', 'shan_wild', 'tao_red'],
        },
      ],
      baseCardDefId: 'thunder_sha_blue',
      topDeckDefIds: ['shandian_wild', 'thunder_sha_yellow', 'jiu_sha_red'],
      seed: 777,
    },
  },
];

interface EditorPlayer {
  id: string;
  name: string;
  generalSlug: string;
  handDefIds: string[];
  isChained: boolean;
  hasLightning: boolean;
}

function makeInitialPlayers(): EditorPlayer[] {
  return [
    {
      id: 'p1',
      name: '玩家 1',
      generalSlug: '',
      handDefIds: [],
      isChained: false,
      hasLightning: false,
    },
    {
      id: 'p2',
      name: '玩家 2',
      generalSlug: '',
      handDefIds: [],
      isChained: false,
      hasLightning: false,
    },
  ];
}

export function ScenarioBuilder({ onLoadScenario }: ScenarioBuilderProps) {
  const [players, setPlayers] = useState<EditorPlayer[]>(makeInitialPlayers);
  const [baseCardDefId, setBaseCardDefId] = useState('wind_sha_red');
  const [topDeckDefIds, setTopDeckDefIds] = useState<string[]>([]);
  const [seed, setSeed] = useState(1);
  const nextPlayerSeq = useRef(3);

  function updatePlayer(id: string, patch: Partial<EditorPlayer>) {
    setPlayers((previous) =>
      previous.map((player) => (player.id === id ? { ...player, ...patch } : player)),
    );
  }

  function addPlayer() {
    if (players.length >= 8) return;
    const seq = nextPlayerSeq.current;
    nextPlayerSeq.current += 1;
    setPlayers((previous) => [
      ...previous,
      {
        id: `p${seq}`,
        name: `玩家 ${previous.length + 1}`,
        generalSlug: '',
        handDefIds: [],
        isChained: false,
        hasLightning: false,
      },
    ]);
  }

  function removePlayer(id: string) {
    setPlayers((previous) => (previous.length <= 1 ? previous : previous.filter((p) => p.id !== id)));
  }

  function addHandCard(playerId: string, defId: string) {
    if (!defId) return;
    setPlayers((previous) =>
      previous.map((player) =>
        player.id === playerId
          ? { ...player, handDefIds: [...player.handDefIds, defId] }
          : player,
      ),
    );
  }

  function removeHandCard(playerId: string, handIndex: number) {
    setPlayers((previous) =>
      previous.map((player) =>
        player.id === playerId
          ? { ...player, handDefIds: player.handDefIds.filter((_, index) => index !== handIndex) }
          : player,
      ),
    );
  }

  function addTopDeckCard(defId: string) {
    if (!defId) return;
    setTopDeckDefIds((previous) => [...previous, defId]);
  }

  function removeTopDeckCard(index: number) {
    setTopDeckDefIds((previous) => previous.filter((_, current) => current !== index));
  }

  function applyPreset(config: ScenarioConfig) {
    setPlayers(
      config.players.map((player) => ({
        id: player.id,
        name: player.name,
        generalSlug: player.generalSlug ?? '',
        handDefIds: [...player.handDefIds],
        isChained: player.isChained ?? false,
        hasLightning: player.hasLightning ?? false,
      })),
    );
    setBaseCardDefId(config.baseCardDefId);
    setTopDeckDefIds([...config.topDeckDefIds]);
    setSeed(config.seed);

    const maxSeq = config.players.reduce((max, player) => {
      const digits = /^p(\d+)$/.exec(player.id)?.[1];
      return digits ? Math.max(max, Number(digits)) : max;
    }, 0);
    nextPlayerSeq.current = maxSeq + 1;
  }

  function loadEditorScenario() {
    onLoadScenario({
      players: players.map((player) => ({
        id: player.id,
        name: player.name.trim() || player.id,
        generalSlug: player.generalSlug || undefined,
        handDefIds: [...player.handDefIds],
        isChained: player.isChained,
        hasLightning: player.hasLightning,
      })),
      baseCardDefId,
      topDeckDefIds: [...topDeckDefIds],
      seed: Number.isFinite(seed) ? seed : 1,
    });
  }

  return (
    <div className="rounded-2xl border border-slate-700/80 bg-slate-950/70 p-4 text-slate-200 shadow-xl">
      <div className="flex items-center gap-2">
        <Wand2 className="h-4 w-4 text-amber-300" aria-hidden="true" />
        <h2 className="text-sm font-bold tracking-wide text-amber-100">沙盒局面构造器</h2>
        <span className="ml-auto text-[10px] text-slate-500">{HAND_CARD_DEFS.length} 种手牌</span>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {PRESETS.map((preset) => (
          <div
            key={preset.key}
            className="rounded-xl border border-slate-700/70 bg-slate-900/70 p-3 transition-colors hover:border-amber-400/40"
          >
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/15 text-xs font-bold text-amber-300">
                {preset.index}
              </span>
              <h3 className="text-xs font-semibold text-amber-100">{preset.title}</h3>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{preset.description}</p>
            <p className="mt-1 text-[10px] text-slate-500">{scenarioSummary(preset.config)}</p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => onLoadScenario(cloneScenario(preset.config))}
                className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-500"
              >
                <Play className="h-3 w-3" aria-hidden="true" />
                一键开演
              </button>
              <button
                type="button"
                onClick={() => applyPreset(preset.config)}
                className="rounded-md border border-slate-600 px-2.5 py-1 text-[11px] text-slate-300 hover:border-amber-400/60 hover:text-amber-200"
              >
                编辑此局面
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[10px] text-slate-400">
            基准牌
            <select
              value={baseCardDefId}
              onChange={(event) => setBaseCardDefId(event.target.value)}
              className={SELECT_CLASS}
            >
              <CardOptionGroups />
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[10px] text-slate-400">
            随机种子
            <span className="flex items-center gap-1">
              <input
                type="number"
                min={0}
                value={seed}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  setSeed(Number.isFinite(value) ? Math.trunc(value) : 1);
                }}
                className={`${INPUT_CLASS} w-24`}
              />
              <button
                type="button"
                onClick={() => setSeed(Math.floor(Math.random() * 1_000_000) + 1)}
                className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:border-amber-400/60 hover:text-amber-200"
                title="随机种子"
                aria-label="随机种子"
              >
                <Dices className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </span>
          </label>

          <span className="ml-auto text-[10px] text-slate-500">玩家 {players.length}/8</span>
        </div>

        <div className="space-y-2">
          {players.map((player, playerIndex) => (
            <div
              key={player.id}
              className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
                  座位 {playerIndex + 1}
                </span>
                <input
                  value={player.name}
                  onChange={(event) => updatePlayer(player.id, { name: event.target.value })}
                  placeholder="玩家名"
                  className={`${INPUT_CLASS} w-28`}
                  aria-label={`座位 ${playerIndex + 1} 玩家名`}
                />
                <span className="text-[10px] text-slate-600">{player.id}</span>
                <button
                  type="button"
                  onClick={() => removePlayer(player.id)}
                  disabled={players.length <= 1}
                  className="ml-auto rounded-md border border-slate-700 p-1 text-slate-400 hover:border-rose-500/60 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-30"
                  title="删除该玩家"
                  aria-label="删除该玩家"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select
                  value={player.generalSlug}
                  onChange={(event) =>
                    updatePlayer(player.id, { generalSlug: event.target.value })
                  }
                  className={SELECT_CLASS}
                  aria-label={`座位 ${playerIndex + 1} 武将`}
                >
                  <option value="">未选将</option>
                  {GENERAL_CATALOG.map((general) => (
                    <option key={general.slug} value={general.slug}>
                      {general.nameCn} · {general.factionCn}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  aria-pressed={player.isChained}
                  onClick={() => updatePlayer(player.id, { isChained: !player.isChained })}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold ${
                    player.isChained
                      ? 'border-zinc-400 bg-zinc-600 text-zinc-50'
                      : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-zinc-500'
                  }`}
                >
                  <Link2 className="h-3 w-3" aria-hidden="true" />
                  横置
                </button>

                <button
                  type="button"
                  aria-pressed={player.hasLightning}
                  onClick={() => updatePlayer(player.id, { hasLightning: !player.hasLightning })}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold ${
                    player.hasLightning
                      ? 'border-violet-400 bg-violet-600 text-white'
                      : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-violet-500'
                  }`}
                >
                  <Zap className="h-3 w-3" aria-hidden="true" />
                  闪电
                </button>
              </div>

              <div className="mt-2 flex flex-wrap gap-1">
                {player.handDefIds.length === 0 && (
                  <span className="text-[10px] text-slate-600">暂无手牌</span>
                )}
                {player.handDefIds.map((defId, handIndex) => {
                  const def = CARD_DEF_MAP.get(defId);
                  return (
                    <span
                      key={`${player.id}-${defId}-${handIndex}`}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950/80 px-1.5 py-0.5 text-[10px] text-slate-200"
                      title={def ? `${def.name_cn} · ${def.color_cn ?? '万能'}（${def.id}）` : defId}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${cardDotClass(def)}`} aria-hidden="true" />
                      {def?.name_cn ?? defId}
                      <button
                        type="button"
                        onClick={() => removeHandCard(player.id, handIndex)}
                        className="text-slate-500 hover:text-rose-400"
                        title="移除该手牌"
                        aria-label="移除该手牌"
                      >
                        <X className="h-2.5 w-2.5" aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
              </div>

              <select
                value=""
                onChange={(event) => addHandCard(player.id, event.target.value)}
                className={`${SELECT_CLASS} mt-1.5 w-full`}
                aria-label={`为座位 ${playerIndex + 1} 添加手牌`}
              >
                <option value="">＋ 添加手牌（{HAND_CARD_DEFS.length} 种牌面）</option>
                <CardOptionGroups />
              </select>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={addPlayer}
          disabled={players.length >= 8}
          className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-600 px-3 py-1.5 text-[11px] text-slate-300 hover:border-amber-400/60 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-30"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          添加玩家
        </button>

        <div className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-3">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-amber-100">牌堆顶预设</h3>
            <span className="text-[10px] text-slate-500">按顺序发放，第一张最先摸到</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {topDeckDefIds.length === 0 && (
              <span className="text-[10px] text-slate-600">未设置，使用标准牌堆随机洗牌</span>
            )}
            {topDeckDefIds.map((defId, index) => {
              const def = CARD_DEF_MAP.get(defId);
              return (
                <span
                  key={`${defId}-${index}`}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950/80 px-1.5 py-0.5 text-[10px] text-slate-200"
                  title={def ? `${def.name_cn}（${def.id}）` : defId}
                >
                  <span className="text-[9px] font-bold text-amber-300">#{index + 1}</span>
                  <span className={`h-1.5 w-1.5 rounded-full ${cardDotClass(def)}`} aria-hidden="true" />
                  {def?.name_cn ?? defId}
                  <button
                    type="button"
                    onClick={() => removeTopDeckCard(index)}
                    className="text-slate-500 hover:text-rose-400"
                    title="移除该牌"
                    aria-label="移除该牌"
                  >
                    <X className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                </span>
              );
            })}
          </div>
          <select
            value=""
            onChange={(event) => addTopDeckCard(event.target.value)}
            className={`${SELECT_CLASS} mt-2 w-full`}
            aria-label="添加牌堆顶预设牌"
          >
            <option value="">＋ 添加牌堆顶预设牌</option>
            <CardOptionGroups />
          </select>
        </div>

        <button
          type="button"
          onClick={loadEditorScenario}
          disabled={players.length === 0}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2.5 text-xs font-bold tracking-wide text-slate-950 shadow-lg shadow-amber-900/30 hover:from-amber-400 hover:to-orange-400 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Play className="h-4 w-4" aria-hidden="true" />
          一键载入沙盒开演
        </button>
      </div>
    </div>
  );
}
