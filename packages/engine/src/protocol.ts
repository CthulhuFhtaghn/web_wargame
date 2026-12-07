// Messages between client and server (JSON over WebSocket).
import type { GameView, Order, Stance, TurnEvent, Unit } from './types.ts';
import type { ScenarioFile } from './scenarioFile.ts';

export type ClientMessage =
  /** token: remembered by the client so a reconnecting player gets the same slot back. */
  | { t: 'join'; token: string; name: string }
  | { t: 'order'; unitId: string; order: Order | null }
  | { t: 'stance'; unitId: string; stance: Stance }
  | { t: 'ready'; ready: boolean }
  /** Take a free force (take: true) or give one of yours back (take: false). A player may hold several, see lobby.ts. */
  | { t: 'takeForce'; force: string; take: boolean }
  /** Start again; with a scenario, on that map (the server validates it). */
  | { t: 'restart'; scenario?: ScenarioFile };

export interface SlotStatus {
  id: string;
  name: string;
  /** Name of the connected player, or null if nobody holds the slot. */
  player: string | null;
  /** The holder has ended orders for this turn. */
  ready: boolean;
}

/** One resolved turn as a side saw it: enough for the client to replay it and keep unit histories. */
export interface TurnRecord {
  turn: number;
  /** Units as they stood at the start of the turn (own units, visible enemies, enemies that show up in events). */
  start: Unit[];
  events: TurnEvent[];
}

/** lobby: players pick forces, no orders yet; the battle starts when every force is taken. */
export type RoomPhase = 'lobby' | 'battle';

export type ServerMessage =
  /** myForces: forces this player holds (none = spectator). forceLimit: max forces per player, null = no limit. */
  | { t: 'state'; phase: RoomPhase; view: GameView; slots: SlotStatus[]; myForces: string[]; forceLimit: number | null; history: TurnRecord[] }
  | { t: 'error'; message: string };

/** A player commands their own forces' units, plus units of forces nobody holds now (a player left mid-battle). */
export const canCommand = (unit: { side: string; owner: string | null }, myForces: string[], slots: SlotStatus[]): boolean => {
  if (!myForces.length || unit.side !== 'players' || !unit.owner) return false;
  if (myForces.includes(unit.owner)) return true;
  return !slots.find((s) => s.id === unit.owner)?.player;
};
