import { hexKey } from './hex.ts';
import type { Side } from './data.ts';
import { visibleHexes } from './rules.ts';
import type { GameState, GameView, TurnEvent } from './types.ts';

/** Fog of war: the server sends each player only what their side can see. */
export const viewFor = (state: GameState, side: Side): GameView => {
  const visible = visibleHexes(state.map, state.units, side);
  const units = state.units.filter((u) => u.side === side || visible.has(hexKey(u.pos)));
  const orders = Object.fromEntries(
    Object.entries(state.orders).filter(([id]) => state.units.find((u) => u.id === id)?.side === side),
  );
  return { turn: state.turn, status: state.status, side, map: state.map, units, visible: [...visible], orders, slots: state.slots };
};

/** Keep only turn events a side may know about: those involving its own units or units it can see now. */
export const eventsFor = (events: TurnEvent[], state: GameState, side: Side, before: GameState): TurnEvent[] => {
  const view = viewFor(state, side);
  const known = new Set(view.units.map((u) => u.id));
  for (const u of before.units) if (u.side === side) known.add(u.id);
  const sideOf = new Map(before.units.map((u) => [u.id, u.side]));
  return events.filter((e) => {
    switch (e.type) {
      case 'move':
      case 'moveBlocked':
        return known.has(e.unitId);
      case 'destroyed':
        return sideOf.get(e.unitId) === side || known.has(e.unitId) || events.some((x) => x.type === 'attack' && x.targetId === e.unitId && sideOf.get(x.attackerId) === side);
      case 'attack':
      case 'attackFailed':
        return sideOf.get(e.attackerId) === side || sideOf.get(e.targetId) === side;
    }
  });
};
