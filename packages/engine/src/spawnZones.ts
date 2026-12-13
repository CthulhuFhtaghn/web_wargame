// Random monster groups and spawn zones. A scenario may list monster groups that are not on the map
// and zones (sets of hexes) where they may appear. At battle start every group takes a random zone that
// no other group took and spreads its units evenly over it. The battle only gets the resulting monsters:
// group names and zones never reach the players.
import { STACK_LIMIT, UNIT_TYPES, type Side, type Terrain } from './data.ts';
import { hexDistance, offsetToAxial } from './hex.ts';
import type { Rng } from './rng.ts';
// Values from scenarioFile.ts are used inside functions only (the two modules import each other).
import { TERRAIN_CHARS, type Cell, type MonsterGroup, type ScenarioFile, type ScenarioUnit, type SpawnZone } from './scenarioFile.ts';

/** Most units of one type in a group (a safety cap, not a game rule). */
export const MAX_GROUP_COUNT = 99;

const key = (c: Cell) => `${c[0]},${c[1]}`;
const dist = (a: Cell, b: Cell) => hexDistance(offsetToAxial(a[0], a[1]), offsetToAxial(b[0], b[1]));

export const groupSize = (g: MonsterGroup) => g.units.reduce((n, u) => n + u.count, 0);

/** Units already in each hex from the file's fixed lists. */
const occupancy = (s: ScenarioFile) => {
  const occ = new Map<string, { side: Side; count: number }>();
  const add = (side: Side) => (u: ScenarioUnit) => {
    const o = occ.get(key(u.at));
    occ.set(key(u.at), { side, count: (o?.count ?? 0) + 1 });
  };
  s.forces.forEach((f) => f.units.forEach(add('players')));
  s.monsters.forEach(add('monsters'));
  return occ;
};

/** How many more monsters fit in a hex: none where players stand, else the stack limit minus monsters there. */
const roomIn = (terrain: Terrain, here: { side: Side; count: number } | undefined) =>
  here?.side === 'players' ? 0 : Math.max(0, STACK_LIMIT[terrain] - (here?.count ?? 0));

/** Room for monsters in each hex of a zone. */
export const zoneRoom = (s: ScenarioFile, zone: SpawnZone): number[] => {
  const occ = occupancy(s);
  return zone.hexes.map((c) => roomIn(terrainAtCell(s, c), occ.get(key(c))));
};

const terrainAtCell = (s: ScenarioFile, [col, row]: Cell): Terrain => TERRAIN_CHARS[s.map.terrain[row]?.[col]] ?? 'water';

const pick = <T>(list: T[], rng: Rng): T => list[Math.floor(rng.next() * list.length)];
const shuffle = <T>(list: T[], rng: Rng): T[] => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * Spread `n` units over the hexes (each with its room): every hex gets units in turn, so loads differ by at most one,
 * and when only some hexes get one more, they are chosen far apart from each other (one unit: the hex nearest the middle).
 * Returns a hex for every unit, or null if they don't fit.
 */
export const spreadOver = (hexes: Cell[], room: number[], n: number, rng: Rng): Cell[] | null => {
  if (room.reduce((a, b) => a + b, 0) < n) return null;
  const load = hexes.map(() => 0);
  const out: Cell[] = [];
  let left = n;
  while (left > 0) {
    const open = hexes.map((_, i) => i).filter((i) => load[i] < room[i]);
    let chosen: number[];
    if (left >= open.length) chosen = open;
    else if (left === 1) {
      const spread = (i: number) => hexes.reduce((sum, h) => sum + dist(hexes[i], h), 0);
      const best = Math.min(...open.map(spread));
      chosen = [pick(open.filter((i) => spread(i) === best), rng)];
    } else {
      chosen = [pick(open, rng)];
      while (chosen.length < left) {
        const rest = open.filter((i) => !chosen.includes(i));
        const gap = (i: number) => Math.min(...chosen.map((j) => dist(hexes[i], hexes[j])));
        const best = Math.max(...rest.map(gap));
        chosen.push(pick(rest.filter((i) => gap(i) === best), rng));
      }
    }
    for (const i of chosen) { load[i]++; out.push(hexes[i]); }
    left -= chosen.length;
  }
  return out;
};

/**
 * Roll the random groups for a battle: zones are shuffled, group i takes zone i.
 * The scenario must be valid (validateScenario checks that every zone has room for every group).
 */
export const rollSpawns = (s: ScenarioFile, rng: Rng): ScenarioUnit[] => {
  const groups = s.monsterGroups ?? [];
  if (!groups.length) return [];
  const zones = shuffle(s.spawnZones ?? [], rng);
  const out: ScenarioUnit[] = [];
  groups.forEach((g, i) => {
    const zone = zones[i];
    if (!zone) return;
    const types = shuffle(g.units.flatMap((u) => Array<string>(u.count).fill(u.type)), rng);
    const cells = spreadOver(zone.hexes, zoneRoom(s, zone), types.length, rng);
    if (!cells) return;
    types.forEach((type, j) => out.push({ type, at: [cells[j][0], cells[j][1]] }));
  });
  return out;
};

