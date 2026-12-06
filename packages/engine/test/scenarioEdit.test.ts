import { describe, expect, it } from 'vitest';
import {
  addForce, addObjective, fillTerrain, moveUnit, newScenario, paintTerrain, placeUnit, removeForce, resizeMap, setRiver,
  toggleBridge, toggleObjectiveHex, unitsIn, validateScenario, brushCells, changeForce,
} from '../src/index.ts';

describe('scenario editing', () => {
  it('a new map has the size and terrain asked for', () => {
    const s = newScenario(5, 3, 'forest');
    expect(s.map.terrain).toEqual(['fffff', 'fffff', 'fffff']);
    // Still needs units: the editor shows these as problems.
    expect(validateScenario(s)).toEqual({ ok: false, errors: ['Force "Force 1" has no units', 'At least one monster is required'] });
  });

  it('paints, brushes and fills terrain', () => {
    const s = newScenario(5, 3);
    expect(paintTerrain(s, [2, 1], 'hills')).toBe(true);
    expect(paintTerrain(s, [2, 1], 'hills')).toBe(false);
    expect(s.map.terrain[1]).toBe('..h..');
    expect(brushCells(s, [0, 0], 3)).toHaveLength(3); // corner: hex + 2 neighbours on the map
    // Wall of water splits the map; fill only reaches its own side.
    for (let r = 0; r < 3; r++) paintTerrain(s, [3, r], 'water');
    expect(fillTerrain(s, [0, 0], 'forest')).toBe(8);
    expect(s.map.terrain).toEqual(['fff~.', 'ffh~.', 'fff~.']);
  });

  it('rivers and bridges: a bridge needs a river and goes with it', () => {
    const s = newScenario(4, 3);
    expect(toggleBridge(s, [1, 1, 'E'])).toBe('A bridge can only cross a river');
    setRiver(s, [1, 1, 'E'], true);
    expect(toggleBridge(s, [1, 1, 'E'])).toBe(null);
    expect(s.map.bridges).toEqual([[1, 1, 'E']]);
    setRiver(s, [1, 1, 'E'], false);
    expect(s.map).toMatchObject({ rivers: [], bridges: [] });
  });

  it('places and moves units with stack and side checks', () => {
    const s = newScenario(4, 3);
    paintTerrain(s, [3, 0], 'water');
    expect(placeUnit(s, { force: 'force1' }, 'infantry', [0, 0])).toBe(null);
    expect(placeUnit(s, { force: 'force1' }, 'crawlers', [1, 0])).toBe('Crawlers belongs to the monsters');
    expect(placeUnit(s, 'monsters', 'crawlers', [0, 0])).toBe('Players and monsters cannot share a hex');
    expect(placeUnit(s, 'monsters', 'crawlers', [3, 0])).toBe("Units can't stand on water");
    paintTerrain(s, [1, 1], 'forest');
    placeUnit(s, { force: 'force1' }, 'recon', [1, 1]);
    placeUnit(s, { force: 'force1' }, 'recon', [1, 1]);
    expect(placeUnit(s, { force: 'force1' }, 'recon', [1, 1])).toBe('This hex is full: forest holds 2');
    expect(moveUnit(s, { owner: { force: 'force1' }, index: 0 }, [1, 1])).toBe('This hex is full: forest holds 2');
    expect(moveUnit(s, { owner: { force: 'force1' }, index: 0 }, [2, 2])).toBe(null);
    expect(unitsIn(s, [2, 2]).map((x) => x.unit.type)).toEqual(['infantry']);
    placeUnit(s, 'monsters', 'crawlers', [3, 2]);
    expect(validateScenario(s).ok).toBe(true);
  });

  it('forces: add, give a unit to another force, delete', () => {
    const s = newScenario(4, 3);
    placeUnit(s, { force: 'force1' }, 'infantry', [0, 0]);
    const id = addForce(s);
    expect(id).toBe('force2');
    expect(changeForce(s, { owner: { force: 'force1' }, index: 0 }, 'force2')).toEqual({ owner: { force: 'force2' }, index: 0 });
    removeForce(s, 'force2', 'force1');
    expect(s.forces).toHaveLength(1);
    expect(s.forces[0].units).toHaveLength(1);
  });

  it('objectives: toggle hexes; survive adds a turn limit', () => {
    const s = newScenario(4, 3);
    const i = addObjective(s, 'hold');
    toggleObjectiveHex(s, i, [1, 1]);
    toggleObjectiveHex(s, i, [2, 1]);
    toggleObjectiveHex(s, i, [1, 1]);
    expect(s.victory!.objectives[i]).toMatchObject({ kind: 'hold', hexes: [[2, 1]] });
    addObjective(s, 'survive');
    expect(s.victory!.turnLimit).toBe(10);
  });

  it('resizing drops what falls off the map', () => {
    const s = newScenario(6, 4);
    placeUnit(s, { force: 'force1' }, 'infantry', [5, 3]);
    placeUnit(s, { force: 'force1' }, 'infantry', [0, 0]);
    setRiver(s, [4, 1, 'E'], true);
    setRiver(s, [1, 1, 'E'], true);
    const o = addObjective(s, 'protect');
    toggleObjectiveHex(s, o, [5, 0]);
    expect(resizeMap(s, 5, 3)).toBe(1);
    expect(s.map.terrain).toEqual(['.....', '.....', '.....']);
    expect(s.map.rivers).toEqual([[1, 1, 'E']]);
    expect(s.victory!.objectives[o]).toMatchObject({ hexes: [] });
    resizeMap(s, 7, 4, 'hills');
    expect(s.map.terrain).toEqual(['.....hh', '.....hh', '.....hh', 'hhhhhhh']);
  });
});
