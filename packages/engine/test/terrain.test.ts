import { describe, expect, it } from 'vitest';
import {
  RIVER_BRIDGEHEAD, cellToHex, coverFor, createDemoBattle, expectedDamage, gameMapToScenarioMap, hasLineOfSight, hexKey, newScenario, paintTerrain,
  reachableHexes, resizeMap, scenarioMapToGameMap, setOverlay, stepCost, toBattleVictory, validateScenario, whyCantStep,
  type GameState, type Unit,
} from '../src/index.ts';

const unit = (id: string, type: string, side: Unit['side'], q: number, r: number, hp = 6): Unit => ({
  id, type, side, owner: side === 'players' ? 'p' : null, pos: { q, r }, hp,
});

/** All-plain demo map without rivers or overlays. */
const openBattle = (units: Unit[]): GameState => {
  const s = createDemoBattle(7);
  for (const k of Object.keys(s.map.tiles)) s.map.tiles[k] = 'plain';
  s.map.rivers = [];
  s.map.bridges = [];
  s.map.overlays = {};
  s.units = units;
  s.victory = toBattleVictory(undefined, units);
  return s;
};

describe('city', () => {
  it('vehicles pay +1 MP to enter, foot units do not', () => {
    const s = openBattle([unit('i', 'infantry', 'players', 3, 5), unit('t', 'mediumTanks', 'players', 3, 6)]);
    s.map.tiles['4,5'] = 'city';
    s.map.tiles['4,6'] = 'city';
    expect(stepCost(s.map, s.units[0], { q: 3, r: 5 }, { q: 4, r: 5 })).toBe(1);
    expect(stepCost(s.map, s.units[1], { q: 3, r: 6 }, { q: 4, r: 6 })).toBe(2);
  });

  it('gives +20 cover to foot units but leaves vehicles worse off than in the open', () => {
    const s = openBattle([unit('i', 'infantry', 'players', 3, 5, 10), unit('t', 'mediumTanks', 'players', 3, 6, 8), unit('m', 'crawlers', 'monsters', 5, 5, 12)]);
    const [inf, tank] = s.units;
    expect(coverFor(s.map, inf)).toBe(0);
    s.map.tiles['3,5'] = 'city';
    s.map.tiles['3,6'] = 'city';
    expect(coverFor(s.map, inf)).toBe(20);
    expect(coverFor(s.map, tank)).toBe(-10);
  });

  it('blocks line of sight like a forest', () => {
    const s = openBattle([]);
    expect(hasLineOfSight(s.map, { q: 2, r: 5 }, { q: 4, r: 5 })).toBe(true);
    s.map.tiles['3,5'] = 'city';
    expect(hasLineOfSight(s.map, { q: 2, r: 5 }, { q: 4, r: 5 })).toBe(false);
    s.map.tiles['2,5'] = 'hills';
    expect(hasLineOfSight(s.map, { q: 2, r: 5 }, { q: 4, r: 5 })).toBe(true);
  });

  it('player infantry fights better at close quarters in a city', () => {
    const s = openBattle([unit('i', 'infantry', 'players', 3, 5, 10), unit('m', 'crawlers', 'monsters', 4, 5, 12)]);
    const [inf, m] = s.units;
    s.map.tiles['4,5'] = 'city';
    const fire = expectedDamage(inf, m, s.map, false);
    const assault = expectedDamage(inf, m, s.map, false, true);
    s.map.tiles['4,5'] = 'plain';
    s.map.overlays['4,5'] = ['fortification']; // the same +20 cover, but no city
    expect(expectedDamage(inf, m, s.map, false)).toBeCloseTo(fire);
    expect(expectedDamage(inf, m, s.map, false, true)).toBeLessThan(assault);
  });
});

describe('swamp', () => {
  it('vehicles cannot enter, foot units pay 2 MP; no cover', () => {
    const s = openBattle([unit('i', 'infantry', 'players', 3, 5, 10), unit('t', 'lightTanks', 'players', 3, 6, 8)]);
    s.map.tiles['4,5'] = 'swamp';
    s.map.tiles['4,6'] = 'swamp';
    expect(stepCost(s.map, s.units[0], { q: 3, r: 5 }, { q: 4, r: 5 })).toBe(2);
    expect(stepCost(s.map, s.units[1], { q: 3, r: 6 }, { q: 4, r: 6 })).toBe(Infinity);
    expect(whyCantStep(s.map, s.units, s.units[1], { q: 4, r: 6 })).toBe('Vehicles cross a swamp only by road');
    expect(coverFor(s.map, { ...s.units[0], pos: { q: 4, r: 5 } })).toBe(0);
    expect(hasLineOfSight(s.map, { q: 3, r: 5 }, { q: 5, r: 5 })).toBe(true);
  });
});

