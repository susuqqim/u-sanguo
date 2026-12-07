import type {
  BaseCardState,
  CardColor,
  CardInstance,
  CardTag,
  CardUid,
  ChallengeState,
  ClientAction,
  Direction,
  EffectiveCardView,
  GameLogEntry,
  GameModeId,
  GeneralInfo,
  IdentityCamp,
  IdentityRole,
  MonoColor,
  PendingPrompt,
  PlayerId,
  RulePolicy,
  SkillId,
  WinnerInfo,
} from '@u3k/protocol';

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type TurnPhase = 'TURN_START' | 'LIGHTNING_JUDGE' | 'PRE_PLAY' | 'ACTION' | 'END_PHASE';

export type ResolutionPhase = 'BEFORE' | 'RESPONSE' | 'APPLY' | 'AFTER' | 'CLEANUP';

export type ModifierLayer = 'L1_COLOR_AND_TAGS' | 'L2_AS_CARD' | 'L3_PLAY_MATCHING' | 'L4_LIMITS';

export type DrawCause =
  | 'setup'
  | 'turn_draw'
  | 'challenge_penalty'
  | 'duel_penalty'
  | 'nanman'
  | 'lightning'
  | 'wushuang_penalty'
  | 'chain_conduct'
  | 'skill';

export interface PlayerState {
  id: PlayerId;
  name: string;
  seatIndex: number;
  isBot: boolean;
  connected: boolean;
  general: GeneralInfo | null;
  hand: CardInstance[];
  isChained: boolean;
  isFlipped: boolean;
  hasLightning: boolean;
  /** 闪电 cards attached to this player; `hasLightning` is kept for compatibility. */
  lightningCards?: CardInstance[];
  hasLeftGame: boolean;
  wushuangDeclared: boolean;
  wushuangVulnerable: boolean;
  wushuangMissedLastCycle: boolean;
  markers: Record<string, CardInstance[]>;
  usedLimitedSkills: SkillId[];
  lostSkills: SkillId[];
  identityRevealed: boolean;
  identity?: IdentityRole;
  camp?: IdentityCamp;
  /** Temporary per-turn state for skills (cleared at end of turn) */
  turnFlags: Record<string, unknown>;
  /** Match-long state for skills (persists across turns) */
  matchFlags: Record<string, unknown>;
}

export interface TurnTransientState {
  playedCardCount: number;
  drewCardCount: number;
  extraPlaysAllowed: number;
  lastPlayedShaElement?: string;
  lastPlayedCardSlug?: string;
  forcedNextPlayerId?: PlayerId;
  skipNextPlayerCount: number;
  /** For Caoren [Jushou] double-response turn */
  doubleResponseStage?: 0 | 1 | 2;
  /** For YanliangWenchou [Shuangxiong] active color this turn */
  shuangxiongColor?: MonoColor;
  /** Players whose hands are currently revealed to a specific viewer (e.g. Zhangliao Tuxi) */
  revealedHandsTo: Record<PlayerId, PlayerId[]>;
  custom: Record<string, unknown>;
}