// ---------- Validation (called from validateScenario) ----------

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (x: unknown): x is number => Number.isInteger(x);
const ID = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Check monsterGroups and spawnZones of an untrusted file. `occupants` holds the fixed units already checked.
 * Pushes errors and returns the number of monsters in all groups.
 */
export const validateSpawns = (
  json: Record<string, unknown>,
  dims: { width: number; height: number },
  terrainAt: (c: Cell) => Terrain,
  occupants: Map<string, { side: Side; count: number }>,
  errors: string[],
): number => {
  let total = 0;
  let largest: { name: string; size: number } | null = null;
  const groups = json.monsterGroups;
  let groupCount = 0;
  if (groups !== undefined) {
    if (!Array.isArray(groups)) errors.push('monsterGroups must be a list');
    else {
      const ids = new Set<string>();
      groupCount = groups.length;
      groups.forEach((g, i) => {
        if (!isObj(g)) return errors.push(`Monster group ${i + 1} must be an object`);
        const label = typeof g.name === 'string' && g.name ? `Monster group "${g.name}"` : `Monster group ${i + 1}`;
        if (typeof g.id !== 'string' || !ID.test(g.id)) errors.push(`${label}: id must be 1-32 letters, digits, - or _`);
        else if (ids.has(g.id)) errors.push(`${label}: id "${g.id}" is used twice`);
        else ids.add(g.id);
        if (typeof g.name !== 'string' || !g.name.trim()) errors.push(`${label}: name is required`);
        if (!Array.isArray(g.units) || g.units.length === 0) return errors.push(`${label} has no units`);
        let size = 0;
        for (const u of g.units) {
          if (!isObj(u)) { errors.push(`${label}: unit must be an object`); continue; }
          const type = UNIT_TYPES[u.type as string];
          if (!type) { errors.push(`${label}: unknown unit type "${String(u.type)}"`); continue; }
          if (type.side !== 'monsters') { errors.push(`${label}: ${type.name} is not a monster`); continue; }
          if (!isInt(u.count) || u.count < 1 || u.count > MAX_GROUP_COUNT) { errors.push(`${label}: ${type.name} count must be 1..${MAX_GROUP_COUNT}`); continue; }
          size += u.count;
        }
        total += size;
        if (!largest || size > largest.size) largest = { name: typeof g.name === 'string' ? g.name : `${i + 1}`, size };
      });
    }
  }

  const zones = json.spawnZones;
  let zoneCount = 0;
  if (zones !== undefined) {
    if (!Array.isArray(zones)) errors.push('spawnZones must be a list');
    else {
      const ids = new Set<string>();
      const owner = new Map<string, string>();
      zoneCount = zones.length;
      zones.forEach((z, i) => {
        if (!isObj(z)) return errors.push(`Spawn zone ${i + 1} must be an object`);
        const label = typeof z.name === 'string' && z.name ? `Spawn zone "${z.name}"` : `Spawn zone ${i + 1}`;
        if (typeof z.id !== 'string' || !ID.test(z.id)) errors.push(`${label}: id must be 1-32 letters, digits, - or _`);
        else if (ids.has(z.id)) errors.push(`${label}: id "${z.id}" is used twice`);
        else ids.add(z.id);
        if (typeof z.name !== 'string' || !z.name.trim()) errors.push(`${label}: name is required`);
        if (!Array.isArray(z.hexes) || z.hexes.length === 0) return errors.push(`${label} has no hexes`);
        let room = 0;
        let bad = false;
        for (const c of z.hexes) {
          const ok = Array.isArray(c) && c.length === 2 && isInt(c[0]) && isInt(c[1]) && c[0] >= 0 && c[1] >= 0 && c[0] < dims.width && c[1] < dims.height;
          if (!ok) { errors.push(`${label}: hex ${JSON.stringify(c)} is off the map`); bad = true; continue; }
          const cell = c as Cell;
          const t = terrainAt(cell);
          if (STACK_LIMIT[t] === 0) { errors.push(`${label}: hex ${cell.join(',')} is ${t}`); bad = true; continue; }
          const k = key(cell);
          if (owner.has(k)) { errors.push(owner.get(k) === label ? `${label}: hex ${k} is listed twice` : `Hex ${k} is in two spawn zones`); bad = true; continue; }
          owner.set(k, label);
          room += roomIn(t, occupants.get(k));
        }
        const big = largest as { name: string; size: number } | null;
        if (!bad && big && room < big.size) errors.push(`${label} has room for ${room} monsters, but group "${big.name}" has ${big.size}`);
      });
    }
  }
  if (groupCount > zoneCount) errors.push(`${groupCount} monster groups need at least ${groupCount} spawn zones (there ${zoneCount === 1 ? 'is' : 'are'} ${zoneCount})`);
  return total;
};
