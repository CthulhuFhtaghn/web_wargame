import { edgeKey, hexDistance, hexKey, neighbors, type Hex } from './hex.ts';
import {
  DEFEND_BONUS, MOVE_COST, RANGE_PENALTY_PER_HEX, RIVER_ASSAULT_PENALTY, RIVER_CROSSING_COST, STACK_LIMIT, TERRAIN_COVER, UNIT_TYPES, WEAPONS,
  type Ability, type Side, type UnitType, type WeaponProfile,
} from './data.ts';
import type { GameMap, Order, Unit } from './types.ts';

export const unitType = (u: Unit): UnitType => {
  const t = UNIT_TYPES[u.type];
  if (!t) throw new Error(`Unknown unit type ${u.type}`);
  return t;
};

export const hasAbility = (u: Unit, a: Ability) => unitType(u).abilities.includes(a);

export const enemySide = (s: Side): Side => (s === 'players' ? 'monsters' : 'players');

/** Weapon counts shrink with health: round(max * hp / maxHp). */
export const currentWeapons = (u: Unit): { weapon: WeaponProfile; count: number; max: number }[] => {
  const t = unitType(u);
  return t.weapons.map(({ weapon, count }) => ({
    weapon: WEAPONS[weapon],
    max: count,
    count: u.hp <= 0 ? 0 : Math.round((count * u.hp) / t.hp),
  }));
};

export const maxWeaponRange = (u: Unit): number =>
  Math.max(0, ...currentWeapons(u).filter((w) => w.count > 0).map((w) => w.weapon.maxRange));

export const weaponsInRange = (u: Unit, distance: number) =>
  currentWeapons(u).filter((w) => w.count > 0 && distance >= w.weapon.minRange && distance <= w.weapon.maxRange);

export const terrainAt = (map: GameMap, h: Hex) => map.tiles[hexKey(h)];

export const onMap = (map: GameMap, h: Hex) => map.tiles[hexKey(h)] !== undefined;

// ---------- Visibility ----------

/** Hexes seen by a side: within vision range of any of its units. No line of sight yet. */
export const visibleHexes = (map: GameMap, units: Unit[], side: Side): Set<string> => {
  const seen = new Set<string>();
  const own = units.filter((u) => u.side === side && u.hp > 0);
  for (const key of Object.keys(map.tiles)) {
    const [q, r] = key.split(',').map(Number);
    if (own.some((u) => hexDistance(u.pos, { q, r }) <= unitType(u).vision)) seen.add(key);
  }
  return seen;
};

// ---------- Movement ----------

/** Hexes adjacent to at least one (known) enemy unit: the enemy zone of control. */
export const zocHexes = (units: Unit[], side: Side): Set<string> => {
  const zoc = new Set<string>();
  for (const e of units) {
    if (e.side === side || e.hp <= 0) continue;
    for (const n of neighbors(e.pos)) zoc.add(hexKey(n));
  }
  return zoc;
};

/** Number of living units of `side` in each hex. */
export const friendlyCounts = (units: Unit[], side: Side): Map<string, number> => {
  const m = new Map<string, number>();
  for (const u of units) if (u.side === side && u.hp > 0) m.set(hexKey(u.pos), (m.get(hexKey(u.pos)) ?? 0) + 1);
  return m;
};

export const stackLimit = (map: GameMap, h: Hex): number => STACK_LIMIT[terrainAt(map, h)] ?? 0;

/** True if moving or shooting between these adjacent hexes crosses a river without a bridge. */
export const crossesRiver = (map: GameMap, a: Hex, b: Hex): boolean => {
  const e = edgeKey(a, b);
  return map.rivers.includes(e) && !map.bridges.includes(e);
};

/** MP to step from `from` into the adjacent hex `to` (Infinity if impossible). */
export const stepCost = (map: GameMap, unit: Unit, from: Hex, to: Hex): number => {
  const terrain = terrainAt(map, to);
  if (!terrain) return Infinity;
  let cost = MOVE_COST[terrain][unitType(unit).moveType];
  if (crossesRiver(map, from, to)) {
    if (hasAbility(unit, 'cantCrossRivers')) return Infinity;
    cost += RIVER_CROSSING_COST;
  }
  return cost;
};

export interface Reachable {
  /** hexKey -> MP spent to get there */
  cost: Map<string, number>;
  /** hexKey -> previous hexKey on the cheapest path */
  prev: Map<string, string>;
}

/**
 * Dijkstra over movement costs. Rules:
 * - can't enter water or hexes held by enemies;
 * - friends may share a hex up to STACK_LIMIT for its terrain; a full hex blocks movement;
 * - entering an enemy ZOC hex ends movement;
 * - moving from one ZOC hex directly into another is forbidden (Disengage ignores ZOC when leaving).
 * `units` is what the mover's side knows about; the server re-checks during execution.
 */
