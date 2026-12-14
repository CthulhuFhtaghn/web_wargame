// Editing operations on a scenario file, used by the map editor. They change the scenario in place
// (the editor keeps undo snapshots) and return what happened, or an error text to show.
import { OVERLAYS, STACK_LIMIT, UNIT_TYPES, type Overlay, type Terrain } from './data.ts';
import { forceTemplate } from './forceTemplates.ts';
import { MAX_GROUP_COUNT } from './spawnZones.ts';
import { hexKey, neighbors } from './hex.ts';
import {
  SCENARIO_FORMAT, SCENARIO_VERSION, TERRAIN_CHAR, TERRAIN_CHARS, cellToHex, edgeRefToKey, hexToCell,
  type Cell, type EdgeRef, type Objective, type ScenarioFile, type ScenarioKeyPoint, type ScenarioUnit,
} from './scenarioFile.ts';
import { KEY_POINT_TYPES, type KeyPointKind } from './keyPoints.ts';

/** Where a unit lives in the file: a player force (by id) or the monsters list. */
export type UnitOwner = { force: string } | 'monsters';
export interface UnitRef { owner: UnitOwner; index: number }

export const newScenario = (width: number, height: number, terrain: Terrain = 'plain'): ScenarioFile => ({
  format: SCENARIO_FORMAT,
  version: SCENARIO_VERSION,
  name: 'New map',
  map: { width, height, terrain: Array.from({ length: height }, () => TERRAIN_CHAR[terrain].repeat(width)), rivers: [], bridges: [] },
  forces: [{ id: 'force1', name: 'Force 1', units: [] }],
  monsters: [],
});

const cellKey = (c: Cell) => `${c[0]},${c[1]}`;
const sameCell = (a: Cell, b: Cell) => a[0] === b[0] && a[1] === b[1];
export const cellOnMap = (s: ScenarioFile, [col, row]: Cell) => col >= 0 && row >= 0 && col < s.map.width && row < s.map.height;
export const terrainOf = (s: ScenarioFile, [col, row]: Cell): Terrain => TERRAIN_CHARS[s.map.terrain[row][col]];

// ---------- Terrain ----------

/** Paint one hex. Returns true if it changed. */
export const paintTerrain = (s: ScenarioFile, c: Cell, t: Terrain): boolean => {
  if (!cellOnMap(s, c) || terrainOf(s, c) === t) return false;
  const [col, row] = c;
  const line = s.map.terrain[row];
  s.map.terrain[row] = line.slice(0, col) + TERRAIN_CHAR[t] + line.slice(col + 1);
  // Nothing stands on water: roads, fortifications and villages there go away.
  if (t === 'water') {
    for (const o of OVERLAYS) setOverlay(s, c, o, false);
    removeKeyPoint(s, c);
  }
  if (STACK_LIMIT[t] === 0) for (const z of s.spawnZones ?? []) z.hexes = z.hexes.filter((x) => !sameCell(x, c));
  return true;
};

// ---------- Overlays (roads, fortifications, villages) ----------

export const hasOverlayAt = (s: ScenarioFile, c: Cell, o: Overlay) => !!s.map.overlays?.[o]?.some((x) => sameCell(x, c));
export const overlaysOf = (s: ScenarioFile, c: Cell): Overlay[] => OVERLAYS.filter((o) => hasOverlayAt(s, c, o));

/** Put an overlay on a hex or take it off. Returns an error text, or null (also when nothing changed). */
export const setOverlay = (s: ScenarioFile, c: Cell, o: Overlay, on: boolean): string | null => {
  if (!cellOnMap(s, c)) return 'Off the map';
  if (hasOverlayAt(s, c, o) === on) return null;
  if (on) {
    if (terrainOf(s, c) === 'water') return `No ${o} on water`;
    ((s.map.overlays ??= {})[o] ??= []).push([c[0], c[1]]);
  } else {
    const list = s.map.overlays![o]!.filter((x) => !sameCell(x, c));
    if (list.length) s.map.overlays![o] = list;
    else delete s.map.overlays![o];
    if (!Object.keys(s.map.overlays!).length) delete s.map.overlays;
  }
  return null;
};

