// Scenario files: a map, player forces, monsters and objectives in one JSON document (*.wgmap.json).
// See docs/map-editor-plan.md. Files use offset [col, row] coordinates; the engine works in axial.
import { axialToOffset, edgeKey, hexKey, offsetToAxial, parseHexKey, type Hex } from './hex.ts';
import { OVERLAYS, STACK_LIMIT, UNIT_TYPES, type Overlay, type Side, type Terrain } from './data.ts';
import { normalizeStance } from './rules.ts';
import { freeCapacity, transportSize } from './transport.ts';
import { toBattleVictory } from './victory.ts';
import { createRng } from './rng.ts';
import { rollSpawns, validateSpawns } from './spawnZones.ts';
import type { GameMap, GameState, KeyPoint, Stance, Unit } from './types.ts';
import { KEY_POINT_TYPES, type KeyPointKind } from './keyPoints.ts';

export const SCENARIO_FORMAT = 'wargame-scenario';
export const SCENARIO_VERSION = 1;

/** One character per terrain type in the `terrain` rows. */
export const TERRAIN_CHARS: Record<string, Terrain> = { '.': 'plain', f: 'forest', h: 'hills', '~': 'water', c: 'city', s: 'swamp' };
export const TERRAIN_CHAR: Record<Terrain, string> = Object.fromEntries(
  Object.entries(TERRAIN_CHARS).map(([c, t]) => [t, c]),
) as Record<Terrain, string>;

/** The three "forward" edge directions of a pointy-top hex, so every edge has exactly one spelling. */
export type EdgeDir = 'E' | 'SE' | 'SW';
export const EDGE_DIRS: Record<EdgeDir, Hex> = { E: { q: 1, r: 0 }, SE: { q: 0, r: 1 }, SW: { q: -1, r: 1 } };

export type Cell = [col: number, row: number];
export type EdgeRef = [col: number, row: number, dir: EdgeDir];

export interface ScenarioMap {
  width: number;
  height: number;
  /** One string per row (odd-r offset), one character per hex, see TERRAIN_CHARS. */
  terrain: string[];
  rivers: EdgeRef[];
  /** Bridges must lie on river edges. */
  bridges: EdgeRef[];
  /** Overlay layer: hexes with a road, a fortification or a village (not on water). Optional; a hex may have several. */
  overlays?: Partial<Record<Overlay, Cell[]>>;
  /** Key points: special buildings and mission sites, at most one per hex (not on water). Optional. */
  keyPoints?: ScenarioKeyPoint[];
}

export interface ScenarioKeyPoint {
  /** Unique in the file; "capture" objectives refer to it. */
  id: string;
  kind: KeyPointKind;
  name: string;
  at: Cell;
  description?: string;
  /** data:image URL (PNG, JPEG, WebP or GIF), at most KEY_POINT_IMAGE_MAX characters. */
  image?: string;
  /** Who holds it at the start (default: nobody). */
  control?: Side;
}

/** Longest picture allowed in a key point (characters of its data URL, about 300 KB). */
export const KEY_POINT_IMAGE_MAX = 400_000;
const IMAGE_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
export const KEY_POINT_NAME_MAX = 60;
export const KEY_POINT_DESCRIPTION_MAX = 1000;

export interface ScenarioUnit {
  type: string;
  at: Cell;
  /** Start damaged (default: full HP). */
  hp?: number;
  /** Standing orders preset. */
  stance?: Partial<Stance>;
  /** Starts the battle riding in a transport of the same force in the same hex (e.g. motorized infantry in its APCs). */
  aboard?: boolean;
}

/** A group of player units commanded by one player. */
export interface Force {
  id: string;
  name: string;
  units: ScenarioUnit[];
}

export type Objective =
  /** No monsters left. */
  | { kind: 'destroyAll'; name?: string }
  /** Player units stand in these hexes (all of them, or `count`) with no monster there. atEnd: checked only at the turn limit. */
  | { kind: 'hold'; name?: string; hexes: Cell[]; count?: number; atEnd?: boolean }
  /** A monster must never end a turn in any of these hexes. */
  | { kind: 'protect'; name?: string; hexes: Cell[] }
  /** Enough player units (or HP) still alive at the turn limit. */
  | { kind: 'survive'; name?: string; minUnits?: number; minHpPercent?: number }
  /** The players control these key points (by id; all of them, or `count`). atEnd: checked only at the turn limit. */
  | { kind: 'capture'; name?: string; keyPoints: string[]; count?: number; atEnd?: boolean };