describe('overlays', () => {
  it('a road halves the cost from one road hex to the next, whatever the terrain', () => {
    const s = openBattle([unit('i', 'infantry', 'players', 2, 5, 10), unit('t', 'lightTanks', 'players', 2, 5, 8)]);
    for (let q = 2; q <= 6; q++) s.map.overlays[`${q},5`] = ['road'];
    s.map.tiles['4,5'] = 'swamp';
    const reach = reachableHexes(s.map, [s.units[0]], s.units[0]);
    expect(reach.cost.get('6,5')).toBe(2); // 4 road steps with 2 MP
    expect(reach.cost.get('3,4')).toBe(1); // off the road: normal cost
    // The tank crosses the swamp along the road but can't step off into it.
    expect(stepCost(s.map, s.units[1], { q: 3, r: 5 }, { q: 4, r: 5 })).toBe(0.5);
    expect(stepCost(s.map, s.units[1], { q: 3, r: 4 }, { q: 4, r: 5 })).toBe(Infinity);
  });

  it('fortification +20 and village +10 add to the terrain cover', () => {
    const s = openBattle([unit('i', 'infantry', 'players', 3, 5, 10)]);
    s.map.tiles['3,5'] = 'forest';
    s.map.overlays['3,5'] = ['fortification'];
    expect(coverFor(s.map, s.units[0])).toBe(50);
    s.map.overlays['3,5'] = ['fortification', 'village', 'road'];
    expect(coverFor(s.map, s.units[0])).toBe(60);
  });

  it('a village blocks line of sight, but not for a unit on hills', () => {
    const s = openBattle([]);
    s.map.overlays['3,5'] = ['village'];
    expect(hasLineOfSight(s.map, { q: 2, r: 5 }, { q: 4, r: 5 })).toBe(false);
    s.map.tiles['4,5'] = 'hills';
    expect(hasLineOfSight(s.map, { q: 2, r: 5 }, { q: 4, r: 5 })).toBe(true);
    // A village on hills still blocks like hills.
    s.map.tiles['3,5'] = 'hills';
    expect(hasLineOfSight(s.map, { q: 2, r: 5 }, { q: 4, r: 5 })).toBe(false);
  });
});

describe('overlays in scenario files', () => {
  it('survive a round trip and are checked', () => {
    const s = newScenario(4, 3);
    s.forces[0].units.push({ type: 'infantry', at: [0, 0] });
    s.monsters.push({ type: 'crawlers', at: [3, 2] });
    expect(setOverlay(s, [1, 1], 'road', true)).toBe(null);
    setOverlay(s, [2, 1], 'road', true);
    setOverlay(s, [2, 1], 'village', true);
    expect(validateScenario(s).ok).toBe(true);
    const map = scenarioMapToGameMap(s.map);
    expect(map.overlays[hexKey(cellToHex([2, 1]))]).toEqual(['road', 'village']);
    expect(gameMapToScenarioMap(map).overlays).toEqual({ road: [[1, 1], [2, 1]], village: [[2, 1]] });

    const bad = structuredClone(s);
    bad.map.overlays = { road: [[1, 1], [1, 1], [9, 9]], tower: [[0, 0]] } as unknown as typeof bad.map.overlays;
    paintTerrain(bad, [0, 2], 'water');
    bad.map.overlays!.village = [[0, 2]];
    const res = validateScenario(bad);
    expect(res.ok ? [] : res.errors).toEqual([
      'Overlay road: hex 1,1 is listed twice',
      'Overlay road: hex [9,9] is off the map',
      'Unknown overlay "tower"',
      'Overlay village: hex 0,2 is water',
    ]);
  });

  it('the editor keeps them off water and off the map', () => {
    const s = newScenario(4, 3);
    setOverlay(s, [1, 1], 'fortification', true);
    setOverlay(s, [3, 2], 'road', true);
    paintTerrain(s, [1, 1], 'water');
    expect(s.map.overlays).toEqual({ road: [[3, 2]] });
    expect(setOverlay(s, [1, 1], 'road', true)).toBe('No road on water');
    resizeMap(s, 3, 3);
    expect(s.map.overlays).toBeUndefined();
    expect(setOverlay(s, [0, 0], 'road', false)).toBe(null);
  });

  it('the test map: roads lead from the town over both bridges', () => {
    const s = createDemoBattle(1);
    const roads = new Set(Object.entries(s.map.overlays).filter(([, l]) => l.includes('road')).map(([k]) => k));
    const tank = { ...s.units.find((u) => u.type === 'mediumTanks')! };
    // Walk the road network from the hospital town; every bridge end must be reached along roads only.
    const start = hexKey(cellToHex([1, 7]));
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const k = queue.pop()!;
      const [q, r] = k.split(',').map(Number);
      for (const n of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]].map(([dq, dr]) => `${q + dq},${r + dr}`)) {
        if (!roads.has(n) || seen.has(n)) continue;
        const [nq, nr] = n.split(',').map(Number);
        if (stepCost(s.map, tank, { q, r }, { q: nq, r: nr }) !== 0.5) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    for (const b of s.map.bridges) for (const end of b.split('|')) expect(seen.has(end), end).toBe(true);
    expect(RIVER_BRIDGEHEAD.map.overlays?.road?.length).toBe(roads.size);
  });
});

describe('the test map', () => {
  it('starts with every monster on the east half', () => {
    for (const m of RIVER_BRIDGEHEAD.monsters) expect(m.at[0], m.type).toBeGreaterThanOrEqual(RIVER_BRIDGEHEAD.map.width / 2);
  });
});
