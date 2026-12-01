import type { ClientAction } from './actions.js';
import type { GameLogEntry, MaskedStateView } from './state-view.js';
import type { GameModeId, GeneralSlug, PlayerId, RulePolicy } from './types.js';

export interface RoomSeat {
  seatIndex: number;
  playerId: PlayerId;
  name: string;
  isBot: boolean;
  isHost: boolean;
  connected: boolean;
  ready: boolean;
  selectedGeneral?: GeneralSlug;
  offeredGenerals?: GeneralSlug[];
}

export interface RoomConfig {
  mode: GameModeId;
  maxPlayers: number;
  policy: RulePolicy;
  turnTimeoutSec: number;
  /** Optional JSON RulePack overlay loaded from /sandbox */
  customOverlayJson?: string;
}

export interface RoomSnapshot {
  roomId: string;
  code: string;
  status: 'lobby' | 'selecting_general' | 'playing' | 'finished';
  config: RoomConfig;
  seats: RoomSeat[];
  createdAt: number;
}

export type ClientToServerMessage =
  | { type: 'room:create'; playerName: string; config?: Partial<RoomConfig> }
  | { type: 'room:join'; code: string; playerName: string; reconnectToken?: string }
  | { type: 'room:leave' }
  | { type: 'room:config_update'; config: Partial<RoomConfig> }
  | { type: 'room:add_bot'; botName?: string }
  | { type: 'room:remove_bot'; playerId: PlayerId }
  | { type: 'room:set_ready'; ready: boolean }
  | { type: 'room:start_select_general' }
  | { type: 'room:select_general'; generalSlug: GeneralSlug }
  | { type: 'game:action'; action: ClientAction }
  | { type: 'game:request_sync' }
  | { type: 'ping'; ts: number };

export type ServerToClientMessage =
  | { type: 'room:joined'; room: RoomSnapshot; selfPlayerId: PlayerId; reconnectToken: string }
  | { type: 'room:updated'; room: RoomSnapshot }
  | { type: 'room:error'; code: string; message: string }
  | { type: 'game:state_sync'; state: MaskedStateView }
  | { type: 'game:event_delta'; logs: GameLogEntry[] }
  | { type: 'game:action_rejected'; reason: string }
  | { type: 'pong'; ts: number };