// ---------- Key points ----------

export const keyPointIndexAt = (s: ScenarioFile, c: Cell) => s.map.keyPoints?.findIndex((k) => sameCell(k.at, c)) ?? -1;
export const keyPointAtCell = (s: ScenarioFile, c: Cell): ScenarioKeyPoint | undefined => s.map.keyPoints?.[keyPointIndexAt(s, c)];

/** Add a key point of this kind on a hex (one per hex, not on water). Returns an error text, or null. */
export const placeKeyPoint = (s: ScenarioFile, c: Cell, kind: KeyPointKind): string | null => {
  if (!cellOnMap(s, c)) return 'Off the map';
  if (terrainOf(s, c) === 'water') return 'No key point on water';
  if (keyPointAtCell(s, c)) return 'This hex already has a key point';
  const ids = new Set(s.map.keyPoints?.map((k) => k.id));
  let n = 1;
  while (ids.has(`kp${n}`)) n++;
  (s.map.keyPoints ??= []).push({ id: `kp${n}`, kind, name: KEY_POINT_TYPES[kind].name, at: [c[0], c[1]] });
  return null;
};

/** Remove the key point on a hex, and take it out of capture objectives. Returns true if there was one. */
export const removeKeyPoint = (s: ScenarioFile, c: Cell): boolean => {
  const i = keyPointIndexAt(s, c);
  if (i < 0) return false;
  const [kp] = s.map.keyPoints!.splice(i, 1);
  if (!s.map.keyPoints!.length) delete s.map.keyPoints;
  dropKeyPointRefs(s, new Set([kp.id]));
  return true;
};

/** Move a key point to another hex. Returns an error text, or null. */
export const moveKeyPoint = (s: ScenarioFile, from: Cell, to: Cell): string | null => {
  const kp = keyPointAtCell(s, from);
  if (!kp || sameCell(from, to)) return null;
  if (!cellOnMap(s, to)) return 'Off the map';
  if (terrainOf(s, to) === 'water') return 'No key point on water';
  if (keyPointAtCell(s, to)) return 'That hex already has a key point';
  kp.at = [to[0], to[1]];
  return null;
};

const dropKeyPointRefs = (s: ScenarioFile, gone: Set<string>) => {
  for (const o of s.victory?.objectives ?? []) {
    if (o.kind !== 'capture') continue;
    o.keyPoints = o.keyPoints.filter((id) => !gone.has(id));
    if (o.count !== undefined && o.count >= o.keyPoints.length) delete o.count;
  }
};

/** Add a key point to a capture objective, or take it out. */
export const toggleCaptureKeyPoint = (s: ScenarioFile, index: number, id: string): boolean => {
  const o = s.victory?.objectives[index];
  if (!o || o.kind !== 'capture' || !s.map.keyPoints?.some((k) => k.id === id)) return false;
  if (o.keyPoints.includes(id)) o.keyPoints = o.keyPoints.filter((x) => x !== id);
  else o.keyPoints.push(id);
  if (o.count !== undefined && o.count >= o.keyPoints.length) delete o.count;
  return true;
};

/** The hex and its six neighbours (brush size 3), clipped to the map. */
export const brushCells = (s: ScenarioFile, c: Cell, size: 1 | 3): Cell[] =>
  size === 1 ? [c] : [c, ...neighbors(cellToHex(c)).map(hexToCell)].filter((x) => cellOnMap(s, x));

/** Flood-fill the connected area of the same terrain. Returns the number of hexes changed. */
export const fillTerrain = (s: ScenarioFile, start: Cell, t: Terrain): number => {
  if (!cellOnMap(s, start)) return 0;
  const from = terrainOf(s, start);
  if (from === t) return 0;
  const seen = new Set([cellKey(start)]);
  const queue: Cell[] = [start];
  let n = 0;
  while (queue.length) {
    const c = queue.pop()!;
    paintTerrain(s, c, t);
    n++;
    for (const nb of neighbors(cellToHex(c)).map(hexToCell)) {
      if (!cellOnMap(s, nb) || seen.has(cellKey(nb)) || terrainOf(s, nb) !== from) continue;
      seen.add(cellKey(nb));
      queue.push(nb);
    }
  }
  return n;
};

