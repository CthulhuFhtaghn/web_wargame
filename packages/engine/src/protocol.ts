// Messages between client and server (JSON over WebSocket).
import type { GameView, Order, TurnEvent } from './types.ts';

export type ClientMessage =
  /** token: remembered by the client so a reconnecting player gets the same slot back. */
  | { t: 'join'; token: string; name: string }
  | { t: 'order'; unitId: string; order: Order | null }
  | { t: 'ready'; ready: boolean }
  | { t: 'restart' };

export interface SlotStatus {
  id: string;
  name: string;
  /** Name of the connected player, or null if nobody holds the slot. */
  player: string | null;
  ready: boolean;
}

export type ServerMessage =
  | { t: 'welcome'; slot: string | null }
  | { t: 'state'; view: GameView; slots: SlotStatus[]; lastTurn: TurnEvent[] | null }
  | { t: 'error'; message: string };

/** A player commands their own slot's units, plus units of slots nobody has taken (so solo play works). */
export const canCommand = (unit: { side: string; owner: string | null }, mySlot: string | null, slots: SlotStatus[]): boolean => {
  if (!mySlot || unit.side !== 'players' || !unit.owner) return false;
  if (unit.owner === mySlot) return true;
  return !slots.find((s) => s.id === unit.owner)?.player;
};