export interface Victory {
  /** When reached without a win, the players lose. */
  turnLimit?: number;
  /** Players win when all of them are met. */
  objectives: Objective[];
}

/**
 * A monster formation that is not on the map in the file: at battle start it takes a random spawn zone
 * (one no other group took) and spreads its units evenly over it. Only the editor shows groups and zones;
 * in the battle they are ordinary monsters.
 */
export interface MonsterGroup {
  id: string;
  name: string;
  units: { type: string; count: number }[];
}

/** Hexes one random monster group may appear in. A hex belongs to at most one zone. */
export interface SpawnZone {
  id: string;
  name: string;
  hexes: Cell[];
}

export interface ScenarioFile {
  format: typeof SCENARIO_FORMAT;
  version: number;
  name: string;
  description?: string;
  map: ScenarioMap;
  forces: Force[];
  monsters: ScenarioUnit[];
  /** Random monster groups (see MonsterGroup); there must be at least as many spawnZones as groups. */
  monsterGroups?: MonsterGroup[];
  spawnZones?: SpawnZone[];
  /** Missing = destroy all monsters, no turn limit (the original rule). */
  victory?: Victory;
}

export const DEFAULT_VICTORY: Victory = { objectives: [{ kind: 'destroyAll' }] };

// ---------- Coordinates ----------

export const cellToHex = ([col, row]: Cell): Hex => offsetToAxial(col, row);
export const hexToCell = (h: Hex): Cell => {
  const { col, row } = axialToOffset(h);
  return [col, row];
};

export const edgeRefToKey = ([col, row, dir]: EdgeRef): string => {
  const a = offsetToAxial(col, row);
  const d = EDGE_DIRS[dir];
  return edgeKey(a, { q: a.q + d.q, r: a.r + d.r });
};

/** The single canonical spelling of the edge between two adjacent hexes. */
export const edgeKeyToRef = (key: string): EdgeRef => {
  const [a, b] = key.split('|').map(parseHexKey);
  for (const [dir, d] of Object.entries(EDGE_DIRS) as [EdgeDir, Hex][]) {
    if (b.q - a.q === d.q && b.r - a.r === d.r) return [...hexToCell(a), dir];
    if (a.q - b.q === d.q && a.r - b.r === d.r) return [...hexToCell(b), dir];
  }
  throw new Error(`Not an edge between adjacent hexes: ${key}`);
};

const inBounds = (m: { width: number; height: number }, [col, row]: Cell) =>
  Number.isInteger(col) && Number.isInteger(row) && col >= 0 && row >= 0 && col < m.width && row < m.height;

/** Both hexes of the edge are on the map. */
const edgeInBounds = (m: { width: number; height: number }, [col, row, dir]: EdgeRef) => {
  if (!inBounds(m, [col, row]) || !(dir in EDGE_DIRS)) return false;
  const a = offsetToAxial(col, row);
  const d = EDGE_DIRS[dir];
  return inBounds(m, hexToCell({ q: a.q + d.q, r: a.r + d.r }));
};

// ---------- Map conversion ----------

export const scenarioMapToGameMap = (m: ScenarioMap): GameMap => {
  const tiles: Record<string, Terrain> = {};
  m.terrain.forEach((line, row) => [...line].forEach((ch, col) => (tiles[hexKey(offsetToAxial(col, row))] = TERRAIN_CHARS[ch])));
  const overlays: Record<string, Overlay[]> = {};
  for (const o of OVERLAYS) for (const c of m.overlays?.[o] ?? []) (overlays[hexKey(cellToHex(c))] ??= []).push(o);
  const map: GameMap = { width: m.width, height: m.height, tiles, rivers: m.rivers.map(edgeRefToKey), bridges: m.bridges.map(edgeRefToKey), overlays };
  if (m.keyPoints?.length) map.keyPoints = m.keyPoints.map(toKeyPoint);
  return map;
};

export const toKeyPoint = (k: ScenarioKeyPoint): KeyPoint => ({
  id: k.id, kind: k.kind, name: k.name, hex: cellToHex(k.at),
  ...(k.description ? { description: k.description } : {}),
  ...(k.image ? { image: k.image } : {}),
  control: k.control ?? null,
});