export type GameEvent =
  | {
      id: string;
      type: 'PLAY_CARD';
      playerId: PlayerId;
      cardUids: CardUid[];
      cards: CardInstance[];
      asSlug: string;
      effectiveView?: EffectiveCardView;
      chosenColor?: MonoColor;
      targetIds?: PlayerId[];
      isSubstituteFor?: PlayerId;
      isVirtual?: boolean;
      countTowardsTurnPlay?: boolean;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'RESOLVE_TRICK';
      trickSlug: string;
      trickCard: CardInstance;
      effectiveTags: CardTag[];
      baseTags: CardTag[];
      sourcePlayerId: PlayerId;
      targetId?: PlayerId;
      targetIds?: PlayerId[];
      chosenColor?: MonoColor;
      /** Track how many wuxie toggles happened (odd = canceled) */
      wuxieCount?: number;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'DRAW_CARDS';
      playerId: PlayerId;
      count: number;
      cause: DrawCause;
      sourcePlayerId?: PlayerId;
      sourceCardSlug?: string;
      sourceCard?: CardInstance;
      drawnCards?: CardInstance[];
      /** Set true if a BEFORE replacement (like Guojia Yiji) already handled distribution */
      replaced?: boolean;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'DISCARD_CARDS';
      playerId: PlayerId;
      cardUids: CardUid[];
      discardedCards?: CardInstance[];
      cause: 'tao' | 'skill' | 'overflow' | 'other_effect';
      sourcePlayerId?: PlayerId;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'TRANSFER_CARDS';
      fromPlayerId: PlayerId;
      toPlayerId: PlayerId;
      cardUids: CardUid[];
      cause: 'swap' | 'skill' | 'steal' | 'trick';
      sourcePlayerId: PlayerId;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'REVEAL_TOP_DECK';
      playerId: PlayerId;
      count: number;
      purpose: 'lightning' | 'luoshen' | 'fanjian' | 'zaiqi' | 'shuangxiong' | 'guanxing' | 'biyue' | 'setup';
      revealedCards?: CardInstance[];
      keepInHand?: boolean;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'CHAIN_TOGGLE';
      sourcePlayerId: PlayerId;
      targetIds: PlayerId[];
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'LIGHTNING_JUDGE';
      playerId: PlayerId;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'CHALLENGE_STEP';
      responderId: PlayerId;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'PLAYER_WUSHUANG';
      playerId: PlayerId;
      reason: 'normal' | 'shensu' | 'botu';
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'CHECK_WIN';
      candidatePlayerId: PlayerId;
      reason: 'empty_hand' | 'buqu' | 'botu' | 'identity_camp';
      lastPlayedCard?: CardInstance;
      lastTrickCanceled?: boolean;
      prevented?: boolean;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'TURN_START' | 'PRE_PLAY' | 'TURN_END' | 'ADVANCE_TURN';
      playerId: PlayerId;
      sourceEffectId?: string;
    }
  | {
      id: string;
      type: 'CUSTOM';
      customType: string;
      actorId?: PlayerId;
      payload: Record<string, unknown>;
      sourceEffectId?: string;
    };

export interface ResolutionFrame {
  frameId: string;
  event: GameEvent;
  phase: ResolutionPhase;
  canceled: boolean;
  cancelReason?: string;
  cursor: number;
  locals: Record<string, unknown>;
  resolvedTriggerIds: string[];
}

export interface PendingContinuation {
  promptId: string;
  /** If tied to a stack frame, resumes that frame with the submitted action */
  frameId?: string;
  handlerKey: string;
  meta?: Record<string, unknown>;
}

export interface EngineState {
  matchId: string;
  seed: number;
  rngState: number;
  mode: GameModeId;
  policy: RulePolicy;
  phase: 'setup' | 'playing' | 'finished';
  turnNumber: number;
  direction: Direction;
  currentPlayerId: PlayerId;
  turnPhase: TurnPhase;
  deck: CardInstance[];
  discardPile: CardInstance[];
  baseCard: BaseCardState;
  challenge: ChallengeState | null;
  players: PlayerState[];
  turnState: TurnTransientState;
  stack: ResolutionFrame[];
  pendingPrompt: PendingPrompt | null;
  pendingContinuation: PendingContinuation | null;
  /**
   * Win checks deferred while a 决战/挑战 is still active. Drained by `resumeTurnFlow`
   * once the challenge resolves so response cards do not end the match early.
   */
  pendingWinChecks?: Array<{
    candidatePlayerId: PlayerId;
    lastPlayedCard?: CardInstance;
    lastTrickCanceled?: boolean;
  }>;
  logs: GameLogEntry[];
  winner: WinnerInfo | null;
  nextEventSeq: number;
  nextPromptSeq: number;
  nextLogSeq: number;
}

export interface EffectMatcher {
  kind: 'skill' | 'card' | 'tag' | 'event' | 'state' | 'any';
  value: string;
}

export type InteractionRelation =
  | 'immune'
  | 'cancel'
  | 'substitute_play'
  | 'convert_as'
  | 'redirect_turn'
  | 'chain_trigger'
  | 'override_priority';

export interface InteractionRule {
  id: string;
  source: EffectMatcher;
  target: EffectMatcher;
  relation: InteractionRelation;
  matchMode?: 'effective' | 'base';
  priority: number;
  enabled: boolean;
  enabledByPolicy?: keyof RulePolicy;
  note: string;
}

