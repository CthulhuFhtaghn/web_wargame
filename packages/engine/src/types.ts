import type { Hex } from './hex.ts';
import type { Overlay, Side, Terrain } from './data.ts';
import type { KeyPointKind } from './keyPoints.ts';

export type Order =
  /** path excludes the start hex. stopOnContact: halt as soon as a new enemy comes into this unit's sight. */
  | { kind: 'move'; path: Hex[]; stopOnContact?: boolean }
  /** assault: close combat on an adjacent hex; the attacker advances into it if it is cleared. */
  | { kind: 'attack'; targetId: string; assault?: boolean }
  /** Area Fire (heavy artillery): shell a hex, seen or not. Each shell may scatter into a neighbouring hex. */
  | { kind: 'bombard'; hex: Hex }
  /** Board a transport in the same or an adjacent hex at the end of the turn (see transport.ts). */
  | { kind: 'embark'; transportId: string }
  /** A passenger leaves its transport at the end of the turn, into `to`: the transport's hex or one next to it. */
  | { kind: 'disembark'; to: Hex };
// No order = defence (+DEFEND_BONUS to resistance).

export interface Unit {
  id: string;
  type: string;
  side: Side;
  /** Player slot that controls this unit (null for AI units). */
  owner: string | null;
  pos: Hex;
  hp: number;
  /** Standing orders, kept from turn to turn (not part of the turn order). Hidden from the enemy. */
  stance?: Stance;
  /** Deploy: turns this unit still has to stand still before it can fire (absent or 0 = deployed). */
  packed?: number;
  /**
   * Id of the transport this unit rides in. A passenger stands in its transport's hex, moves with it, takes no
   * stacking slot, can't see or shoot, can't be targeted (it suffers when the transport is hit), and the enemy doesn't see it.
   */
  carriedBy?: string;
}

/** Which attackers a unit fires back at: any, only light (armor < 50, soft included), only heavy, or none. */
export type ReturnFireMode = 'any' | 'light' | 'heavy' | 'never';
export interface Stance {
  returnFire: ReturnFireMode;
  /** Retreat one hex when HP falls to this percentage of max after taking losses (0 = never). */
  retreatAt: number;
  /** Transports only: which units may board it: only units of its own force, or any friendly unit. */
  passengers?: PassengerMode;
}
export type PassengerMode = 'own' | 'any';

export interface GameMap {
  width: number;
  height: number;
  /** Terrain by hexKey. */
  tiles: Record<string, Terrain>;
  /** River edges between two adjacent hexes, as edgeKey(a, b). */
  rivers: string[];
  /** Edges with a bridge over the river: crossing them costs nothing extra and has no combat penalty. */
  bridges: string[];
  /** Overlays (roads, fortifications, villages) by hexKey; hexes without any are left out. */
  overlays: Record<string, Overlay[]>;
  /** Key points (special buildings, mission sites), at most one per hex. See keyPoints.ts. */
  keyPoints?: KeyPoint[];
}

/** A key point during a battle (axial hex). Its control changes as sides capture it. */
export interface KeyPoint {
  id: string;
  kind: KeyPointKind;
  name: string;
  hex: Hex;
  /** Shown in the key point panel instead of the kind's default text. */
  description?: string;
  /** Picture for the panel: a data:image URL (PNG, JPEG, WebP or GIF). Without it the kind's drawing is shown. */
  image?: string;
  /** Who holds it now (null = nobody yet). */
  control: Side | null;
}

export interface PlayerSlot {
  id: string;
  name: string;
}

export type ObjectiveStatus = 'pending' | 'met' | 'failed';

/** A scenario objective during a battle (axial hexes), with its current status. See victory.ts. */
export type BattleObjective = { name?: string; status: ObjectiveStatus } & (
  | { kind: 'destroyAll' }
  | { kind: 'hold'; hexes: Hex[]; count: number; atEnd: boolean }
  | { kind: 'protect'; hexes: Hex[] }
  | { kind: 'survive'; minUnits?: number; minHpPercent?: number }
  /** The players control key points (all of them, or `count`) by their ids. */
  | { kind: 'capture'; keyPoints: string[]; count: number; atEnd: boolean }
);

