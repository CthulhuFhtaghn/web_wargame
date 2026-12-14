import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SCENARIOS, FORCE_TEMPLATES, RIVER_BRIDGEHEAD, TWO_RIVERS, createDemoBattle, edgeKey, edgeKeyToRef, edgeRefToKey, gameMapToScenarioMap, offsetToAxial,
  scenarioMapToGameMap, scenarioToState, validateScenario, type ScenarioFile,
} from '../src/index.ts';

/** A small valid scenario to break in each test. */
const small = (): ScenarioFile => ({
  format: 'wargame-scenario',
  version: 1,
  name: 'Test',
  map: {
    width: 4,
    height: 3,
    terrain: ['..f.', '.h~.', '....'],
    rivers: [[1, 0, 'E'], [1, 0, 'SE']],
    bridges: [[1, 0, 'E']],
  },
  forces: [
    { id: 'north', name: 'North', units: [{ type: 'infantry', at: [0, 0] }, { type: 'recon', at: [0, 0], hp: 3 }] },
    { id: 'south', name: 'South', units: [{ type: 'mediumTanks', at: [0, 2], stance: { returnFire: 'heavy', retreatAt: 50 } }] },
  ],
  monsters: [{ type: 'crawlers', at: [3, 1] }],
});

const errorsOf = (s: unknown) => {
  const r = validateScenario(s);
  return r.ok ? [] : r.errors;
};