export interface CardViewModifier {
  id: string;
  sourceId: string;
  layer: 'L1_COLOR_AND_TAGS' | 'L2_AS_CARD';
  priority: number;
  /** Optional interaction-rule gate: the modifier is skipped while the rule is disabled. */
  interactionRuleId?: string;
  appliesTo: (state: EngineState, ownerId: PlayerId, view: EffectiveCardView) => boolean;
  transform: (state: EngineState, ownerId: PlayerId, view: EffectiveCardView) => EffectiveCardView;
}

export interface PlayMatchContext {
  playerId: PlayerId;
  view: EffectiveCardView;
  isChallenge: boolean;
  isNanman: boolean;
  requiredColor?: MonoColor;
}

export interface PlayRuleModifier {
  id: string;
  sourceId: string;
  layer: 'L3_PLAY_MATCHING' | 'L4_LIMITS';
  priority: number;
  /** Optional interaction-rule gate: the modifier is skipped while the rule is disabled. */
  interactionRuleId?: string;
  canPlayCard?: (state: EngineState, ctx: PlayMatchContext, currentAllowed: boolean) => boolean;
  getStartingHandSize?: (state: EngineState, playerId: PlayerId, current: number) => number;
  getMaxHandSize?: (state: EngineState, playerId: PlayerId, current: number | null) => number | null;
  canPlayAfterDraw?: (state: EngineState, playerId: PlayerId, current: boolean) => boolean;
  getExtraPlayAllowance?: (state: EngineState, playerId: PlayerId, current: number) => number;
  getWushuangThreshold?: (state: EngineState, playerId: PlayerId, current: number) => number;
}

export interface EngineHelpers {
  nextRandom: () => number;
  randomInt: (maxExclusive: number) => number;
  shuffle: <T>(items: T[]) => T[];
  getPlayer: (playerId: PlayerId) => PlayerState;
  getActivePlayers: () => PlayerState[];
  getNextPlayerId: (fromPlayerId: PlayerId, steps?: number) => PlayerId;
  queryCardView: (playerId: PlayerId, card: CardInstance) => EffectiveCardView;
  canPlayCard: (playerId: PlayerId, card: CardInstance) => boolean;
  queryInteraction: (source: EffectMatcher, target: EffectMatcher, relation?: InteractionRelation) => InteractionRule | null;
  isRuleEnabled: (ruleId: string) => boolean;
  getRulePriority: (ruleId: string, fallback: number) => number;
  pushEvent: (event: DistributiveOmit<GameEvent, 'id'>) => string;
  suspendForPrompt: (
    prompt: DistributiveOmit<PendingPrompt, 'id'>,
    handlerKey: string,
    meta?: Record<string, unknown>,
    frameId?: string,
  ) => void;
  addLog: (entry: Omit<GameLogEntry, 'seq' | 'timestamp'>) => void;
  drawRawCards: (count: number) => CardInstance[];
  discardCard: (card: CardInstance) => void;
  setBaseCard: (card: CardInstance, effectiveColor: MonoColor | null, matchContent?: boolean, sourcePlayerId?: PlayerId) => void;
  hasActiveSkill: (playerId: PlayerId, skillId: SkillId) => boolean;
  markLimitedSkillUsed: (playerId: PlayerId, skillId: SkillId) => void;
  /** Unified [无双] threshold query (rule modifiers included); defaults to 1 when omitted. */
  getWushuangThreshold?: (playerId: PlayerId) => number;
}

export interface EventHook {
  id: string;
  sourceId: string;
  phase: ResolutionPhase;
  eventTypes: Array<GameEvent['type']>;
  priority: number;
  when: (state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) => boolean;
  run: (state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) => void;
}

export interface ContinuationHandler {
  key: string;
  handle: (
    state: EngineState,
    action: ClientAction,
    continuation: PendingContinuation,
    frame: ResolutionFrame | undefined,
    helpers: EngineHelpers,
  ) => void;
}