export interface BattleVictory {
  /** Number of turns; when they are played without a win, the players lose. */
  turnLimit?: number;
  /** The players win when all are met. */
  objectives: BattleObjective[];
  /** Players' total HP at the start, for "survive" with minHpPercent. */
  startHp: number;
  /** Why the battle ended, shown on the result banner. */
  reason?: string;
}

export interface GameState {
  /** Scenario name, shown as the battle title. */
  name: string;
  turn: number;
  status: 'orders' | 'won' | 'lost';
  map: GameMap;
  victory: BattleVictory;
  units: Unit[];
  slots: PlayerSlot[];
  /** Orders for the current turn, by unit id. */
  orders: Record<string, Order>;
  rngState: number;
}

export type TurnEvent =
  | { type: 'move'; unitId: string; from: Hex; path: Hex[] }
  | { type: 'moveBlocked'; unitId: string; at: Hex; reason: 'occupied' | 'full' | 'zoc' | 'contact' }
  | { type: 'attack'; attackerId: string; targetId: string; returnFire: boolean; assault?: boolean; shots: number; hits: number; saved: number; damage: number; rerolled?: number }
  | { type: 'advance'; unitId: string; from: Hex; to: Hex }
  | { type: 'retreat'; unitId: string; from: Hex; to: Hex }
  | { type: 'attackFailed'; attackerId: string; targetId: string; reason: 'outOfRange' | 'notVisible' | 'noLineOfSight' | 'targetGone' }
  | { type: 'destroyed'; unitId: string }
  /** A key point changed hands at the end of the turn. */
  | { type: 'capture'; keyPointId: string; side: Side; from: Side | null }
  /** A unit got HP back in a key point that heals (field hospital). */
  | { type: 'heal'; unitId: string; amount: number; keyPointId: string }
  | { type: 'bombard'; attackerId: string; aim: Hex; shells: Shell[]; damage: number }
  | { type: 'embark'; unitId: string; transportId: string; from: Hex; to: Hex }
  | { type: 'disembark'; unitId: string; transportId: string; from: Hex; to: Hex }
  /** The transport took damage: its passenger suffers part of it (data.ts PASSENGER_DAMAGE_SHARE). */
  | { type: 'passengerHit'; unitId: string; transportId: string; damage: number }
  /** The transport was destroyed: its surviving passenger is put down in the hex. */
  | { type: 'bailOut'; unitId: string; transportId: string; at: Hex }
  | { type: 'transportFailed'; unitId: string; transportId: string; reason: TransportFailReason };
export type TransportFailReason = 'tooFar' | 'full' | 'notAllowed' | 'transportGone' | 'blocked';

/**
 * One shell of an Area Fire volley. `at`: where it landed (the aimed hex, or a neighbour if it scattered).
 * targetId: the unit in that hex it fell on (any side: scattered shells can hit friends), with the hit roll.
 * seen: the firing side saw that hex during the fire phase (otherwise its player only learns where the shell fell).
 */
export interface Shell {
  at: Hex;
  scattered: boolean;
  targetId?: string;
  hit?: boolean;
  saved?: boolean;
  damage: number;
  seen?: boolean;
}

/** What one player is allowed to see. */
export interface GameView {
  name: string;
  turn: number;
  status: GameState['status'];
  side: Side;
  map: GameMap;
  /** Objectives are public: both sides know what the battle is about. */
  victory: BattleVictory;
  /** Own side units plus enemy units currently in sight. */
  units: Unit[];
  /** Hex keys currently visible to the side. */
  visible: string[];
  /** Orders of own side units only. */
  orders: Record<string, Order>;
  slots: PlayerSlot[];
}
