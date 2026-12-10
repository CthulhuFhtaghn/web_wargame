// Transport: foot battalions ride in transports (APCs). See docs/unit-design.md, "Transport".
// - A passenger orders "embark" into a friendly transport in its own hex or next to it, or "disembark" into the
//   transport's hex or one next to it. Both happen at the end of the turn, after fire.
// - A transport carries passengers whose transportSize adds up to at most its transportCapacity.
// - Standing order of the transport: take only units of its own force, or any friendly unit.
// - Passengers move with the transport, take no stacking slot and can't see or shoot. They can be shot at: the transport's
//   defence, armor and cover protect them (rules.ts shellOf); the damage goes to the passenger.
// - If the transport is destroyed, its passengers lose BAIL_OUT_LOSS of their HP and are put down in its hex.
import { hexDistance, hexKey, type Hex } from './hex.ts';
import type { GameMap, Order, Unit } from './types.ts';
import { friendlyCounts, stanceOf, stackLimit, stepCost, unitType } from './rules.ts';

export const isAboard = (u: Unit) => !!u.carriedBy;
/** Units on the map itself (not riding in a transport). */
export const onField = (units: Unit[]) => units.filter((u) => !u.carriedBy);

export const transportCapacity = (u: Unit) => unitType(u).transportCapacity ?? 0;
export const transportSize = (u: Unit) => unitType(u).transportSize ?? 0;
export const isTransport = (u: Unit) => transportCapacity(u) > 0;
export const canRide = (u: Unit) => transportSize(u) > 0;

export const passengersOf = (units: Unit[], transport: Unit) => units.filter((u) => u.carriedBy === transport.id && u.hp > 0);
export const freeCapacity = (units: Unit[], transport: Unit) =>
  transportCapacity(transport) - passengersOf(units, transport).reduce((sum, p) => sum + transportSize(p), 0);

/** Does the transport's standing order let this unit board it? ("own" = the same force.) */
export const acceptsPassenger = (transport: Unit, passenger: Unit) =>
  transport.side === passenger.side && (stanceOf(transport).passengers === 'any' || transport.owner === passenger.owner);

/** Where a unit will stand at the end of the movement phase if its move order works out. */
export const plannedPos = (u: Unit, orders?: Record<string, Order>): Hex => {
  const o = orders?.[u.id];
  return o?.kind === 'move' && o.path.length ? o.path[o.path.length - 1] : u.pos;
};

/**
 * Why `p` can't board `t` (null if it can). The transport must be in p's hex or next to it, now or where its
 * current move order takes it (`orders`: own side's orders, if known).
 */
export const whyCantEmbark = (map: GameMap, units: Unit[], p: Unit, t: Unit, orders?: Record<string, Order>): string | null => {
  if (p.carriedBy) return 'Already aboard a transport';
  if (!canRide(p)) return "This unit can't ride in a transport";
  if (!isTransport(t) || t.hp <= 0 || t.carriedBy || t.side !== p.side) return 'Not a transport';
  if (!acceptsPassenger(t, p)) return 'This transport takes only units of its own force';
  if (freeCapacity(units, t) < transportSize(p)) return 'The transport is full';
  const near = (h: Hex) => hexDistance(p.pos, h) === 0 || (hexDistance(p.pos, h) === 1 && Number.isFinite(stepCost(map, p, p.pos, h)));
  if (!near(t.pos) && !near(plannedPos(t, orders))) return 'The transport must be in the same or an adjacent hex';
  return null;
};

/** Why passenger `p` can't get out into `to` (null if it can). `to`: the transport's hex or a hex next to it (now or where it is going). */
export const whyCantDisembark = (map: GameMap, units: Unit[], p: Unit, to: Hex, orders?: Record<string, Order>): string | null => {
  const t = units.find((u) => u.id === p.carriedBy);
  if (!t) return 'Not aboard a transport';
  const from = [t.pos, plannedPos(t, orders)].find((h) => hexDistance(h, to) <= 1);
  if (!from) return 'Unload into the transport\'s hex or one next to it';
  return whyCantLand(map, units, p, from, to);
};

/** Can passenger `p` step from its transport's hex `from` into `to`: terrain, river, enemies, stacking. */
export const whyCantLand = (map: GameMap, units: Unit[], p: Unit, from: Hex, to: Hex): string | null => {
  if (hexDistance(from, to) === 1 && !Number.isFinite(stepCost(map, p, from, to))) return "This unit can't enter that hex";
  if (hexDistance(from, to) === 0 && stackLimit(map, to) === 0) return "This unit can't enter that hex";
  const field = units.filter((u) => u.hp > 0 && !u.carriedBy);
  if (field.some((u) => u.side !== p.side && hexKey(u.pos) === hexKey(to))) return 'Enemy in that hex';
  if ((friendlyCounts(field, p.side).get(hexKey(to)) ?? 0) >= stackLimit(map, to)) return 'That hex is full';
  return null;
};
