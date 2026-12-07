import { describe, expect, it } from 'vitest';
import { FORCE_TEMPLATES, FORCE_TEMPLATE_KINDS, UNIT_TYPES, newScenario, paintTerrain, placeTemplate, placeUnit, unitsIn } from '../src/index.ts';

describe('force templates', () => {
  it('every template has a known kind and only player units', () => {
    for (const t of FORCE_TEMPLATES) {
      expect(FORCE_TEMPLATE_KINDS.map((k) => k.id)).toContain(t.kind);
      expect(t.units.length).toBeGreaterThan(0);
      for (const u of t.units) expect(UNIT_TYPES[u]?.side).toBe('players');
    }
    expect(new Set(FORCE_TEMPLATES.map((t) => t.id)).size).toBe(FORCE_TEMPLATES.length);
  });

  it('places a template as a new force, reusing the untouched default force', () => {
    const s = newScenario(8, 8);
    expect(placeTemplate(s, 'rifleAt', [3, 3], 'new')).toEqual({ force: 'force1' });
    expect(s.forces).toHaveLength(1);
    expect(s.forces[0].name).toBe('Rifle Group (AT)');
    expect(s.forces[0].units.map((u) => u.type)).toEqual(['infantry', 'infantry', 'infantry', 'antiTank']);
    // Plain holds 3: the clicked hex is full, the 4th unit goes next door.
    expect(unitsIn(s, [3, 3])).toHaveLength(3);
    // A second one gets its own force and a numbered name.
    expect(placeTemplate(s, 'rifleAt', [6, 6], 'new')).toEqual({ force: 'force2' });
    expect(s.forces[1].name).toBe('Rifle Group (AT) 2');
  });

  it('adds to an existing force and spreads one unit per hex', () => {
    const s = newScenario(8, 8);
    placeUnit(s, { force: 'force1' }, 'recon', [0, 0]);
    expect(placeTemplate(s, 'artilleryGroup', [4, 4], 'force1', 'spread')).toEqual({ force: 'force1' });
    expect(s.forces[0].name).toBe('Force 1');
    expect(s.forces[0].units).toHaveLength(3);
    expect(unitsIn(s, [4, 4])).toHaveLength(1);
  });

  it('places nothing when there is no room, and skips water and monsters', () => {
    const s = newScenario(2, 1);
    paintTerrain(s, [1, 0], 'water');
    expect(placeTemplate(s, 'rifleAt', [0, 0], 'new')).toEqual({ error: 'No room for Rifle Group (AT) here: it needs 4 places near this hex' });
    expect(s.forces).toEqual([{ id: 'force1', name: 'Force 1', units: [] }]);
    const m = newScenario(3, 1);
    placeUnit(m, 'monsters', 'crawlers', [1, 0]);
    expect(placeTemplate(m, 'artilleryGroup', [1, 0], 'new', 'spread')).toEqual({ force: 'force1' });
    expect(unitsIn(m, [1, 0])).toHaveLength(1);
    expect(m.forces[0].units.map((u) => u.at.join()).sort()).toEqual(['0,0', '2,0']);
  });
});
