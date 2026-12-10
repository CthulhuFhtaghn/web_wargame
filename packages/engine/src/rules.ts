import { edgeKey, hexDistance, hexKey, neighbors, type Hex } from './hex.ts';
import {
  BRIDGE_ASSAULT_PENALTY, CITY_INFANTRY_CLOSE_COMBAT_BONUS, CITY_VEHICLE_COVER, DEFEND_BONUS, HEAVY_ARMOR, MOVE_COST, OVERLAY_COVER, RANGE_PENALTY_PER_HEX,
  RIVER_ASSAULT_PENALTY, RIVER_CROSSING_COST, ROAD_MOVE_COST, STACK_LIMIT, TERRAIN_COVER, UNIT_TYPES, WEAPONS,
  type Ability, type Overlay, type Side, type UnitType, type WeaponProfile,
} from './data.ts';
import type { GameMap, Order, PassengerMode, ReturnFireMode, Stance, Unit } from './types.ts';
import { hasLineOfSight } from './los.ts';
import { whyCantDisembark, whyCantEmbark } from './transport.ts';

export const unitType = (u: Unit): UnitType => {
  const t = UNIT_TYPES[u.type];
  if (!t) throw new Error(`Unknown unit type ${u.type}`);
  return t;
};

export const hasAbility = (u: Unit, a: Ability) => unitType(u).abilities.includes(a);

// ---------- Standing orders ----------

export const DEFAULT_STANCE: Required<Stance> = { returnFire: 'any', retreatAt: 0, passengers: 'own' };
export const PASSENGER_MODES: PassengerMode[] = ['own', 'any'];
export const RETURN_FIRE_MODES: ReturnFireMode[] = ['any', 'light', 'heavy', 'never'];
export const stanceOf = (u: Unit): Required<Stance> => ({ ...DEFAULT_STANCE, ...u.stance });
/** Clean up a stance sent by a client. retreatAt is a whole percentage 0–90 in steps of 10. */
export const normalizeStance = (s: Partial<Stance> | undefined): Stance => ({
  returnFire: RETURN_FIRE_MODES.includes(s?.returnFire as ReturnFireMode) ? s!.returnFire! : 'any',
  retreatAt: Math.max(0, Math.min(90, Math.round((Number(s?.retreatAt) || 0) / 10) * 10)),
  passengers: PASSENGER_MODES.includes(s?.passengers as PassengerMode) ? s!.passengers! : 'own',
});
export const isHeavy = (u: Unit) => unitType(u).armor >= HEAVY_ARMOR;
/** Does `u`'s return-fire setting let it fire back at `attacker`? */
export const firesBackAt = (u: Unit, attacker: Unit): boolean => {
  const mode = stanceOf(u).returnFire;
  return mode === 'any' || (mode === 'light' && !isHeavy(attacker)) || (mode === 'heavy' && isHeavy(attacker));
};
/** Can `u` see `other` from where it stands (vision range and line of sight)? */
export const sees = (map: GameMap, u: Unit, other: Unit) => canSeeHex(map, u.pos, unitType(u).vision, other.pos);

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

/** Weapons that can fire at this distance. Melee weapons count only in close combat (an assault). */
export const weaponsInRange = (u: Unit, distance: number, closeCombat = false) =>
  currentWeapons(u).filter(
    (w) => w.count > 0 && distance >= w.weapon.minRange && distance <= w.weapon.maxRange && (closeCombat || !w.weapon.melee),
  );

export const hasMeleeWeapons = (u: Unit) => unitType(u).weapons.some(({ weapon }) => WEAPONS[weapon].melee);

/** Can `u` attack `target` at all: by fire, or by assault if adjacent. Nobody fights from inside a transport (but may be shot at there). */
export const canAttack = (u: Unit, target: Unit) => {
  if (u.carriedBy) return false;
  const d = hexDistance(u.pos, target.pos);
  return weaponsInRange(u, d).length > 0 || (d === 1 && !hasAbility(u, 'cantAssault') && weaponsInRange(u, d, true).length > 0);
};

/** Units with melee weapons (Crawlers, Hermit Tank) always attack by assault. */
export const mustAssault = (u: Unit) => hasMeleeWeapons(u);