// ---------- Rivers and bridges ----------

const hasEdge = (list: EdgeRef[], e: EdgeRef) => list.some((x) => edgeRefToKey(x) === edgeRefToKey(e));
export const hasRiver = (s: ScenarioFile, e: EdgeRef) => hasEdge(s.map.rivers, e);
export const hasBridge = (s: ScenarioFile, e: EdgeRef) => hasEdge(s.map.bridges, e);

/** Put a river on the edge or take it away (a bridge on it goes too). Returns true if it changed. */
export const setRiver = (s: ScenarioFile, e: EdgeRef, on: boolean): boolean => {
  if (hasRiver(s, e) === on) return false;
  const k = edgeRefToKey(e);
  if (on) s.map.rivers.push(e);
  else {
    s.map.rivers = s.map.rivers.filter((x) => edgeRefToKey(x) !== k);
    s.map.bridges = s.map.bridges.filter((x) => edgeRefToKey(x) !== k);
  }
  return true;
};

/** Toggle a bridge; only on a river edge. Returns an error text or null. */
export const toggleBridge = (s: ScenarioFile, e: EdgeRef): string | null => {
  const k = edgeRefToKey(e);
  if (hasBridge(s, e)) s.map.bridges = s.map.bridges.filter((x) => edgeRefToKey(x) !== k);
  else if (!hasRiver(s, e)) return 'A bridge can only cross a river';
  else s.map.bridges.push(e);
  return null;
};

// ---------- Units ----------

const unitList = (s: ScenarioFile, owner: UnitOwner): ScenarioUnit[] | undefined =>
  owner === 'monsters' ? s.monsters : s.forces.find((f) => f.id === owner.force)?.units;

export const unitAt = (s: ScenarioFile, ref: UnitRef) => unitList(s, ref.owner)?.[ref.index];

/** All units in a hex, players first. */
export const unitsIn = (s: ScenarioFile, c: Cell): (UnitRef & { unit: ScenarioUnit })[] => [
  ...s.forces.flatMap((f) => f.units.map((unit, index) => ({ owner: { force: f.id } as UnitOwner, index, unit }))),
  ...s.monsters.map((unit, index) => ({ owner: 'monsters' as UnitOwner, index, unit })),
].filter((x) => sameCell(x.unit.at, c));

/** Can a unit of this side go into the hex (terrain, stack limit, no enemies)? Error text or null. */
export const canPlace = (s: ScenarioFile, c: Cell, side: 'players' | 'monsters', ignore?: UnitRef): string | null => {
  if (!cellOnMap(s, c)) return 'Off the map';
  const t = terrainOf(s, c);
  if (STACK_LIMIT[t] === 0) return `Units can't stand on ${t}`;
  const here = unitsIn(s, c).filter((x) => !(ignore && x.index === ignore.index && JSON.stringify(x.owner) === JSON.stringify(ignore.owner)));
  const isPlayers = (o: UnitOwner) => o !== 'monsters';
  if (here.some((x) => isPlayers(x.owner) !== (side === 'players'))) return 'Players and monsters cannot share a hex';
  // Units riding in a transport take no place.
  if (here.filter((x) => !x.unit.aboard).length >= STACK_LIMIT[t]) return `This hex is full: ${t} holds ${STACK_LIMIT[t]}`;
  return null;
};

/** Place a new unit. Error text or null. */
export const placeUnit = (s: ScenarioFile, owner: UnitOwner, type: string, c: Cell): string | null => {
  const ut = UNIT_TYPES[type];
  const list = unitList(s, owner);
  if (!ut || !list) return 'Unknown unit or force';
  const side = owner === 'monsters' ? 'monsters' : 'players';
  if (ut.side !== side) return `${ut.name} belongs to the ${ut.side}`;
  const err = canPlace(s, c, side);
  if (err) return err;
  list.push({ type, at: [c[0], c[1]] });
  return null;
};

export const removeUnit = (s: ScenarioFile, ref: UnitRef): boolean => {
  const list = unitList(s, ref.owner);
  if (!list?.[ref.index]) return false;
  list.splice(ref.index, 1);
  return true;
};

