import type { Hex } from './hex.ts';
import type { Side, Terrain } from './data.ts';

export type Order =
  | { kind: 'move'; path: Hex[] } // path excludes the start hex
  /** assault: close combat on an adjacent hex; the attacker advances into it if it is cleared. */
  | { kind: 'attack'; targetId: string; assault?: boolean };
// No order = defence (+DEFEND_BONUS to resistance).

export interface Unit {
  id: string;
  type: string;
  side: Side;
  /** Player slot that controls this unit (null for AI units). */
  owner: string | null;
  pos: Hex;
  hp: number;
}

export interface GameMap {
  width: number;
  height: number;
  /** Terrain by hexKey. */
  tiles: Record<string, Terrain>;
  /** River edges between two adjacent hexes, as edgeKey(a, b). */
  rivers: string[];
  /** Edges with a bridge over the river: crossing them costs nothing extra and has no combat penalty. */
  bridges: string[];
}

export interface PlayerSlot {
  id: string;
  name: string;
}

export interface GameState {
  turn: number;
  status: 'orders' | 'won' | 'lost';
  map: GameMap;
  units: Unit[];
  slots: PlayerSlot[];
  /** Orders for the current turn, by unit id. */
  orders: Record<string, Order>;
  rngState: number;
}

export type TurnEvent =
  | { type: 'move'; unitId: string; from: Hex; path: Hex[] }
  | { type: 'moveBlocked'; unitId: string; at: Hex; reason: 'occupied' | 'full' | 'zoc' }
  | { type: 'attack'; attackerId: string; targetId: string; returnFire: boolean; assault?: boolean; shots: number; hits: number; saved: number; damage: number; rerolled?: number }
  | { type: 'advance'; unitId: string; from: Hex; to: Hex }
  | { type: 'attackFailed'; attackerId: string; targetId: string; reason: 'outOfRange' | 'notVisible' | 'targetGone' }
  | { type: 'destroyed'; unitId: string };

/** What one player is allowed to see. */
export interface GameView {
  turn: number;
  status: GameState['status'];
  side: Side;
  map: GameMap;
  /** Own side units plus enemy units currently in sight. */
  units: Unit[];
  /** Hex keys currently visible to the side. */
  visible: string[];
  /** Orders of own side units only. */
  orders: Record<string, Order>;
  slots: PlayerSlot[];
}
