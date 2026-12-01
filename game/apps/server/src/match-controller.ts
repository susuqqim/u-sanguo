import type {
  ClientAction,
  GameLogEntry,
  GameModeId,
  MaskedStateView,
  PlayerId,
  RoomConfig,
  ServerToClientMessage,
} from '@u3k/protocol';
import { chooseBotAction, type BotDifficulty } from '@u3k/ai';
import type { EngineRegistry, EngineState, RulePackOverlay } from '@u3k/engine';
import {
  composeRulePacks,
  createMatchState,
  dispatchAction,
  projectStateForPlayer,
} from '@u3k/engine';
import { BASE_U3K_RULE_PACK } from '@u3k/rules-pack';

export const DEFAULT_BOT_DELAY_MS = 400;

/** Safety valve: the automation loop must never spin forever on a stuck match. */
const MAX_AUTO_ACTIONS = 4000;

/** How many failed bot dispatches we tolerate before pausing automation. */
const MAX_CONSECUTIVE_AUTO_FAILURES = 12;

export interface MatchPlayerInit {
  id: PlayerId;
  name: string;
  isBot: boolean;
  connected: boolean;
  generalSlug?: string;
}

export interface MatchControllerOptions {
  roomId: string;
  config: RoomConfig;
  /** Seats in seat order (room seats sorted by seatIndex). */
  players: MatchPlayerInit[];
  /** Deterministic seed; generated when omitted (also recorded in the replay). */
  seed?: number;
  /** Delay before every automated bot action. Tests pass 0–10ms. */
  botDelayMs?: number;
  botDifficulty?: BotDifficulty;
  /** Overrides `config.turnTimeoutSec` when provided. */
  turnTimeoutSec?: number;
  /** Delivers one protocol message to one player connection. */
  send: (playerId: PlayerId, message: ServerToClientMessage) => void;
  /** Called once when the match reaches a winner / finished phase. */
  onFinished?: (state: EngineState) => void;
  now?: () => number;
  random?: () => number;
}

export type ReplayActor = 'human' | 'bot' | 'timeout';

export interface ReplayActionEntry {
  seq: number;
  playerId: PlayerId;
  actor: ReplayActor;
  action: ClientAction;
  at: number;
}

export interface MatchReplay {
  roomId: string;
  matchId: string;
  seed: number;
  mode: GameModeId;
  createdAt: number;
  players: Array<Pick<MatchPlayerInit, 'id' | 'name' | 'isBot'>>;
  actions: ReplayActionEntry[];
}

export interface HumanActionOutcome {
  ok: boolean;
  error?: string;
}

/** Internal seat bookkeeping; mirrors the room seat for connection/automation rules. */
interface SeatState {
  id: PlayerId;
  name: string;
  isBot: boolean;
  connected: boolean;
}

function actionSignature(action: ClientAction): string {
  return JSON.stringify(action);
}

function normalizeSeed(seed: number | undefined, random: () => number): number {
  if (seed !== undefined && Number.isFinite(seed)) return Math.floor(seed) >>> 0;
  return Math.floor(random() * 0x1_0000_0000) >>> 0;
}

/**
 * Parse the optional `/sandbox` RulePack overlay. Invalid JSON is a configuration
 * error and must surface to the caller (the match is never started half-configured).
 */