/** Move a unit to another hex. Error text or null. */
export const moveUnit = (s: ScenarioFile, ref: UnitRef, c: Cell): string | null => {
  const u = unitAt(s, ref);
  if (!u) return 'No such unit';
  if (sameCell(u.at, c)) return null;
  const err = canPlace(s, c, ref.owner === 'monsters' ? 'monsters' : 'players', ref);
  if (err) return err;
  u.at = [c[0], c[1]];
  return null;
};

/** Give a player unit to another force. Returns the new ref. */
export const changeForce = (s: ScenarioFile, ref: UnitRef, force: string): UnitRef | null => {
  if (ref.owner === 'monsters') return null;
  const to = s.forces.find((f) => f.id === force);
  const u = unitAt(s, ref);
  if (!to || !u) return null;
  removeUnit(s, ref);
  to.units.push(u);
  return { owner: { force }, index: to.units.length - 1 };
};

// ---------- Forces ----------

export const addForce = (s: ScenarioFile): string => {
  let n = s.forces.length + 1;
  while (s.forces.some((f) => f.id === `force${n}`)) n++;
  s.forces.push({ id: `force${n}`, name: `Force ${n}`, units: [] });
  return `force${n}`;
};

/** Delete a force; its units are deleted too, or moved to another force. */
export const removeForce = (s: ScenarioFile, id: string, moveTo?: string) => {
  const f = s.forces.find((x) => x.id === id);
  if (!f) return;
  const to = moveTo && s.forces.find((x) => x.id === moveTo && x.id !== id);
  if (to) to.units.push(...f.units);
  s.forces = s.forces.filter((x) => x !== f);
};

// ---------- Force templates ----------

export type TemplateLayout = 'stack' | 'spread';

/** Hexes in order of distance from `c` (c first), up to `radius`, on the map. */
const cellsAround = (s: ScenarioFile, c: Cell, radius: number): Cell[] => {
  const out: Cell[] = [c];
  const seen = new Set([cellKey(c)]);
  for (let i = 0, ring = 0; ring < radius; ring++) {
    const end = out.length;
    for (; i < end; i++) {
      for (const nb of neighbors(cellToHex(out[i])).map(hexToCell)) {
        if (!cellOnMap(s, nb) || seen.has(cellKey(nb))) continue;
        seen.add(cellKey(nb));
        out.push(nb);
      }
    }
  }
  return out;
};

const isDefaultEmptyForce = (f: ScenarioFile['forces'][number]) => f.units.length === 0 && /^Force \d+$/.test(f.name);

/**
 * Place a force template around a hex: units fill the clicked hex first, then the nearest hexes
 * ('stack': up to the stack limit, 'spread': one new unit per hex). All units are placed or none.
 * `to` is 'new' (a new force named after the template; an untouched empty "Force N" is reused)
 * or the id of a force to add the units to. Returns the force id, or an error text.
 */
export const placeTemplate = (
  s: ScenarioFile, templateId: string, c: Cell, to: 'new' | string, layout: TemplateLayout = 'stack',
): { force: string } | { error: string } => {
  const tpl = forceTemplate(templateId);
  if (!tpl) return { error: 'Unknown template' };
  if (tpl.units.some((t) => UNIT_TYPES[t]?.side !== 'players')) return { error: `${tpl.name} has unknown or monster units` };
  if (!cellOnMap(s, c)) return { error: 'Off the map' };
  let force = to === 'new' ? undefined : s.forces.find((f) => f.id === to);
  if (to !== 'new' && !force) return { error: 'Unknown force' };
  let created = false;
  let oldName = '';
  if (!force) {
    force = s.forces.find(isDefaultEmptyForce);
    if (force) oldName = force.name;
    else { const id = addForce(s); force = s.forces.find((f) => f.id === id)!; created = true; }
    let name = tpl.name;
    for (let n = 2; s.forces.some((f) => f !== force && f.name === name); n++) name = `${tpl.name} ${n}`;
    force.name = name;
  }
  const start = force.units.length;
  const queue = [...tpl.units];
  for (const cell of cellsAround(s, c, 3)) {
    // Transports placed here by this template carry the riders that follow them (motorized infantry in its APCs).
    let room = 0;
    for (let here = 0; queue.length && (layout === 'stack' || here < 1);) {
      const type = UNIT_TYPES[queue[0]];
      const size = type.transportSize ?? 0;
      if (size && size <= room) {
        room -= size;
        force.units.push({ type: queue.shift()!, at: [cell[0], cell[1]], aboard: true });
        continue;
      }
      if (canPlace(s, cell, 'players')) break;
      force.units.push({ type: queue.shift()!, at: [cell[0], cell[1]] });
      room += type.transportCapacity ?? 0;
      here++;
    }
    if (!queue.length) return { force: force.id };
  }
  // Not enough room: undo everything.
  force.units.splice(start);
  if (created) s.forces = s.forces.filter((f) => f !== force);
  else if (oldName) force.name = oldName;
  return { error: `No room for ${tpl.name} here: it needs ${tpl.units.length} places near this hex` };
};