export const terrainAt = (map: GameMap, h: Hex) => map.tiles[hexKey(h)];

export const onMap = (map: GameMap, h: Hex) => map.tiles[hexKey(h)] !== undefined;

/** Overlays in a hex (roads, fortifications, villages). */
export const overlaysAt = (map: GameMap, h: Hex): Overlay[] => map.overlays?.[hexKey(h)] ?? [];
export const hasOverlay = (map: GameMap, h: Hex, o: Overlay) => overlaysAt(map, h).includes(o);

export const isVehicle = (u: Unit) => unitType(u).moveType !== 'foot';

/** Cover a unit gets in its hex: terrain (vehicles in a city get CITY_VEHICLE_COVER instead) plus overlays. */
export const coverFor = (map: GameMap, u: Unit, at: Hex = u.pos): number => {
  const t = terrainAt(map, at);
  const base = t === 'city' && isVehicle(u) ? CITY_VEHICLE_COVER : TERRAIN_COVER[t] ?? 0;
  return base + overlaysAt(map, at).reduce((sum, o) => sum + OVERLAY_COVER[o], 0);
};

// ---------- Visibility ----------

/** Can a unit at `from` with this vision see hex `h`: in range and with a clear line of sight. */
export const canSeeHex = (map: GameMap, from: Hex, vision: number, h: Hex) =>
  hexDistance(from, h) <= vision && hasLineOfSight(map, from, h);

/** Hexes seen by a side: within vision range of any of its units, with a clear line of sight. Passengers see nothing. */
export const visibleHexes = (map: GameMap, units: Unit[], side: Side): Set<string> => {
  const seen = new Set<string>();
  const own = units.filter((u) => u.side === side && u.hp > 0 && !u.carriedBy);
  for (const key of Object.keys(map.tiles)) {
    const [q, r] = key.split(',').map(Number);
    if (own.some((u) => canSeeHex(map, u.pos, unitType(u).vision, { q, r }))) seen.add(key);
  }
  return seen;
};

/**
 * Can `u` shoot at `target` as far as sight goes: direct-fire units need their own line of sight;
 * Indirect Fire units (artillery, mortars) only need the target to be seen by their side (checked elsewhere).
 */
export const hasLineOfFire = (map: GameMap, u: Unit, target: Unit) =>
  hasAbility(u, 'indirectFire') || hasLineOfSight(map, u.pos, target.pos);

// ---------- Movement ----------

/** Hexes adjacent to at least one (known) enemy unit: the enemy zone of control. */
export const zocHexes = (units: Unit[], side: Side): Set<string> => {
  const zoc = new Set<string>();
  for (const e of units) {
    if (e.side === side || e.hp <= 0 || e.carriedBy) continue;
    for (const n of neighbors(e.pos)) zoc.add(hexKey(n));
  }
  return zoc;
};