export const reachableHexes = (map: GameMap, units: Unit[], mover: Unit): Reachable => {
  const t = unitType(mover);
  const zoc = zocHexes(units, mover.side);
  const others = units.filter((u) => u.hp > 0 && u.id !== mover.id);
  const enemyHexes = new Set(others.filter((u) => u.side !== mover.side).map((u) => hexKey(u.pos)));
  const friends = friendlyCounts(others, mover.side);
  const disengage = hasAbility(mover, 'disengage');
  const startKey = hexKey(mover.pos);
  const cost = new Map<string, number>([[startKey, 0]]);
  const prev = new Map<string, string>();
  const queue: { h: Hex; c: number }[] = [{ h: mover.pos, c: 0 }];

  while (queue.length) {
    queue.sort((a, b) => a.c - b.c);
    const { h, c } = queue.shift()!;
    const k = hexKey(h);
    if (c > (cost.get(k) ?? Infinity)) continue;
    const inZoc = zoc.has(k);
    // Entering ZOC stops the unit (but the start hex may be in ZOC).
    if (inZoc && k !== startKey) continue;
    for (const n of neighbors(h)) {
      const terrain = terrainAt(map, n);
      if (!terrain) continue;
      const nk = hexKey(n);
      if (enemyHexes.has(nk)) continue;
      // A hex already holding the stacking limit of friends can be neither entered nor crossed.
      if ((friends.get(nk) ?? 0) >= STACK_LIMIT[terrain]) continue;
      if (inZoc && zoc.has(nk) && !disengage) continue;
      const nc = c + stepCost(map, mover, h, n);
      if (nc > t.mp || nc >= (cost.get(nk) ?? Infinity)) continue;
      cost.set(nk, nc);
      prev.set(nk, k);
      queue.push({ h: n, c: nc });
    }
  }
  cost.delete(startKey);
  return { cost, prev };
};

export const pathTo = (r: Reachable, target: Hex): Hex[] | null => {
  let k = hexKey(target);
  if (!r.cost.has(k)) return null;
  const path: Hex[] = [];
  while (r.prev.has(k)) {
    const [q, rr] = k.split(',').map(Number);
    path.unshift({ q, r: rr });
    k = r.prev.get(k)!;
  }
  return path;
};

// ---------- Combat math ----------

export interface ShotContext {
  distance: number;
  targetTerrainCover: number;
  targetDefending: boolean;
  /** Shooter is adjacent to the target across an unbridged river. */
  acrossRiver?: boolean;
}

export const shotContext = (map: GameMap, attacker: Unit, target: Unit, targetDefending: boolean): ShotContext => {
  const distance = hexDistance(attacker.pos, target.pos);
  return {
    distance,
    targetTerrainCover: TERRAIN_COVER[terrainAt(map, target.pos)],
    targetDefending,
    // Only close-range fire (adjacent hexes) suffers from the river; ranged fire does not.
    acrossRiver: distance === 1 && crossesRiver(map, attacker.pos, target.pos),
  };
};

export const hitChance = (w: WeaponProfile, target: Unit, ctx: ShotContext): number => {
  const resistance =
    unitType(target).defence +
    ctx.targetTerrainCover +
    (ctx.targetDefending ? DEFEND_BONUS : 0) +
    RANGE_PENALTY_PER_HEX * Math.max(0, ctx.distance - 1) +
    (ctx.acrossRiver ? RIVER_ASSAULT_PENALTY : 0);
  return w.accuracy / (w.accuracy + resistance);
};

/** Chance (0..1) that armor ignores a hit. */
export const saveChance = (w: WeaponProfile, target: Unit): number =>
  Math.max(0, unitType(target).armor - w.penetration) / 100;

export const damagePerHit = (w: WeaponProfile, target: Unit): number => Math.min(w.damage, unitType(target).damageCap);

/** Expected HP the attacker removes from the target in one turn (used for UI previews and the AI). */
export const expectedDamage = (attacker: Unit, target: Unit, map: GameMap, targetDefending: boolean): number => {
  const distance = hexDistance(attacker.pos, target.pos);
  const ctx = shotContext(map, attacker, target, targetDefending);
  return weaponsInRange(attacker, distance).reduce(
    (sum, { weapon, count }) => sum + count * hitChance(weapon, target, ctx) * (1 - saveChance(weapon, target)) * damagePerHit(weapon, target),
    0,
  );
};

// ---------- Order validation ----------

export type OrderCheck = { ok: true; order: Order } | { ok: false; error: string };

/**
 * Validates an order against what the issuing side can see (`knownUnits`).
 * The same function runs on the client (to show legal orders) and on the server (authoritative check).
 * For moves only the destination matters: the path is replaced by the canonical cheapest path.
 */
export const validateOrder = (map: GameMap, knownUnits: Unit[], visible: Set<string>, unit: Unit, order: Order): OrderCheck => {
  if (unit.hp <= 0) return { ok: false, error: 'Unit is destroyed' };
  switch (order.kind) {
    case 'move': {
      const dest = order.path[order.path.length - 1];
      if (!dest) return { ok: false, error: 'Empty path' };
      const path = pathTo(reachableHexes(map, knownUnits, unit), dest);
      if (!path) return { ok: false, error: 'Hex is out of reach' };
      return { ok: true, order: { kind: 'move', path } };
    }
    case 'attack': {
      const target = knownUnits.find((u) => u.id === order.targetId);
      if (!target || target.side === unit.side || target.hp <= 0) return { ok: false, error: 'No such target' };
      if (!visible.has(hexKey(target.pos))) return { ok: false, error: 'Target is not visible' };
      if (weaponsInRange(unit, hexDistance(unit.pos, target.pos)).length === 0) return { ok: false, error: 'Target is out of range' };
      return { ok: true, order: { kind: 'attack', targetId: target.id } };
    }
    default:
      return { ok: false, error: 'Unknown order' };
  }
};
