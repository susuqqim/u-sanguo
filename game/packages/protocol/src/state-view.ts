import type {
  CardInstance,
  Direction,
  GameModeId,
  GeneralInfo,
  IdentityCamp,
  IdentityRole,
  MonoColor,
  PlayerId,
  RulePolicy,
  SkillId,
} from './types.js';
import type { PendingPrompt } from './actions.js';

export interface BaseCardState {
  card: CardInstance | null;
  effectiveColor: MonoColor | null;
  /** False when Lvbu [Wushuang] clears content matching so only color applies */
  matchContent: boolean;
  sourcePlayerId?: PlayerId;
  /** Effective slug used when the base card was materialized from a conversion (e.g. 酒杀). */
  effectiveSlug?: string;
}

export interface ChallengeState {
  active: boolean;
  kind: 'jiusha_chain' | 'duel';
  penalty: number;
  sourcePlayerId: PlayerId;
  lastCardSlug: string;
  onlyWeijisifuAllowed: boolean;
  duelParticipants?: [PlayerId, PlayerId];
  duelResponderId?: PlayerId;
  /** Next player after duel penalty victim */
  afterVictimNextRule?: 'victim_next';
}

export interface PlayerPublicView {
  id: PlayerId;
  name: string;
  seatIndex: number;
  isBot: boolean;
  connected: boolean;
  general: GeneralInfo | null;
  handCount: number;
  /** Only populated for self or when revealed by skills like Zhangliao [Tuxi] */
  visibleHand?: CardInstance[];
  isChained: boolean;
  isFlipped: boolean;
  hasLightning: boolean;
  /** Number of 闪电 cards currently attached to the player (public information). */
  lightningCount?: number;
  hasLeftGame: boolean;
  wushuangDeclared: boolean;
  wushuangVulnerable: boolean;
  /** Markers placed on general card (e.g. Zhoutai [Buqu] Jiusha cards) */
  markers: Record<string, CardInstance[]>;
  usedLimitedSkills: SkillId[];
  lostSkills: SkillId[];
  identityRevealed: boolean;
  identity?: IdentityRole;
  camp?: IdentityCamp;
}

export interface GameLogEntry {
  seq: number;
  timestamp: number;
  type: 'system' | 'play' | 'draw' | 'skill' | 'trick' | 'challenge' | 'wushuang' | 'win';
  actorId?: PlayerId;
  targetIds?: PlayerId[];
  text: string;
  effectSource?: string;
}

export interface WinnerInfo {
  mode: GameModeId;
  winnerIds: PlayerId[];
  winningCamp?: IdentityCamp;
  reason: string;
}

export interface MaskedStateView {
  matchId: string;
  seed: number;
  mode: GameModeId;
  policy: RulePolicy;
  phase: 'setup' | 'playing' | 'finished';
  turnNumber: number;
  direction: Direction;
  currentPlayerId: PlayerId;
  deckCount: number;
  discardCount: number;
  topDiscard: CardInstance | null;
  baseCard: BaseCardState;
  challenge: ChallengeState | null;
  viewerId: PlayerId | null;
  players: PlayerPublicView[];
  /** Pending prompt visible to the viewer (full details if viewer is the target, redacted summary otherwise) */
  pendingPrompt: PendingPrompt | null;
  waitingForPlayerId: PlayerId | null;
  waitingSummary?: string;
  recentLogs: GameLogEntry[];
  winner: WinnerInfo | null;
  /** Optional debug snapshot exposed only in Sandbox mode */
  debugStackDepth?: number;
}
