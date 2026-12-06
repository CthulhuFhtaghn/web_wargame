// Messages between client and server (JSON over WebSocket).
import type { GameView, Order, Stance, TurnEvent, Unit } from './types.ts';
import type { ScenarioFile } from './scenarioFile.ts';

export type ClientMessage =
  /** token: remembered by the client so a reconnecting player gets the same slot back. */
  | { t: 'join'; token: string; name: string }
  | { t: 'order'; unitId: string; order: Order | null }
  | { t: 'stance'; unitId: string; stance: Stance }
  | { t: 'ready'; ready: boolean }
  /** Take a free force (one player = one force), or null to step out and watch. */
  | { t: 'takeForce'; force: string | null }
  /** Start again; with a scenario, on that map (the server validates it). */
  | { t: 'restart'; scenario?: ScenarioFile };

export interface SlotStatus {
  id: string;
  name: string;
  /** Name of the connected player, or null if nobody holds the slot. */
  player: string | null;
  ready: boolean;
}

/** One resolved turn as a side saw it: enough for the client to replay it and keep unit histories. */
export interface TurnRecord {
  turn: number;
  /** Units as they stood at the start of the turn (own units, visible enemies, enemies that show up in events). */
  start: Unit[];
  events: TurnEvent[];
}

export type ServerMessage =
  | { t: 'welcome'; slot: string | null }
  | { t: 'state'; view: GameView; slots: SlotStatus[]; history: TurnRecord[] }
  | { t: 'error'; message: string };

/** A player commands their own slot's units, plus units of slots nobody has taken (so solo play works). */
export const canCommand = (unit: { side: string; owner: string | null }, mySlot: string | null, slots: SlotStatus[]): boolean => {
  if (!mySlot || unit.side !== 'players' || !unit.owner) return false;
  if (unit.owner === mySlot) return true;
  return !slots.find((s) => s.id === unit.owner)?.player;
};
