import type { CardInstance, CardTag, MonoColor, PlayerId, ShaElement } from '@u3k/protocol';
import type { GameEvent } from '@u3k/engine';
import { materializeAsSlugBaseCard, queuePendingWinCheck, shouldPenalizeLastCardForMissedWushuang } from '@u3k/engine';
import type { CardPlugin, EngineHelpers, EngineState, ResolutionFrame } from '../../../types.js';

export interface BasicShaSpec {
  element: ShaElement;
  slug: string;
  nameCn: string;
}

/**
 * The six elemental sha of the monochrome deck (rules §三（一）: 风/土/火/水/冰/雷杀).
 * Each face carries both the generic `sha` tag and its `element:<el>` tag so the
 * challenge / dodge rules can match on element without slug tables.
 */
export const BASIC_SHA_SPECS: readonly BasicShaSpec[] = [
  { element: 'wind', slug: 'wind_sha', nameCn: '风杀' },
  { element: 'earth', slug: 'earth_sha', nameCn: '土杀' },
  { element: 'fire', slug: 'fire_sha', nameCn: '火杀' },
  { element: 'water', slug: 'water_sha', nameCn: '水杀' },
  { element: 'ice', slug: 'ice_sha', nameCn: '冰杀' },
  { element: 'thunder', slug: 'thunder_sha', nameCn: '雷杀' },
];

const SHA_SLUGS = new Set(BASIC_SHA_SPECS.map((spec) => spec.slug));

/** The card instance that was actually played (combos place the real face last). */
export function pickPlayedCard(event: Extract<GameEvent, { type: 'PLAY_CARD' }>): CardInstance | undefined {
  return event.cards[event.cards.length - 1];
}

/**
 * Effective base colour of a play: L1 modifier result first, then the colour the
 * player chose for a wild card, then the printed face colour. Wild stays null
 * because it is not a concrete base colour.
 */
export function resolveEffectiveColor(
  event: Extract<GameEvent, { type: 'PLAY_CARD' }>,
  card: CardInstance,
): MonoColor | null {
  const color = event.effectiveView?.color ?? event.chosenColor ?? card.baseColor;
  return color === 'wild' ? null : color;
}

/** True when an effective view counts as a 【杀】 (printed or via a skill alias). */
export function isShaView(view: { slug: string; asSlugs?: string[]; tags?: CardTag[] }): boolean {
  if (SHA_SLUGS.has(view.slug)) return true;
  if (view.asSlugs?.includes('sha')) return true;
  return view.tags?.includes('sha') ?? false;
}

function recordShaPlay(state: EngineState, helpers: EngineHelpers, event: Extract<GameEvent, { type: 'PLAY_CARD' }>, card: CardInstance): void {
  const effectiveColor = resolveEffectiveColor(event, card);
  const baseCard = materializeAsSlugBaseCard(card, event.asSlug, effectiveColor);
  helpers.setBaseCard(baseCard, effectiveColor, true, event.playerId);
  state.baseCard.effectiveSlug = event.asSlug;
  state.turnState.lastPlayedShaElement = card.element;
  state.turnState.lastPlayedCardSlug = event.asSlug;
}

/**
 * Post-response bookkeeping after a card left the hand outside a turn play
 * (酒 follow-up 杀, 无懈可击, 南蛮 response): the empty-hand win cannot resolve
 * while a challenge is still running, so it is queued; a missed 无双 declares
 * instead draws the penalty.
 */
export function settleResponseHandAfterPlay(
  state: EngineState,
  helpers: EngineHelpers,
  playerId: PlayerId,
  card: CardInstance,
): void {
  const player = helpers.getPlayer(playerId);
  const penalize = player.hand.length === 0 && shouldPenalizeLastCardForMissedWushuang(player);

  if (player.hand.length === 0) {
    player.wushuangDeclared = false;
    player.wushuangVulnerable = false;
    player.wushuangMissedLastCycle = false;
  } else {
    const threshold = helpers.getWushuangThreshold
      ? helpers.getWushuangThreshold(player.id)
      : helpers.hasActiveSkill(player.id, 'xiahouyuan.shensu')
        ? 2
        : 1;
    if (player.hand.length <= threshold && !player.wushuangDeclared) {
      player.wushuangVulnerable = true;
    }
  }

  if (player.hasLeftGame) return;
  if (penalize) {
    helpers.pushEvent({
      type: 'DRAW_CARDS',
      playerId: player.id,
      count: 2,
      cause: 'wushuang_penalty',
    });
    return;
  }
  if (player.hand.length === 0) {
    queuePendingWinCheck(state, { candidatePlayerId: player.id, lastPlayedCard: card });
  }
}

export const BASIC_SHA_CARDS: CardPlugin[] = BASIC_SHA_SPECS.map(
  (spec): CardPlugin => ({
    slug: spec.slug,
    nameCn: spec.nameCn,
    kind: 'basic',
    isWild: false,
    defaultTags: ['basic', 'mono', 'sha', `element:${spec.element}`, spec.slug],
    onPlay(state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) {
      const event = frame.event;
      if (event.type !== 'PLAY_CARD') return;
      const card = pickPlayedCard(event);
      if (!card) return;
      recordShaPlay(state, helpers, event, card);
    },
  }),
);