describe('scenario files', () => {
  it('the built-in Two Rivers is valid: six template groups defend the town', () => {
    expect(validateScenario(TWO_RIVERS).ok).toBe(true);
    expect(TWO_RIVERS.forces).toHaveLength(6);
    for (const f of TWO_RIVERS.forces) {
      const t = FORCE_TEMPLATES.find((x) => x.name === f.name.replace(/ \d+$/, ''));
      expect(t, f.name).toBeDefined();
      expect(f.units.map((u) => u.type).sort()).toEqual([...t!.units].sort());
    }
    // Two weak crawlers between the rivers stand fixed; four random groups take the four spawn zones in the east.
    expect(TWO_RIVERS.monsters).toHaveLength(2);
    expect(TWO_RIVERS.monsterGroups).toHaveLength(4);
    expect(TWO_RIVERS.spawnZones).toHaveLength(4);
    const s = scenarioToState(TWO_RIVERS, 1);
    expect(s.units.filter((u) => u.side === 'monsters')).toHaveLength(24);
    expect(s.map.bridges).toHaveLength(3);
    expect(BUILTIN_SCENARIOS.twoRivers).toBe(TWO_RIVERS);
  });

  it('the built-in River Bridgehead is valid and keeps its map', () => {
    expect(validateScenario(RIVER_BRIDGEHEAD).ok).toBe(true);
    const s = createDemoBattle(1);
    expect(s.map.width).toBe(16);
    expect(s.map.bridges).toHaveLength(2);
    // Every player force is one of the force templates, unit for unit.
    expect(RIVER_BRIDGEHEAD.forces).toHaveLength(FORCE_TEMPLATES.length);
    for (const f of RIVER_BRIDGEHEAD.forces) {
      const t = FORCE_TEMPLATES.find((x) => x.name === f.name);
      expect(t, f.name).toBeDefined();
      expect(f.units.map((u) => u.type).sort()).toEqual([...t!.units].sort());
    }
    // It shows every terrain and overlay.
    expect(new Set(Object.values(s.map.tiles))).toEqual(new Set(['plain', 'forest', 'hills', 'city', 'swamp']));
    expect(new Set(Object.values(s.map.overlays).flat())).toEqual(new Set(['road', 'fortification', 'village']));
  });

  it('edges have one canonical spelling and survive a round trip', () => {
    const a = offsetToAxial(2, 1);
    const w = offsetToAxial(1, 1);
    expect(edgeKeyToRef(edgeKey(a, w))).toEqual([1, 1, 'E']);
    for (const ref of [[0, 0, 'E'], [3, 2, 'SE'], [2, 1, 'SW']] as const) {
      expect(edgeKeyToRef(edgeRefToKey([...ref]))).toEqual([...ref]);
    }
  });

  it('the map converts to the engine map and back unchanged', () => {
    const m = RIVER_BRIDGEHEAD.map;
    expect(gameMapToScenarioMap(scenarioMapToGameMap(m))).toEqual(m);
  });

  it('builds the battle: one slot per force, owners, ids, hp and stance', () => {
    const s = scenarioToState(small(), 3);
    expect(s.slots).toEqual([{ id: 'north', name: 'North' }, { id: 'south', name: 'South' }]);
    expect(s.units.map((u) => [u.id, u.owner, u.side])).toEqual([
      ['p1', 'north', 'players'], ['p2', 'north', 'players'], ['p3', 'south', 'players'], ['m4', null, 'monsters'],
    ]);
    expect(s.units[0].hp).toBe(10);
    expect(s.units[1].hp).toBe(3);
    expect(s.units[2].stance).toEqual({ returnFire: 'heavy', retreatAt: 50, passengers: 'own' });
    expect(s.map.tiles['1,1']).toBe('hills');
    expect(s.rngState).toBe(3);
  });

  it('accepts the small scenario and a single force', () => {
    expect(errorsOf(small())).toEqual([]);
    const one = small();
    one.forces = [one.forces[0]];
    expect(errorsOf(one)).toEqual([]);
  });

  it('rejects broken maps', () => {
    const wrongRow = small();
    wrongRow.map.terrain[1] = '.h';
    expect(errorsOf(wrongRow)).toEqual(['Terrain row 1 must be 4 characters long']);
    const badChar = small();
    badChar.map.terrain[0] = '..x.';
    expect(errorsOf(badChar)).toEqual(['Unknown terrain "x" at 2,0']);
    const bridge = small();
    bridge.map.bridges = [[0, 2, 'E']];
    expect(errorsOf(bridge)).toEqual(['Bridge 0,2,E is not on a river']);
    const offEdge = small();
    offEdge.map.rivers.push([3, 0, 'E']);
    expect(errorsOf(offEdge)).toEqual(['River edge 3,0,E is off the map']);
    expect(errorsOf({ ...small(), format: 'other' })).toEqual(['format must be "wargame-scenario"']);
    expect(validateScenario(small(), { maxHexes: 10 })).toEqual({ ok: false, errors: ['Map is too big: 4x3 (at most 10 hexes)'] });
  });

  it('rejects bad units and forces', () => {
    const s = small();
    s.forces[0].units.push({ type: 'antiTank', at: [0, 0] }, { type: 'mortars', at: [0, 0] }, { type: 'crawlers', at: [1, 0] });
    s.forces[1].units.push({ type: 'infantry', at: [2, 1] }, { type: 'infantry', at: [9, 9] }, { type: 'nope', at: [0, 1] });
    s.monsters.push({ type: 'crawlers', at: [0, 2] }, { type: 'hermitTank', at: [3, 1], hp: 99 });
    expect(errorsOf(s)).toEqual([
      'Too many units in hex 0,0: plain holds 3',
      'Force "North": Crawlers belongs to the monsters, not the players',
      'Force "South": Infantry Battalion at 2,1 stands on water',
      'Force "South": Infantry Battalion is off the map ([9,9])',
      'Force "South": unknown unit type "nope"',
      'Players and monsters share hex 0,2',
      'Monsters: hp must be 1..12',
    ]);
    const forces = small();
    forces.forces[1].id = 'north';
    forces.forces.push({ id: 'x', name: 'Empty', units: [] });
    expect(errorsOf(forces)).toEqual(['Force "South": id "north" is used twice', 'Force "Empty" has no units']);
    expect(errorsOf({ ...small(), forces: [], monsters: [] })).toEqual(['At least one player force is required', 'At least one monster is required']);
  });

  it('checks objectives', () => {
    const ok = small();
    ok.victory = {
      turnLimit: 10,
      objectives: [
        { kind: 'destroyAll' },
        { kind: 'hold', name: 'Bridge', hexes: [[2, 0], [3, 0]], count: 1, atEnd: true },
        { kind: 'protect', hexes: [[0, 1]] },
        { kind: 'survive', minUnits: 2 },
      ],
    };
    expect(errorsOf(ok)).toEqual([]);
    const bad = small();
    bad.victory = {
      objectives: [
        { kind: 'hold', name: 'Lake', hexes: [[2, 1], [5, 5]], count: 3, atEnd: true },
        { kind: 'survive' },
        { kind: 'capture' } as never,
      ],
    };
    expect(errorsOf(bad)).toEqual([
      'Objective "Lake": hex 2,1 is water',
      'Objective "Lake": hex [5,5] is off the map',
      'Objective "Lake": count must be from 1 to the number of hexes',
      'Objective "Lake": "hold until the end" needs a turn limit',
      'Objective 2: "survive" needs a turn limit',
      'Objective 3: unknown kind "capture"',
    ]);
  });
});