export const gameMapToScenarioMap = (m: GameMap): ScenarioMap => {
  const terrain: string[] = [];
  for (let row = 0; row < m.height; row++) {
    let line = '';
    for (let col = 0; col < m.width; col++) line += TERRAIN_CHAR[m.tiles[hexKey(offsetToAxial(col, row))] ?? 'plain'];
    terrain.push(line);
  }
  const sortRefs = (refs: EdgeRef[]) => refs.sort((a, b) => a[1] - b[1] || a[0] - b[0] || a[2].localeCompare(b[2]));
  const overlays: Partial<Record<Overlay, Cell[]>> = {};
  for (const o of OVERLAYS) {
    const cells = Object.entries(m.overlays ?? {}).filter(([, list]) => list.includes(o)).map(([k]) => hexToCell(parseHexKey(k)));
    if (cells.length) overlays[o] = cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  }
  return {
    width: m.width,
    height: m.height,
    terrain,
    rivers: sortRefs(m.rivers.map(edgeKeyToRef)),
    bridges: sortRefs(m.bridges.map(edgeKeyToRef)),
    ...(Object.keys(overlays).length ? { overlays } : {}),
    ...(m.keyPoints?.length ? { keyPoints: m.keyPoints.map((k): ScenarioKeyPoint => ({
      id: k.id, kind: k.kind, name: k.name, at: hexToCell(k.hex),
      ...(k.description ? { description: k.description } : {}),
      ...(k.image ? { image: k.image } : {}),
      ...(k.control ? { control: k.control } : {}),
    })) } : {}),
  };
};

// ---------- Battle state ----------

/** Build the starting GameState. The scenario must be valid (see validateScenario). */
export const scenarioToState = (s: ScenarioFile, seed = Date.now()): GameState => {
  let n = 0;
  const place = (side: Side, owner: string | null) => (su: ScenarioUnit): Unit => {
    const unit: Unit = {
      id: `${side === 'players' ? 'p' : 'm'}${++n}`,
      type: su.type,
      side,
      owner,
      pos: cellToHex(su.at),
      hp: su.hp ?? UNIT_TYPES[su.type].hp,
    };
    if (su.stance) unit.stance = normalizeStance(su.stance);
    return unit;
  };
  // Random groups are rolled with their own generator so the battle's dice stay as they were.
  const spawned = rollSpawns(s, createRng((seed ^ 0x9e3779b9) >>> 0));
  const units = [
    ...s.forces.flatMap((f) => f.units.map(place('players', f.id))),
    ...[...s.monsters, ...spawned].map(place('monsters', null)),
  ];
  // Load units marked "aboard" into a transport of their force in the same hex that has room.
  s.forces.flatMap((f) => f.units).forEach((su, i) => {
    if (!su.aboard) return;
    const p = units[i];
    const t = units.find((x) => x.owner === p.owner && !x.carriedBy && x.id !== p.id && hexKey(x.pos) === hexKey(p.pos) && freeCapacity(units, x) >= transportSize(p));
    if (t) p.carriedBy = t.id;
  });
  return {
    name: s.name,
    turn: 1,
    status: 'orders',
    map: scenarioMapToGameMap(s.map),
    victory: toBattleVictory(s.victory, units),
    units,
    slots: s.forces.map((f) => ({ id: f.id, name: f.name })),
    orders: {},
    rngState: seed >>> 0,
  };
};

// ---------- Validation ----------

export interface ValidateOptions {
  /** Safety cap against abuse (server side). No limit by default. */
  maxHexes?: number;
}

export type ScenarioCheck = { ok: true; scenario: ScenarioFile } | { ok: false; errors: string[] };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (x: unknown): x is number => Number.isInteger(x);
const isCell = (x: unknown): x is Cell => Array.isArray(x) && x.length === 2 && isInt(x[0]) && isInt(x[1]);
const isEdgeRef = (x: unknown): x is EdgeRef =>
  Array.isArray(x) && x.length === 3 && isInt(x[0]) && isInt(x[1]) && typeof x[2] === 'string' && x[2] in EDGE_DIRS;
const optString = (x: unknown) => x === undefined || typeof x === 'string';

/**
 * Check an untrusted scenario (a file from disk, or a message from a client) and return it typed.
 * Errors are short English sentences with the place they refer to, for the editor's validation panel.
 */
