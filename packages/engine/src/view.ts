import { hexKey } from './hex.ts';
import type { Side } from './data.ts';
import { visibleHexes } from './rules.ts';
import type { GameState, GameView, Shell, TurnEvent, Unit } from './types.ts';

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
  const mentioned = new Set(visible.flatMap((e) =>
    'unitId' in e ? [e.unitId]
      : e.type === 'bombard' ? [e.attackerId, ...e.shells.flatMap((s) => (s.targetId ? [s.targetId] : []))]
      : 'attackerId' in e ? [e.attackerId, e.targetId] : []));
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
  /** Shells a side may know the result of: its own volley on hexes it saw, and any shell falling on its own units. */
  const shellKnown = (e: Extract<TurnEvent, { type: 'bombard' }>, s: Shell) =>
    !!s.targetId && (sideOf.get(s.targetId) === side || (sideOf.get(e.attackerId) === side && !!s.seen) || known.has(s.targetId));
  return events.flatMap((e): TurnEvent[] => {
    if (e.type !== 'bombard') return keep(e) ? [e] : [];
    // Area Fire: the firing side always sees where its shells fell, but learns what they hit only in hexes it saw.
    // The side under fire sees the shells that fell on its units.
    const own = sideOf.get(e.attackerId) === side;
    const shells = e.shells
      .filter((s) => own || shellKnown(e, s))
      .map((s): Shell => (shellKnown(e, s) ? s : { at: s.at, scattered: s.scattered, damage: 0, seen: own && !!s.seen }));
    if (!shells.length) return [];
    return [{ ...e, shells, damage: shells.reduce((sum, s) => sum + s.damage, 0) }];
  });

  function keep(e: Exclude<TurnEvent, { type: 'bombard' }>): boolean {
    switch (e.type) {
      case 'move':
      case 'moveBlocked':
      case 'advance':
      case 'retreat':
      case 'heal':
      case 'embark':
      case 'disembark':
      case 'bailOut':
      case 'passengerHit':
      case 'transportFailed':
        return known.has(e.unitId);
      // Key point control is public.
      case 'capture':
        return true;
      case 'destroyed':
        return sideOf.get(e.unitId) === side || known.has(e.unitId) ||
          events.some((x) => (x.type === 'attack' && x.targetId === e.unitId && sideOf.get(x.attackerId) === side) ||
            (x.type === 'bombard' && x.shells.some((s) => s.targetId === e.unitId && shellKnown(x, s))));
      case 'attack':
      case 'attackFailed':
        return sideOf.get(e.attackerId) === side || sideOf.get(e.targetId) === side;
    }
  }
};