// ---------- Random monster groups and spawn zones ----------

const freeId = (taken: { id: string }[], prefix: string) => {
  let n = taken.length + 1;
  while (taken.some((x) => x.id === `${prefix}${n}`)) n++;
  return n;
};

/** A new empty monster group. Returns its id. */
export const addMonsterGroup = (s: ScenarioFile): string => {
  const list = (s.monsterGroups ??= []);
  const n = freeId(list, 'group');
  list.push({ id: `group${n}`, name: `Group ${n}`, units: [] });
  return `group${n}`;
};

export const removeMonsterGroup = (s: ScenarioFile, id: string) => {
  s.monsterGroups = (s.monsterGroups ?? []).filter((g) => g.id !== id);
  if (!s.monsterGroups.length) delete s.monsterGroups;
};

/** Set how many units of a monster type the group has (0 takes the type out). Error text or null. */
export const setGroupUnits = (s: ScenarioFile, id: string, type: string, count: number): string | null => {
  const g = s.monsterGroups?.find((x) => x.id === id);
  if (!g) return 'Unknown group';
  if (UNIT_TYPES[type]?.side !== 'monsters') return 'Only monsters can be in a monster group';
  const n = Math.max(0, Math.min(MAX_GROUP_COUNT, Math.round(count) || 0));
  const u = g.units.find((x) => x.type === type);
  if (!n) g.units = g.units.filter((x) => x.type !== type);
  else if (u) u.count = n;
  else g.units.push({ type, count: n });
  return null;
};

/** A new empty spawn zone. Returns its id. */
export const addSpawnZone = (s: ScenarioFile): string => {
  const list = (s.spawnZones ??= []);
  const n = freeId(list, 'zone');
  list.push({ id: `zone${n}`, name: `Zone ${n}`, hexes: [] });
  return `zone${n}`;
};

export const removeSpawnZone = (s: ScenarioFile, id: string) => {
  s.spawnZones = (s.spawnZones ?? []).filter((z) => z.id !== id);
  if (!s.spawnZones.length) delete s.spawnZones;
};

/** The zone a hex belongs to, if any. */
export const zoneAt = (s: ScenarioFile, c: Cell) => s.spawnZones?.find((z) => z.hexes.some((h) => sameCell(h, c)));

/**
 * Put a hex into a zone (taking it out of any other zone) or take it out. Error text or null
 * (also when nothing changed).
 */
export const setZoneHex = (s: ScenarioFile, id: string, c: Cell, on: boolean): string | null => {
  const zone = s.spawnZones?.find((z) => z.id === id);
  if (!zone) return 'Unknown zone';
  if (!cellOnMap(s, c)) return 'Off the map';
  const has = zone.hexes.some((h) => sameCell(h, c));
  if (has === on) return null;
  if (on) {
    const t = terrainOf(s, c);
    if (STACK_LIMIT[t] === 0) return `No spawn zone on ${t}`;
    for (const z of s.spawnZones!) z.hexes = z.hexes.filter((h) => !sameCell(h, c));
    zone.hexes.push([c[0], c[1]]);
  } else zone.hexes = zone.hexes.filter((h) => !sameCell(h, c));
  return null;
};

// ---------- Objectives ----------