export interface CardPlugin {
  slug: string;
  nameCn: string;
  kind: 'basic' | 'trick';
  isWild: boolean;
  defaultTags: CardTag[];
  /** Custom extra legality beyond color/content matching */
  canPlay?: (state: EngineState, playerId: PlayerId, view: EffectiveCardView, helpers: EngineHelpers) => boolean;
  /** Called during PLAY_CARD APPLY phase to apply card effect or push RESOLVE_TRICK */
  onPlay: (state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) => void;
  /** Called during RESOLVE_TRICK APPLY phase if this card is a trick */
  onResolveTrick?: (state: EngineState, frame: ResolutionFrame, helpers: EngineHelpers) => void;
  modifiers?: CardViewModifier[];
  ruleModifiers?: PlayRuleModifier[];
  hooks?: EventHook[];
  continuations?: ContinuationHandler[];
}

export interface ActiveSkillDeclaration {
  skillId: SkillId;
  name: string;
  desc: string;
  isLimited?: boolean;
  canActivate: (state: EngineState, playerId: PlayerId, helpers: EngineHelpers) => boolean;
  onActivate: (state: EngineState, action: Extract<ClientAction, { type: 'ACTIVATE_SKILL' }>, helpers: EngineHelpers) => void;
}

export interface SkillPlugin {
  id: SkillId;
  generalSlug: string;
  name: string;
  type: 'normal' | 'limited' | 'locked';
  desc: string;
  cardModifiers?: CardViewModifier[];
  ruleModifiers?: PlayRuleModifier[];
  hooks?: EventHook[];
  activeSkill?: ActiveSkillDeclaration;
  continuations?: ContinuationHandler[];
  /** Optional AI scoring hint so new skills immediately cooperate with bots */
  aiHint?: {
    preferActivateWhen?: (state: EngineState, playerId: PlayerId) => number;
  };
}

export interface GeneralPlugin {
  info: GeneralInfo;
  skills: SkillPlugin[];
  interactions?: InteractionRule[];
}

export interface ModePlugin {
  id: GameModeId;
  nameCn: string;
  description: string;
  minPlayers: number;
  maxPlayers: number;
  setupMatch: (state: EngineState, helpers: EngineHelpers) => void;
  hooks?: EventHook[];
  continuations?: ContinuationHandler[];
}

export interface RulePack {
  id: string;
  version: string;
  nameCn: string;
  defaultPolicy: RulePolicy;
  cards: CardPlugin[];
  generals: GeneralPlugin[];
  modes: ModePlugin[];
  interactions: InteractionRule[];
  globalHooks?: EventHook[];
  globalContinuations?: ContinuationHandler[];
  /** Optional raw card catalog builder for 108-card deck instantiation */
  buildDeck?: () => CardInstance[];
}

export interface RulePackOverlay {
  overlayId: string;
  nameCn: string;
  policyOverrides?: Partial<RulePolicy>;
  interactionOverrides?: Array<
    Pick<InteractionRule, 'id'> & Partial<Omit<InteractionRule, 'id'>>
  >;
  extraInteractions?: InteractionRule[];
  disabledSkillIds?: SkillId[];
  disabledCardSlugs?: string[];
}

export interface DispatchResult {
  ok: boolean;
  error?: string;
  state: EngineState;
  newLogs: GameLogEntry[];
}

export interface MatchInitOptions {
  matchId: string;
  seed: number;
  mode: GameModeId;
  policy?: Partial<RulePolicy>;
  overlay?: RulePackOverlay;
  players: Array<{
    id: PlayerId;
    name: string;
    isBot?: boolean;
    generalSlug?: string;
  }>;
  /** Optional custom deck override for deterministic tests & Sandbox */
  customDeck?: CardInstance[];
  /** Optional forced starting player */
  startingPlayerId?: PlayerId;
  /** Optional skip auto-dealing for Sandbox custom scenarios */
  skipInitialDeal?: boolean;
}

export interface EngineRegistry {
  packIds: string[];
  policy: RulePolicy;
  cards: Map<string, CardPlugin>;
  generals: Map<string, GeneralPlugin>;
  skills: Map<SkillId, SkillPlugin>;
  modes: Map<GameModeId, ModePlugin>;
  interactions: Map<string, InteractionRule>;
  cardModifiers: CardViewModifier[];
  ruleModifiers: PlayRuleModifier[];
  hooks: EventHook[];
  continuations: Map<string, ContinuationHandler>;
  buildDeck: () => CardInstance[];
}