export function parseRulePackOverlay(customOverlayJson?: string): RulePackOverlay | undefined {
  if (customOverlayJson === undefined) return undefined;
  const trimmed = customOverlayJson.trim();
  if (trimmed.length === 0) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`customOverlayJson 不是合法 JSON：${message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('customOverlayJson 必须是一个 JSON 对象');
  }
  return parsed as RulePackOverlay;
}

/**
 * Authoritative per-match controller.
 *
 * Ownership rules:
 * - Exactly one `EngineState` lives here; clients only ever see
 *   `projectStateForPlayer(state, viewerId)` (own hand only, hidden identities masked).
 * - Human actions arrive through `dispatchHumanAction`; the engine validates them.
 * - AI / disconnected seats are driven through `chooseBotAction` on their own masked
 *   view, so the bot can never read hidden information either.
 * - Every state advance re-broadcasts the masked projection to online humans.
 */
export class MatchController {
  readonly roomId: string;
  readonly matchId: string;
  readonly seed: number;
  readonly replay: MatchReplay;

  private readonly registry: EngineRegistry;
  private readonly options: MatchControllerOptions;
  private readonly seats = new Map<PlayerId, SeatState>();
  private readonly seatOrder: PlayerId[];
  private readonly botDelayMs: number;
  private readonly botDifficulty: BotDifficulty;
  private readonly turnTimeoutMs: number;
  private readonly now: () => number;
  private readonly blockedActions = new Set<string>();

  private state: EngineState;
  private botTimer?: ReturnType<typeof setTimeout>;
  private promptTimer?: ReturnType<typeof setTimeout>;
  private timedOutPromptId?: string;
  private autoActionCount = 0;
  private consecutiveAutoFailures = 0;
  private finishedNotified = false;
  private stopped = false;

  constructor(options: MatchControllerOptions) {
    if (options.players.length === 0) {
      throw new Error('MatchController requires at least one player');
    }
    const seen = new Set<PlayerId>();
    for (const player of options.players) {
      if (seen.has(player.id)) throw new Error(`Duplicate match player id: ${player.id}`);
      seen.add(player.id);
    }

    this.options = options;
    this.roomId = options.roomId;
    this.matchId = `match_${options.roomId}`;
    this.now = options.now ?? Date.now;
    const random = options.random ?? Math.random;
    this.seed = normalizeSeed(options.seed, random);
    this.botDelayMs = Math.max(
      0,
      Math.min(
        Number.isFinite(options.botDelayMs ?? DEFAULT_BOT_DELAY_MS)
          ? (options.botDelayMs ?? DEFAULT_BOT_DELAY_MS)
          : DEFAULT_BOT_DELAY_MS,
        60_000,
      ),
    );
    this.botDifficulty = options.botDifficulty ?? 'normal';

    const timeoutSec = options.turnTimeoutSec ?? options.config.turnTimeoutSec;
    this.turnTimeoutMs =
      typeof timeoutSec === 'number' && Number.isFinite(timeoutSec) && timeoutSec > 0
        ? Math.floor(timeoutSec * 1000)
        : 0;

    for (const player of options.players) {
      this.seats.set(player.id, {
        id: player.id,
        name: player.name,
        isBot: player.isBot,
        connected: player.connected,
      });
    }
    this.seatOrder = options.players.map((player) => player.id);

    const overlay = parseRulePackOverlay(options.config.customOverlayJson);
    this.registry = composeRulePacks([BASE_U3K_RULE_PACK], {
      policyOverrides: options.config.policy,
      ...(overlay === undefined ? {} : { overlay }),
    });

    this.state = createMatchState(this.registry, {
      matchId: this.matchId,
      seed: this.seed,
      mode: options.config.mode,
      players: options.players.map((player) => ({
        id: player.id,
        name: player.name,
        isBot: player.isBot,
        ...(player.generalSlug === undefined ? {} : { generalSlug: player.generalSlug }),
      })),
      startingPlayerId: options.players[0]!.id,
    });

    this.replay = {
      roomId: options.roomId,
      matchId: this.matchId,
      seed: this.seed,
      mode: options.config.mode,
      createdAt: this.now(),
      players: options.players.map((player) => ({
        id: player.id,
        name: player.name,
        isBot: player.isBot,
      })),
      actions: [],
    };
  }

  /** Begin broadcasting + automation. Safe to call once after construction. */
  start(): void {
    if (this.stopped) return;
    this.broadcastState();
    this.afterStateAdvance();
  }

  getState(): EngineState {
    return this.state;
  }

  getBotDelayMs(): number {
    return this.botDelayMs;
  }

  isFinished(): boolean {
    return this.state.phase === 'finished' || this.state.winner !== null;
  }

  /** Send the current masked projection to a single player (e.g. game:request_sync). */
  syncPlayer(playerId: PlayerId): boolean {
    const seat = this.seats.get(playerId);
    if (!seat || seat.isBot || this.stopped) return false;
    const view = projectStateForPlayer(this.state, playerId);
    this.safeSend(playerId, { type: 'game:state_sync', state: view });
    return true;
  }

  /**
   * Mirror a room-seat connection change into the engine state. A disconnected human
   * seat is immediately taken over by the bot heuristic; a reconnecting human reclaims it.
   */
  setPlayerConnected(playerId: PlayerId, connected: boolean): void {
    const seat = this.seats.get(playerId);
    if (!seat || this.stopped) return;
    seat.connected = connected;
    const enginePlayer = this.state.players.find((player) => player.id === playerId);
    if (enginePlayer) enginePlayer.connected = connected;

    this.broadcastState();
    if (connected) this.syncPlayer(playerId);
    this.afterStateAdvance();
  }

  /**
   * Apply one human action. The `playerId` is authoritative (taken from the socket
   * binding, never trusted from the action payload); the engine re-validates legality.
   */
  dispatchHumanAction(playerId: PlayerId, action: ClientAction): HumanActionOutcome {
    if (this.stopped) return { ok: false, error: '对局已关闭' };
    if (this.isFinished()) return { ok: false, error: '对局已结束' };

    const seat = this.seats.get(playerId);
    if (!seat) return { ok: false, error: '你不在该对局中' };
    if (seat.isBot) return { ok: false, error: 'AI 席位不能手动操作' };

    const normalized = { ...action, playerId } as ClientAction;
    const result = dispatchAction(this.state, this.registry, normalized);
    if (!result.ok) {
      return { ok: false, error: result.error ?? '无效操作' };
    }

    this.state = result.state;
    this.recordAction(normalized, 'human', playerId);
    this.broadcastState(result.newLogs);
    this.afterStateAdvance();
    return { ok: true };
  }

  /** Structured in-memory replay (deep-cloned so callers cannot mutate history). */
  getReplay(): MatchReplay {
    return structuredClone(this.replay);
  }

  /** JSONL export: one match header line followed by one line per action. */
  getReplayJsonl(): string {
    const lines: string[] = [
      JSON.stringify({
        type: 'match',
        roomId: this.replay.roomId,
        matchId: this.replay.matchId,
        seed: this.replay.seed,
        mode: this.replay.mode,
        createdAt: this.replay.createdAt,
        players: this.replay.players,
        winner: this.state.winner,
      }),
    ];
    for (const entry of this.replay.actions) {
      lines.push(JSON.stringify({ type: 'action', ...entry }));
    }
    return `${lines.join('\n')}\n`;
  }

  /** Stop all timers. Idempotent; the final state stays available for replay/sync. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
  }

  // -------------------------------------------------------------------------
  // Broadcast
  // -------------------------------------------------------------------------

  private broadcastState(newLogs: GameLogEntry[] = []): void {
    for (const playerId of this.seatOrder) {
      const seat = this.seats.get(playerId);
      if (!seat || seat.isBot) continue;
      const enginePlayer = this.state.players.find((player) => player.id === playerId);
      if (!enginePlayer || !enginePlayer.connected) continue;

      const view: MaskedStateView = projectStateForPlayer(this.state, playerId);
      this.safeSend(playerId, { type: 'game:state_sync', state: view });

      if (newLogs.length > 0) {
        this.safeSend(playerId, {
          type: 'game:event_delta',
          logs: newLogs.map((entry) => ({ ...entry })),
        });
      }
    }
  }

  private safeSend(playerId: PlayerId, message: ServerToClientMessage): void {
    try {
      this.options.send(playerId, message);
    } catch {
      // A dead socket must never take the authoritative match down.
    }
  }

  private afterStateAdvance(): void {
    if (this.stopped) return;
    if (this.isFinished()) {
      this.notifyFinished();
      return;
    }
    this.syncPromptTimeout();
    this.pumpAutomation();
  }

  private notifyFinished(): void {
    if (this.finishedNotified) return;
    this.finishedNotified = true;
    this.clearTimers();
    this.options.onFinished?.(this.state);
  }

  private clearTimers(): void {
    if (this.botTimer !== undefined) {
      clearTimeout(this.botTimer);
      this.botTimer = undefined;
    }
    if (this.promptTimer !== undefined) {
      clearTimeout(this.promptTimer);
      this.promptTimer = undefined;
    }
  }

  // -------------------------------------------------------------------------
  // Turn timeout takeover
  // -------------------------------------------------------------------------

  private syncPromptTimeout(): void {
    if (this.promptTimer !== undefined) {
      clearTimeout(this.promptTimer);
      this.promptTimer = undefined;
    }
    if (this.stopped || this.isFinished() || this.turnTimeoutMs === 0) return;

    const prompt = this.state.pendingPrompt;
    if (!prompt) {
      this.timedOutPromptId = undefined;
      return;
    }
    if (this.timedOutPromptId !== undefined && this.timedOutPromptId !== prompt.id) {
      this.timedOutPromptId = undefined;
    }

    const seat = this.seats.get(prompt.playerId);
    if (!seat || seat.isBot || !seat.connected) return;
    if (this.timedOutPromptId === prompt.id) return;

    const promptId = prompt.id;
    this.promptTimer = setTimeout(() => {
      this.promptTimer = undefined;
      if (this.stopped) return;
      if (this.isFinished()) return;
      if (this.state.pendingPrompt?.id !== promptId) return;
      this.timedOutPromptId = promptId;
      this.pumpAutomation();
    }, this.turnTimeoutMs);
  }

  private isTimedOut(playerId: PlayerId): boolean {
    const prompt = this.state.pendingPrompt;
    return (
      prompt !== null &&
      prompt.id === this.timedOutPromptId &&
      prompt.playerId === playerId
    );
  }

  private isAutomated(playerId: PlayerId): boolean {
    const seat = this.seats.get(playerId);
    if (!seat) return false;
    return seat.isBot || !seat.connected || this.isTimedOut(playerId);
  }

  // -------------------------------------------------------------------------
  // Bot automation
  // -------------------------------------------------------------------------

  private pumpAutomation(): void {
    if (this.stopped || this.botTimer !== undefined) return;
    if (this.isFinished()) return;
    const action = this.pickAutomatedAction();
    if (!action) return;

    this.botTimer = setTimeout(() => {
      this.botTimer = undefined;
      this.runAutomatedAction();
    }, this.botDelayMs);
  }

  /**
   * Decide the next automated action from masked views only. `chooseBotAction`
   * checks out-of-turn 无双 actions first, then the seat's own pending prompt, so the
   * same call covers both "AI answer its prompt" and "AI interrupts out of turn".
   */
  private pickAutomatedAction(): ClientAction | null {
    if (this.stopped || this.isFinished()) return null;

    const prompt = this.state.pendingPrompt;
    if (prompt && this.isAutomated(prompt.playerId)) {
      const view = projectStateForPlayer(this.state, prompt.playerId, { recentLogLimit: 0 });
      const action = chooseBotAction(view, prompt.playerId, this.botDifficulty);
      if (action && !this.blockedActions.has(actionSignature(action))) return action;
    }

    for (const playerId of this.seatOrder) {
      if (!this.isAutomated(playerId)) continue;
      const view = projectStateForPlayer(this.state, playerId, { recentLogLimit: 0 });
      const action = chooseBotAction(view, playerId, this.botDifficulty);
      if (action && !this.blockedActions.has(actionSignature(action))) return action;
    }

    return null;
  }

  private runAutomatedAction(): void {
    if (this.stopped || this.isFinished()) {
      return;
    }
    if (this.autoActionCount >= MAX_AUTO_ACTIONS) {
      // Never let a pathological state burn the event loop forever.
      return;
    }

    const action = this.pickAutomatedAction();
    if (!action) return;

    this.autoActionCount += 1;
    const actor: ReplayActor = this.isTimedOut(action.playerId) ? 'timeout' : 'bot';
    const result = dispatchAction(this.state, this.registry, action);
    if (!result.ok) {
      this.blockedActions.add(actionSignature(action));
      this.consecutiveAutoFailures += 1;
      if (this.consecutiveAutoFailures < MAX_CONSECUTIVE_AUTO_FAILURES) {
        this.pumpAutomation();
      }
      return;
    }

    this.consecutiveAutoFailures = 0;
    this.state = result.state;
    this.recordAction(action, actor, action.playerId);
    this.broadcastState(result.newLogs);
    this.afterStateAdvance();
  }

  private recordAction(action: ClientAction, actor: ReplayActor, playerId: PlayerId): void {
    this.replay.actions.push({
      seq: this.replay.actions.length + 1,
      playerId,
      actor,
      action: structuredClone(action),
      at: this.now(),
    });
  }
}
