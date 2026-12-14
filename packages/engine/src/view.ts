import { hexKey } from './hex.ts';
import type { Side } from './data.ts';
import { visibleHexes } from './rules.ts';
import type { GameState, GameView, TurnEvent, Unit } from './types.ts';

/** Enemy standing orders are secret. */
const publicUnit = (u: Unit, side: Side): Unit => {
  if (u.side === side || !u.stance) return u;
  const { stance: _hidden, ...rest } = u;
  return rest;
};
import type { TurnRecord } from './protocol.ts';

/** Fog of war: the server sends each player only what their side can see. */
export const viewFor = (state: GameState, side: Side): GameView => {
  const visible = visibleHexes(state.map, state.units, side);
  // Enemy passengers are hidden inside their transports.
  const units = state.units.filter((u) => u.side === side || (!u.carriedBy && visible.has(hexKey(u.pos)))).map((u) => publicUnit(u, side));
  const orders = Object.fromEntries(
    Object.entries(state.orders).filter(([id]) => state.units.find((u) => u.id === id)?.side === side),
  );
  return { name: state.name, turn: state.turn, status: state.status, side, map: state.map, victory: state.victory, units, visible: [...visible], orders, slots: state.slots };
};

/** Build the record of a resolved turn for one side. */
export const turnRecordFor = (events: TurnEvent[], before: GameState, after: GameState, side: Side): TurnRecord => {
  const visible = eventsFor(events, after, side, before);
  const mentioned = new Set(visible.flatMap((e) => ('unitId' in e ? [e.unitId] : [e.attackerId, e.targetId])));
  const seenBefore = new Set(viewFor(before, side).units.map((u) => u.id));
  const start = before.units.filter((u) => seenBefore.has(u.id) || mentioned.has(u.id)).map((u) => publicUnit(u, side));
  return { turn: before.turn, start: structuredClone(start), events: visible };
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
      case 'advance':
      case 'retreat':
      case 'embark':
      case 'disembark':
      case 'bailOut':
      case 'passengerHit':
      case 'transportFailed':
        return known.has(e.unitId);
      case 'destroyed':
        return sideOf.get(e.unitId) === side || known.has(e.unitId) || events.some((x) => x.type === 'attack' && x.targetId === e.unitId && sideOf.get(x.attackerId) === side);
      case 'attack':
      case 'attackFailed':
        return sideOf.get(e.attackerId) === side || sideOf.get(e.targetId) === side;
    }
  });
};