/** Number of living units of `side` in each hex (passengers take no slot). */
export const friendlyCounts = (units: Unit[], side: Side): Map<string, number> => {
  const m = new Map<string, number>();
  for (const u of units) if (u.side === side && u.hp > 0 && !u.carriedBy) m.set(hexKey(u.pos), (m.get(hexKey(u.pos)) ?? 0) + 1);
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
  // Along a road (both hexes have one) the terrain doesn't matter: a road through a swamp takes vehicles across.
  let cost = hasOverlay(map, from, 'road') && hasOverlay(map, to, 'road') ? ROAD_MOVE_COST : MOVE_COST[terrain][unitType(unit).moveType];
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
  // Passengers move only with their transport.
  if (mover.carriedBy) return { cost: new Map(), prev: new Map() };
  const zoc = zocHexes(units, mover.side);
  const others = units.filter((u) => u.hp > 0 && u.id !== mover.id && !u.carriedBy);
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

/** Why `mover` can't step into the adjacent hex `to` this turn (null if it can, or `to` is not adjacent). */
export const whyCantStep = (map: GameMap, units: Unit[], mover: Unit, to: Hex): string | null => {
  if (hexDistance(mover.pos, to) !== 1 || mover.carriedBy) return null;
  const terrain = terrainAt(map, to);
  if (!terrain) return null;
  const k = hexKey(to);
  const others = units.filter((u) => u.hp > 0 && u.id !== mover.id && !u.carriedBy);
  if (others.some((u) => u.side !== mover.side && hexKey(u.pos) === k)) return null;
  const cost = stepCost(map, mover, mover.pos, to);
  if (!Number.isFinite(cost)) {
    if (crossesRiver(map, mover.pos, to) && hasAbility(mover, 'cantCrossRivers')) return 'Vehicles cross rivers only by a bridge';
    return terrain === 'swamp' && isVehicle(mover) ? 'Vehicles cross a swamp only by road' : "This unit can't enter that terrain";
  }
  if ((friendlyCounts(others, mover.side).get(k) ?? 0) >= STACK_LIMIT[terrain]) return 'That hex is full';
  const zoc = zocHexes(units, mover.side);
  if (zoc.has(hexKey(mover.pos)) && zoc.has(k) && !hasAbility(mover, 'disengage'))
    return "Can't move from one enemy zone of control straight into another";
  if (cost > unitType(mover).mp) return `Not enough MP (needs ${cost})`;
  return null;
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
  /** Assault across a river edge: full penalty without a bridge, a smaller one over a bridge. */
  riverPenalty?: number;
  /** Added to the weapon's accuracy (infantry close combat in a city). */
  accuracyBonus?: number;
}

export const riverAssaultPenalty = (map: GameMap, a: Hex, b: Hex): number => {
  const e = edgeKey(a, b);
  if (!map.rivers.includes(e)) return 0;
  return map.bridges.includes(e) ? BRIDGE_ASSAULT_PENALTY : RIVER_ASSAULT_PENALTY;
};

/**
 * `assault`: the attacker assaults (river penalty applies). `closeCombat`: an assault or fire back at one;
 * player foot units fight better at close quarters in a city.
 */
/**
 * What protects a unit from fire: itself, or for a passenger its transport (`units` must contain it).
 * A shot at a passenger uses the transport's defence, armor and cover; the damage (with the passenger's damage cap) goes to the passenger.
 */
export const shellOf = (units: Unit[], u: Unit): Unit => (u.carriedBy ? units.find((x) => x.id === u.carriedBy) ?? u : u);

export const shotContext = (map: GameMap, attacker: Unit, target: Unit, targetDefending: boolean, assault = false, closeCombat = assault): ShotContext => {
  const distance = hexDistance(attacker.pos, target.pos);
  const inCity = terrainAt(map, attacker.pos) === 'city' || terrainAt(map, target.pos) === 'city';
  const urbanFighter = closeCombat && distance === 1 && inCity && attacker.side === 'players' && !isVehicle(attacker);
  return {
    distance,
    targetTerrainCover: coverFor(map, target),
    targetDefending,
    // The river only hampers an assault across it, not fire.
    riverPenalty: assault && distance === 1 ? riverAssaultPenalty(map, attacker.pos, target.pos) : 0,
    ...(urbanFighter ? { accuracyBonus: CITY_INFANTRY_CLOSE_COMBAT_BONUS } : {}),
  };
};

export const hitChance = (w: WeaponProfile, target: Unit, ctx: ShotContext): number => {
  const resistance =
    unitType(target).defence +
    ctx.targetTerrainCover +
    (ctx.targetDefending ? DEFEND_BONUS : 0) +
    RANGE_PENALTY_PER_HEX * Math.max(0, ctx.distance - 1) +
    (ctx.riverPenalty ?? 0);
  const accuracy = w.accuracy + (ctx.accuracyBonus ?? 0);
  // Negative cover (a vehicle in a city) can't push the chance past certainty.
  return accuracy / (accuracy + Math.max(1, resistance));
};

/** Chance (0..1) that armor ignores a hit. */
export const saveChance = (w: WeaponProfile, target: Unit): number =>
  Math.max(0, unitType(target).armor - w.penetration) / 100;

export const damagePerHit = (w: WeaponProfile, target: Unit): number => Math.min(w.damage, unitType(target).damageCap);

/**
 * Expected HP the attacker removes from the target in one turn (used for UI previews and the AI).
 * In an assault melee weapons join in and every miss is rerolled once: P(hit) = 1 - (1 - p)^2.
 * `returnFire` marks fire back at an assault, where melee weapons are used too (without rerolls).
 * `shell`: for a passenger, its transport (see shellOf).
 */
export const expectedDamage = (attacker: Unit, target: Unit, map: GameMap, targetDefending: boolean, assault = false, returnFire = false, shell: Unit = target): number => {
  const distance = hexDistance(attacker.pos, target.pos);
  const ctx = shotContext(map, attacker, shell, targetDefending, assault, assault || returnFire);
  return weaponsInRange(attacker, distance, assault || returnFire).reduce((sum, { weapon, count }) => {
    const p = hitChance(weapon, shell, ctx);
    const pHit = assault ? 1 - (1 - p) ** 2 : p;
    return sum + count * pHit * (1 - saveChance(weapon, shell)) * damagePerHit(weapon, target);
  }, 0);
};

// ---------- Order validation ----------

export type OrderCheck = { ok: true; order: Order } | { ok: false; error: string };

/**
 * Validates an order against what the issuing side can see (`knownUnits`).
 * The same function runs on the client (to show legal orders) and on the server (authoritative check).
 * For moves only the destination matters: the path is replaced by the canonical cheapest path.
 * `orders`: the side's current orders, so a passenger may board or leave a transport where its move order takes it.
 */
export const validateOrder = (map: GameMap, knownUnits: Unit[], visible: Set<string>, unit: Unit, order: Order, orders?: Record<string, Order>): OrderCheck => {
  if (unit.hp <= 0) return { ok: false, error: 'Unit is destroyed' };
  if (unit.carriedBy && order.kind !== 'disembark') return { ok: false, error: 'A passenger can only unload' };
  switch (order.kind) {
    case 'embark': {
      const t = knownUnits.find((u) => u.id === order.transportId);
      if (!t) return { ok: false, error: 'No such transport' };
      const why = whyCantEmbark(map, knownUnits, unit, t, orders);
      return why ? { ok: false, error: why } : { ok: true, order: { kind: 'embark', transportId: t.id } };
    }
    case 'disembark': {
      const to = order.to && Number.isFinite(order.to.q) && Number.isFinite(order.to.r) ? { q: order.to.q, r: order.to.r } : null;
      if (!to) return { ok: false, error: 'Bad hex' };
      const why = whyCantDisembark(map, knownUnits, unit, to, orders);
      return why ? { ok: false, error: why } : { ok: true, order: { kind: 'disembark', to } };
    }
    case 'move': {
      const dest = order.path[order.path.length - 1];
      if (!dest) return { ok: false, error: 'Empty path' };
      const path = pathTo(reachableHexes(map, knownUnits, unit), dest);
      if (!path) return { ok: false, error: 'Hex is out of reach' };
      return { ok: true, order: order.stopOnContact ? { kind: 'move', path, stopOnContact: true } : { kind: 'move', path } };
    }
    case 'attack': {
      const target = knownUnits.find((u) => u.id === order.targetId);
      if (!target || target.side === unit.side || target.hp <= 0) return { ok: false, error: 'No such target' };
      if (!visible.has(hexKey(target.pos))) return { ok: false, error: 'Target is not visible' };
      if (!hasLineOfFire(map, unit, target)) return { ok: false, error: 'No line of sight to the target' };
      const d = hexDistance(unit.pos, target.pos);
      const assault = !!order.assault || mustAssault(unit);
      if (assault && hasAbility(unit, 'cantAssault')) return { ok: false, error: "This unit can't assault" };
      if (assault && d !== 1) return { ok: false, error: 'Assault needs an adjacent target' };
      if (weaponsInRange(unit, d, assault).length === 0) return { ok: false, error: 'Target is out of range' };
      return { ok: true, order: assault ? { kind: 'attack', targetId: target.id, assault: true } : { kind: 'attack', targetId: target.id } };
    }
    default:
      return { ok: false, error: 'Unknown order' };
  }
};
