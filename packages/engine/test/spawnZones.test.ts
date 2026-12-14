import { describe, expect, it } from 'vitest';
import {
  addMonsterGroup, addSpawnZone, createRng, newScenario, paintTerrain, placeUnit, resizeMap, rollSpawns, scenarioToState,
  setGroupUnits, setZoneHex, spreadOver, validateScenario, viewFor, type Cell, type ScenarioFile,
} from '../src/index.ts';

/** 12x8 plain map, one player unit in the west, two groups and three zones in the east. */
const scenario = (): ScenarioFile => {
  const s = newScenario(12, 8);
  placeUnit(s, { force: 'force1' }, 'infantry', [0, 0]);
  const a = addMonsterGroup(s);
  setGroupUnits(s, a, 'crawlers', 3);
  const b = addMonsterGroup(s);
  setGroupUnits(s, b, 'crawlers', 1);
  setGroupUnits(s, b, 'carapaceCrawlers', 1);
  for (const [z, col] of [[addSpawnZone(s), 6], [addSpawnZone(s), 8], [addSpawnZone(s), 10]] as const)
    for (let row = 0; row < 3; row++) setZoneHex(s, z, [col, row], true);
  return s;
};

describe('random monster groups and spawn zones', () => {
  it('a map with only random groups is playable', () => {
    expect(validateScenario(scenario())).toEqual({ ok: true, scenario: expect.anything() });
  });

  it('every group takes its own zone, and the zones vary between battles', () => {
    const s = scenario();
    const zoneOf = (c: Cell) => s.spawnZones!.findIndex((z) => z.hexes.some((h) => h[0] === c[0] && h[1] === c[1]));
    const seen = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const units = rollSpawns(s, createRng(seed));
      expect(units).toHaveLength(5);
      const za = new Set(units.slice(0, 3).map((u) => zoneOf(u.at)));
      const zb = new Set(units.slice(3).map((u) => zoneOf(u.at)));
      expect(za.size).toBe(1);
      expect(zb.size).toBe(1);
      expect([...za][0]).not.toBe([...zb][0]);
      expect([...za][0]).toBeGreaterThanOrEqual(0);
      seen.add(`${[...za][0]}${[...zb][0]}`);
    }
    expect(seen.size).toBe(6); // all 3x2 ways happen
  });

  it('spreads units evenly: one per hex while there is room, far apart', () => {
    const line: Cell[] = [0, 1, 2, 3, 4, 5, 6].map((c) => [c, 0]);
    const two = spreadOver(line, line.map(() => 3), 2, createRng(5))!;
    expect(Math.abs(two[0][0] - two[1][0])).toBeGreaterThanOrEqual(3);
    expect(spreadOver(line, line.map(() => 3), 1, createRng(5))).toEqual([[3, 0]]); // the middle
    const ten = spreadOver(line, line.map(() => 3), 10, createRng(5))!;
    const load = line.map((h) => ten.filter((c) => c[0] === h[0]).length);
    expect(Math.max(...load) - Math.min(...load)).toBe(1);
    expect(spreadOver(line, line.map(() => 1), 8, createRng(5))).toBeNull();
  });

  it('the battle gets plain monsters: no group names or zones', () => {
    const s = scenario();
    const st = scenarioToState(s, 7);
    expect(st.units.filter((u) => u.side === 'monsters')).toHaveLength(5);
    const text = JSON.stringify(viewFor(st, 'players')) + JSON.stringify(st);
    expect(text).not.toMatch(/Group 1|Zone 1|group1|zone1/);
  });

  it('checks groups against zones', () => {
    const s = scenario();
    s.spawnZones!.splice(1);
    expect(validateScenario(s)).toMatchObject({ ok: false, errors: ['2 monster groups need at least 2 spawn zones (there is 1)'] });
    const t = scenario();
    t.spawnZones![0].hexes = [[6, 0]];
    expect(validateScenario(t).ok).toBe(true); // one plain hex holds 3
    // Players in a zone hex take its room away.
    placeUnit(t, { force: 'force1' }, 'infantry', [6, 0]);
    expect(validateScenario(t)).toMatchObject({ ok: false, errors: ['Spawn zone "Zone 1" has room for 0 monsters, but group "Group 1" has 3'] });
    const u = scenario();
    u.spawnZones![1].hexes.push([6, 0]);
    expect(validateScenario(u)).toMatchObject({ ok: false, errors: ['Hex 6,0 is in two spawn zones'] });
    u.monsterGroups![0].units = [];
    expect(validateScenario(u)).toMatchObject({ ok: false, errors: expect.arrayContaining(['Monster group "Group 1" has no units']) });
  });

  it('editing: a hex moves between zones, water and resizing take hexes out', () => {
    const s = scenario();
    const [z1, z2] = s.spawnZones!;
    expect(setZoneHex(s, z2.id, [6, 0], true)).toBeNull();
    expect(z1.hexes).toHaveLength(2);
    expect(z2.hexes).toHaveLength(4);
    paintTerrain(s, [6, 1], 'water');
    expect(s.spawnZones![0].hexes).toEqual([[6, 2]]);
    expect(setZoneHex(s, z1.id, [6, 1], true)).toBe('No spawn zone on water');
    resizeMap(s, 9, 8);
    expect(s.spawnZones![2].hexes).toEqual([]);
    setGroupUnits(s, s.monsterGroups![0].id, 'crawlers', 0);
    expect(s.monsterGroups![0].units).toEqual([]);
    expect(setGroupUnits(s, s.monsterGroups![0].id, 'infantry', 1)).toBe('Only monsters can be in a monster group');
  });
});