export const objectiveTemplates: Record<Objective['kind'], Objective> = {
  destroyAll: { kind: 'destroyAll' },
  hold: { kind: 'hold', name: 'Objective', hexes: [] },
  protect: { kind: 'protect', name: 'Objective', hexes: [] },
  survive: { kind: 'survive', minUnits: 1 },
  capture: { kind: 'capture', keyPoints: [] },
};

export const addObjective = (s: ScenarioFile, kind: Objective['kind']): number => {
  s.victory ??= { objectives: [] };
  const o = structuredClone(objectiveTemplates[kind]);
  if ('name' in o && o.name) o.name = `Objective ${s.victory.objectives.length + 1}`;
  s.victory.objectives.push(o);
  if (kind === 'survive' && !s.victory.turnLimit) s.victory.turnLimit = 10;
  return s.victory.objectives.length - 1;
};

/** Add the hex to a hold/protect objective, or take it out. Returns true if it changed. */
export const toggleObjectiveHex = (s: ScenarioFile, index: number, c: Cell): boolean => {
  const o = s.victory?.objectives[index];
  if (!o || (o.kind !== 'hold' && o.kind !== 'protect') || !cellOnMap(s, c)) return false;
  const i = o.hexes.findIndex((h) => sameCell(h, c));
  if (i >= 0) o.hexes.splice(i, 1);
  else o.hexes.push([c[0], c[1]]);
  if (o.kind === 'hold' && o.count !== undefined && o.count > o.hexes.length) o.count = o.hexes.length || undefined;
  return true;
};

// ---------- Map size ----------

/**
 * Resize the map; hexes are added or cut on the east and south sides. New hexes get `fill`.
 * Units, rivers, bridges, objective hexes and key points that fall off the map are removed.
 * Returns how many units were removed.
 */
export const resizeMap = (s: ScenarioFile, width: number, height: number, fill: Terrain = 'plain'): number => {
  const ch = TERRAIN_CHAR[fill];
  const rows = s.map.terrain.slice(0, height).map((r) => (r + ch.repeat(Math.max(0, width - r.length))).slice(0, width));
  while (rows.length < height) rows.push(ch.repeat(width));
  s.map.terrain = rows;
  s.map.width = width;
  s.map.height = height;
  const inside = (c: Cell) => cellOnMap(s, c);
  const edgeInside = (e: EdgeRef) => {
    const [a, b] = edgeRefToKey(e).split('|');
    const cells = [a, b].map((k) => { const [q, r] = k.split(',').map(Number); return hexToCell({ q, r }); });
    return cells.every(inside);
  };
  s.map.rivers = s.map.rivers.filter(edgeInside);
  s.map.bridges = s.map.bridges.filter(edgeInside);
  for (const o of OVERLAYS) {
    const list = s.map.overlays?.[o];
    if (!list) continue;
    const kept = list.filter(inside);
    if (kept.length) s.map.overlays![o] = kept;
    else delete s.map.overlays![o];
  }
  if (s.map.overlays && !Object.keys(s.map.overlays).length) delete s.map.overlays;
  let removed = 0;
  for (const f of s.forces) { const before = f.units.length; f.units = f.units.filter((u) => inside(u.at)); removed += before - f.units.length; }
  const before = s.monsters.length;
  s.monsters = s.monsters.filter((u) => inside(u.at));
  removed += before - s.monsters.length;
  for (const o of s.victory?.objectives ?? []) if (o.kind === 'hold' || o.kind === 'protect') o.hexes = o.hexes.filter(inside);
  for (const z of s.spawnZones ?? []) z.hexes = z.hexes.filter(inside);
  if (s.map.keyPoints) {
    const gone = new Set(s.map.keyPoints.filter((k) => !inside(k.at)).map((k) => k.id));
    s.map.keyPoints = s.map.keyPoints.filter((k) => !gone.has(k.id));
    if (!s.map.keyPoints.length) delete s.map.keyPoints;
    dropKeyPointRefs(s, gone);
  }
  return removed;
};

/** Hex keys of a list of cells (for drawing). */
export const cellKeys = (cells: Cell[]) => cells.map((c) => hexKey(cellToHex(c)));
