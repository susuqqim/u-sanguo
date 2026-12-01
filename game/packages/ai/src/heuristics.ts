import type { CardInstance, MaskedStateView, MonoColor, PlayerId } from '@u3k/protocol';

/**
 * Anti-cheat, view-only heuristics for UNO free-for-all bots.
 *
 * Everything in this module reads a `MaskedStateView` only: the bot's own hand
 * is available because `projectStateForPlayer` reveals `visibleHand` for the
 * viewer, while opponent hands are limited to their public `handCount`.
 */

const COLOR_ORDER: readonly MonoColor[] = ['red', 'yellow', 'blue', 'green'];

/** Cards that force a 决战 / skip and therefore slow down a near-win opponent. */
const THREAT_CARD_TAGS = new Set(['jiu_sha', 'jue_dou', 'le_bu_si_shu', 'weijisifu']);

function findPlayer(view: MaskedStateView, playerId: PlayerId) {
  return view.players.find((player) => player.id === playerId) ?? null;
}

function ownHand(view: MaskedStateView, selfId: PlayerId): CardInstance[] {
  return findPlayer(view, selfId)?.visibleHand ?? [];
}

function ownHandCount(view: MaskedStateView, selfId: PlayerId): number {
  const self = findPlayer(view, selfId);
  if (!self) return 0;
  return self.visibleHand?.length ?? self.handCount;
}

/** Mono-colour distribution of the bot's own hand (wild cards are ignored). */
function handColorCounts(view: MaskedStateView, selfId: PlayerId): Record<MonoColor, number> {
  const counts: Record<MonoColor, number> = { red: 0, yellow: 0, blue: 0, green: 0 };
  for (const card of ownHand(view, selfId)) {
    if (card.baseColor === 'wild') continue;
    counts[card.baseColor] += 1;
  }
  return counts;
}

function dominantColor(view: MaskedStateView, selfId: PlayerId): MonoColor | null {
  const counts = handColorCounts(view, selfId);
  let best: MonoColor | null = null;
  let bestCount = 0;
  for (const color of COLOR_ORDER) {
    if (counts[color] > bestCount) {
      best = color;
      bestCount = counts[color];
    }
  }
  return best;
}

/** Fewest cards among the other (still active) players; Infinity when alone. */
function nearestOpponentHandCount(view: MaskedStateView, selfId: PlayerId): number {
  let min = Number.POSITIVE_INFINITY;
  for (const player of view.players) {
    if (player.id === selfId || player.hasLeftGame) continue;
    if (player.handCount < min) min = player.handCount;
  }
  return min;
}

function hasAnyTag(card: CardInstance, tags: readonly string[]): boolean {
  return tags.some((tag) => card.baseTags.includes(tag));
}

/**
 * Value of playing `card` right now. Higher means a better card to shed.
 *
 * Priorities:
 * 1. Playing the last card after 【无双】 is an immediate win.
 * 2. When an opponent is close to winning, 酒杀/决斗/乐不思蜀/危机四伏 get a big
 *    boost; 南蛮入侵 a moderate one.
 * 3. Multi-colour (wild) faces are shed early because they are the most flexible.
 * 4. Cards in the bot's dominant colour are shed a little earlier.
 * 5. 【无懈可击】 / 【闪】 are kept back for defensive responses.
 */
export function scoreCardToPlay(
  view: MaskedStateView,
  card: CardInstance,
  selfId: PlayerId,
): number {
  const self = findPlayer(view, selfId);
  const handCount = ownHandCount(view, selfId);
  const dominant = dominantColor(view, selfId);
  const opponentMin = nearestOpponentHandCount(view, selfId);
  const tags = card.baseTags;

  let score: number;
  if (tags.includes('wuxiekeji')) {
    // Never spend the universal counter on a normal turn.
    score = 4;
  } else if (tags.includes('weijisifu')) {
    score = 62;
  } else if (tags.includes('jiu_sha')) {
    score = 58;
  } else if (tags.includes('jue_dou')) {
    score = 50;
  } else if (tags.includes('le_bu_si_shu')) {
    score = 48;
  } else if (tags.includes('nanmanruqin')) {
    score = 46;
  } else if (tags.includes('wuzhongshengyou')) {
    score = 44;
  } else if (tags.includes('toulianghuanzhu')) {
    score = 40;
  } else if (tags.includes('tao')) {
    score = 40;
  } else if (tags.includes('jiu')) {
    score = 32;
  } else if (tags.includes('shan')) {
    // Keep the dodge as a challenge response when possible.
    score = 8;
  } else if (tags.includes('shandian')) {
    score = 10;
  } else if (tags.includes('dou_zhuan_xing_yi')) {
    score = 24;
  } else if (tags.includes('tie_suo_lian_huan')) {
    score = 14;
  } else if (tags.includes('sha')) {
    score = 36;
  } else {
    score = 22;
  }

  if (card.baseColor === 'wild') {
    score += 12;
  } else if (card.baseColor === dominant) {
    score += 8;
  }

  if (opponentMin <= 2) {
    if (hasAnyTag(card, Array.from(THREAT_CARD_TAGS))) {
      score += 38;
    } else if (tags.includes('nanmanruqin')) {
      score += 16;
    }
  }
  if (opponentMin <= 1 && hasAnyTag(card, Array.from(THREAT_CARD_TAGS))) {
    score += 20;
  }

  // 【偷梁换柱】 is a count-reducer when some opponent holds fewer cards.
  if (tags.includes('toulianghuanzhu')) {
    const opponentHasFewer = view.players.some(
      (player) =>
        player.id !== selfId && !player.hasLeftGame && player.handCount < handCount,
    );
    if (opponentHasFewer) score += 25;
  }

  // Declared 【无双】 + last card = immediate victory.
  if (handCount === 1 && self?.wushuangDeclared === true) {
    score += 500;
  }

  return score;
}

/**
 * Pick the base colour for a colour-picking wild trick / opening base card.
 * Prefers the mono colour the bot holds the most of; ties keep `allowedColors`
 * order so the choice is deterministic.
 */
export function pickBestColor(
  view: MaskedStateView,
  selfId: PlayerId,
  allowedColors: MonoColor[],
): MonoColor {
  const counts = handColorCounts(view, selfId);
  const fallback: MonoColor = allowedColors[0] ?? 'red';

  let best: MonoColor = fallback;
  let bestCount = -1;
  for (const color of allowedColors) {
    if (counts[color] > bestCount) {
      best = color;
      bestCount = counts[color];
    }
  }
  return best;
}

/**
 * Pick up to `count` targets, preferring opponents with the fewest cards (the
 * ones closest to emptying their hand). The bot never targets itself; ties are
 * broken by seat order.
 */
export function pickBestTargets(
  view: MaskedStateView,
  selfId: PlayerId,
  eligibleIds: PlayerId[],
  count: number,
  purpose?: string,
): PlayerId[] {
  const limit = Math.max(0, Math.floor(count));
  if (limit === 0 || eligibleIds.length === 0) return [];

  const ranked = eligibleIds
    .filter((id) => id !== selfId)
    .map((id) => {
      const player = findPlayer(view, id);
      return {
        id,
        handCount: player?.handCount ?? Number.MAX_SAFE_INTEGER,
        seatIndex: player?.seatIndex ?? Number.MAX_SAFE_INTEGER,
      };
    })
    .sort((a, b) => a.handCount - b.handCount || a.seatIndex - b.seatIndex);

  // `purpose` is accepted for future specialised targeting (e.g. chain setups);
  // the default fewest-cards rule already matches every base-pack prompt.
  void purpose;

  return ranked.slice(0, limit).map((entry) => entry.id);
}