export const validateScenario = (json: unknown, opts: ValidateOptions = {}): ScenarioCheck => {
  const errors: string[] = [];
  const fail = (...e: string[]): ScenarioCheck => ({ ok: false, errors: [...errors, ...e] });
  if (!isObj(json)) return fail('Scenario must be a JSON object');
  if (json.format !== SCENARIO_FORMAT) return fail(`format must be "${SCENARIO_FORMAT}"`);
  if (json.version !== SCENARIO_VERSION) return fail(`Unsupported version ${String(json.version)} (expected ${SCENARIO_VERSION})`);
  if (typeof json.name !== 'string' || !json.name.trim()) errors.push('name is required');
  if (!optString(json.description)) errors.push('description must be text');

  // Map
  const map = json.map;
  if (!isObj(map)) return fail('map is required');
  const { width, height } = map;
  if (!isInt(width) || !isInt(height) || width < 1 || height < 1) return fail('map.width and map.height must be whole numbers from 1');
  if (opts.maxHexes !== undefined && width * height > opts.maxHexes) return fail(`Map is too big: ${width}x${height} (at most ${opts.maxHexes} hexes)`);
  const dims = { width, height };
  if (!Array.isArray(map.terrain) || map.terrain.length !== height) return fail(`map.terrain must have ${height} rows`);
  map.terrain.forEach((line, row) => {
    if (typeof line !== 'string' || line.length !== width) return errors.push(`Terrain row ${row} must be ${width} characters long`);
    [...line].forEach((ch, col) => {
      if (!(ch in TERRAIN_CHARS)) errors.push(`Unknown terrain "${ch}" at ${col},${row}`);
    });
  });
  if (errors.length) return fail();
  const terrainAt = ([col, row]: Cell): Terrain => TERRAIN_CHARS[(map.terrain as string[])[row][col]];

  const edges = (field: 'rivers' | 'bridges'): Set<string> => {
    const keys = new Set<string>();
    const list = map[field] ?? [];
    if (!Array.isArray(list)) {
      errors.push(`map.${field} must be a list`);
      return keys;
    }
    for (const e of list) {
      if (!isEdgeRef(e)) errors.push(`Bad ${field} edge ${JSON.stringify(e)}: expected [col, row, "E" | "SE" | "SW"]`);
      else if (!edgeInBounds(dims, e)) errors.push(`${field === 'rivers' ? 'River' : 'Bridge'} edge ${e.join(',')} is off the map`);
      else keys.add(edgeRefToKey(e));
    }
    return keys;
  };
  const rivers = edges('rivers');
  for (const b of edges('bridges')) if (!rivers.has(b)) errors.push(`Bridge ${edgeKeyToRef(b).join(',')} is not on a river`);

  if (map.overlays !== undefined) {
    if (!isObj(map.overlays)) errors.push('map.overlays must be an object');
    else for (const [name, list] of Object.entries(map.overlays)) {
      if (!OVERLAYS.includes(name as Overlay)) { errors.push(`Unknown overlay "${name}"`); continue; }
      if (!Array.isArray(list)) { errors.push(`map.overlays.${name} must be a list of hexes`); continue; }
      const seen = new Set<string>();
      for (const c of list) {
        if (!isCell(c) || !inBounds(dims, c)) errors.push(`Overlay ${name}: hex ${JSON.stringify(c)} is off the map`);
        else if (terrainAt(c) === 'water') errors.push(`Overlay ${name}: hex ${c.join(',')} is water`);
        else if (seen.has(c.join(','))) errors.push(`Overlay ${name}: hex ${c.join(',')} is listed twice`);
        else seen.add(c.join(','));
      }
    }
  }

  const keyPointIds = new Set<string>();
  if (map.keyPoints !== undefined) {
    if (!Array.isArray(map.keyPoints)) errors.push('map.keyPoints must be a list');
    else {
      const taken = new Set<string>();
      map.keyPoints.forEach((k, i) => {
        if (!isObj(k)) return errors.push(`Key point ${i + 1} must be an object`);
        const label = typeof k.name === 'string' && k.name.trim() ? `Key point "${k.name}"` : `Key point ${i + 1}`;
        if (typeof k.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(k.id)) errors.push(`${label}: id must be 1-32 letters, digits, - or _`);
        else if (keyPointIds.has(k.id)) errors.push(`${label}: id "${k.id}" is used twice`);
        else keyPointIds.add(k.id);
        if (typeof k.kind !== 'string' || !(k.kind in KEY_POINT_TYPES)) errors.push(`${label}: unknown kind "${String(k.kind)}"`);
        if (typeof k.name !== 'string' || !k.name.trim()) errors.push(`${label}: name is required`);
        else if (k.name.length > KEY_POINT_NAME_MAX) errors.push(`${label}: name is longer than ${KEY_POINT_NAME_MAX} characters`);
        if (!isCell(k.at) || !inBounds(dims, k.at)) errors.push(`${label} is off the map (${JSON.stringify(k.at)})`);
        else if (terrainAt(k.at) === 'water') errors.push(`${label} at ${k.at.join(',')} is on water`);
        else if (taken.has(k.at.join(','))) errors.push(`${label}: hex ${k.at.join(',')} already has a key point`);
        else taken.add(k.at.join(','));
        if (k.description !== undefined && (typeof k.description !== 'string' || k.description.length > KEY_POINT_DESCRIPTION_MAX))
          errors.push(`${label}: description must be text up to ${KEY_POINT_DESCRIPTION_MAX} characters`);
        if (k.image !== undefined && (typeof k.image !== 'string' || k.image.length > KEY_POINT_IMAGE_MAX || !IMAGE_URL.test(k.image)))
          errors.push(`${label}: picture must be a PNG, JPEG, WebP or GIF image of at most ${Math.round(KEY_POINT_IMAGE_MAX / 1000)} KB`);
        if (k.control !== undefined && k.control !== 'players' && k.control !== 'monsters') errors.push(`${label}: control must be "players" or "monsters"`);
      });
    }
  }

  // Units
  const occupants = new Map<string, { side: Side; count: number }>();
  /** Per force and hex: transport slots needed by units marked aboard, and slots the force's transports there have. */
  const aboardRoom = new Map<string, { need: number; have: number }>();
  const checkUnit = (su: unknown, side: Side, where: string) => {
    if (!isObj(su)) return errors.push(`${where}: unit must be an object`);
    const type = UNIT_TYPES[su.type as string];
    if (!type) return errors.push(`${where}: unknown unit type "${String(su.type)}"`);
    if (type.side !== side) return errors.push(`${where}: ${type.name} belongs to the ${type.side}, not the ${side}`);
    if (!isCell(su.at) || !inBounds(dims, su.at)) return errors.push(`${where}: ${type.name} is off the map (${JSON.stringify(su.at)})`);
    const terrain = terrainAt(su.at);
    if (STACK_LIMIT[terrain] === 0) return errors.push(`${where}: ${type.name} at ${su.at.join(',')} stands on ${terrain}`);
    if (su.hp !== undefined && (!isInt(su.hp) || su.hp < 1 || su.hp > type.hp)) errors.push(`${where}: hp must be 1..${type.hp}`);
    if (su.stance !== undefined && !isObj(su.stance)) errors.push(`${where}: stance must be an object`);
    const k = su.at.join(',');
    if (su.aboard !== undefined && su.aboard !== false) {
      if (su.aboard !== true || side !== 'players') return errors.push(`${where}: aboard must be true or false (player units only)`);
      if (!type.transportSize) return errors.push(`${where}: ${type.name} can't ride in a transport`);
      // Passengers take no stacking slot; the room in transports is checked per force below.
      const room = aboardRoom.get(`${where}|${k}`) ?? { need: 0, have: 0 };
      room.need += type.transportSize;
      aboardRoom.set(`${where}|${k}`, room);
      return;
    }
    if (type.transportCapacity) {
      const room = aboardRoom.get(`${where}|${k}`) ?? { need: 0, have: 0 };
      room.have += type.transportCapacity;
      aboardRoom.set(`${where}|${k}`, room);
    }
    const o = occupants.get(k);
    if (o && o.side !== side) return errors.push(`Players and monsters share hex ${k}`);
    const count = (o?.count ?? 0) + 1;
    occupants.set(k, { side, count });
    if (count === STACK_LIMIT[terrain] + 1) errors.push(`Too many units in hex ${k}: ${terrain} holds ${STACK_LIMIT[terrain]}`);
  };

  if (!Array.isArray(json.forces) || json.forces.length === 0) errors.push('At least one player force is required');
  else {
    const ids = new Set<string>();
    json.forces.forEach((f, i) => {
      if (!isObj(f)) return errors.push(`Force ${i + 1} must be an object`);
      const label = typeof f.name === 'string' && f.name ? `Force "${f.name}"` : `Force ${i + 1}`;
      if (typeof f.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(f.id)) errors.push(`${label}: id must be 1-32 letters, digits, - or _`);
      else if (ids.has(f.id)) errors.push(`${label}: id "${f.id}" is used twice`);
      else ids.add(f.id);
      if (typeof f.name !== 'string' || !f.name.trim()) errors.push(`${label}: name is required`);
      if (!Array.isArray(f.units) || f.units.length === 0) return errors.push(`${label} has no units`);
      f.units.forEach((u) => checkUnit(u, 'players', label));
    });
  }
  for (const [key, { need, have }] of aboardRoom) {
    if (need > have) errors.push(`${key.split('|')[0]}: not enough transport room in hex ${key.split('|')[1]} for the units marked aboard`);
  }
  if (!Array.isArray(json.monsters)) errors.push('monsters must be a list');
  else json.monsters.forEach((u) => checkUnit(u, 'monsters', 'Monsters'));
  const groupUnits = validateSpawns(json, dims, terrainAt, occupants, errors);
  if (Array.isArray(json.monsters) && json.monsters.length === 0 && groupUnits === 0) errors.push('At least one monster is required');

  // Victory
  const v = json.victory;
  if (v !== undefined) {
    if (!isObj(v)) errors.push('victory must be an object');
    else {
      const limit = v.turnLimit;
      if (limit !== undefined && (!isInt(limit) || limit < 1)) errors.push('victory.turnLimit must be a whole number from 1');
      if (!Array.isArray(v.objectives) || v.objectives.length === 0) errors.push('victory.objectives must list at least one objective');
      else v.objectives.forEach((o, i) => {
        const label = isObj(o) && typeof o.name === 'string' && o.name ? `Objective "${o.name}"` : `Objective ${i + 1}`;
        if (!isObj(o)) return errors.push(`${label} must be an object`);
        if (!optString(o.name)) errors.push(`${label}: name must be text`);
        const hexes = () => {
          if (!Array.isArray(o.hexes) || o.hexes.length === 0) return errors.push(`${label}: hexes must list at least one hex`);
          for (const h of o.hexes) {
            if (!isCell(h) || !inBounds(dims, h)) errors.push(`${label}: hex ${JSON.stringify(h)} is off the map`);
            else if (terrainAt(h) === 'water') errors.push(`${label}: hex ${h.join(',')} is water`);
          }
        };
        switch (o.kind) {
          case 'destroyAll':
            break;
          case 'hold':
            hexes();
            if (o.count !== undefined && (!isInt(o.count) || o.count < 1 || (Array.isArray(o.hexes) && o.count > o.hexes.length)))
              errors.push(`${label}: count must be from 1 to the number of hexes`);
            if (o.atEnd !== undefined && typeof o.atEnd !== 'boolean') errors.push(`${label}: atEnd must be true or false`);
            if (o.atEnd && limit === undefined) errors.push(`${label}: "hold until the end" needs a turn limit`);
            break;
          case 'protect':
            hexes();
            break;
          case 'capture':
            if (!Array.isArray(o.keyPoints) || o.keyPoints.length === 0) errors.push(`${label}: pick at least one key point`);
            else for (const id of o.keyPoints) if (typeof id !== 'string' || !keyPointIds.has(id)) errors.push(`${label}: no key point with id "${String(id)}"`);
            if (o.count !== undefined && (!isInt(o.count) || o.count < 1 || (Array.isArray(o.keyPoints) && o.count > o.keyPoints.length)))
              errors.push(`${label}: count must be from 1 to the number of key points`);
            if (o.atEnd !== undefined && typeof o.atEnd !== 'boolean') errors.push(`${label}: atEnd must be true or false`);
            if (o.atEnd && limit === undefined) errors.push(`${label}: "capture by the end" needs a turn limit`);
            break;
          case 'survive':
            if (limit === undefined) errors.push(`${label}: "survive" needs a turn limit`);
            if (o.minUnits !== undefined && (!isInt(o.minUnits) || o.minUnits < 1)) errors.push(`${label}: minUnits must be a whole number from 1`);
            if (o.minHpPercent !== undefined && (typeof o.minHpPercent !== 'number' || o.minHpPercent <= 0 || o.minHpPercent > 100))
              errors.push(`${label}: minHpPercent must be from 1 to 100`);
            break;
          default:
            errors.push(`${label}: unknown kind "${String(o.kind)}"`);
        }
      });
    }
  }

  return errors.length ? fail() : { ok: true, scenario: json as unknown as ScenarioFile };
};

/** Validate and throw on errors: for built-in scenarios that ship with the game. */
export const loadScenario = (json: unknown, opts?: ValidateOptions): ScenarioFile => {
  const res = validateScenario(json, opts);
  if (!res.ok) throw new Error(`Invalid scenario:\n${res.errors.join('\n')}`);
  return res.scenario;
};
