import { describe, expect, it } from 'vitest';
import {
  RIVER_BRIDGEHEAD, coverFor, gameMapToScenarioMap, hitChance, keyPointAt, moveKeyPoint, offsetToAxial, placeKeyPoint, planMonsterOrders, removeKeyPoint,
  resizeMap, resolveTurn, scenarioMapToGameMap, scenarioToState, shotContext, toggleCaptureKeyPoint, validateScenario, visibleHexes, visionOf, WEAPONS,
  type GameState, type Objective, type ScenarioFile, type ScenarioKeyPoint,
} from '../src/index.ts';

/** Open 8x5 plain map; infantry at 0,2, crawlers far east at 7,2; key points as given. */
const scenario = (keyPoints: ScenarioKeyPoint[], objectives: Objective[] = [{ kind: 'destroyAll' }], turnLimit?: number): ScenarioFile => ({
  format: 'wargame-scenario',
  version: 1,
  name: 'T',
  map: { width: 8, height: 5, terrain: Array(5).fill('........'), rivers: [], bridges: [], keyPoints },
  forces: [{ id: 'a', name: 'A', units: [{ type: 'infantry', at: [0, 2], hp: 6 }] }],
  monsters: [{ type: 'crawlers', at: [7, 2] }],
  victory: { objectives, ...(turnLimit ? { turnLimit } : {}) },
});
const battle = (...args: Parameters<typeof scenario>): GameState => scenarioToState(scenario(...args), 1);
const unit = (s: GameState, side: 'players' | 'monsters') => s.units.find((u) => u.side === side)!;
const errorsOf = (json: unknown) => { const r = validateScenario(json); return r.ok ? [] : r.errors; };

describe('key points', () => {
  it('load from the scenario file and save back unchanged', () => {
    const kp: ScenarioKeyPoint[] = [
      { id: 'h', kind: 'hospital', name: 'Hospital', at: [3, 1], control: 'players', description: 'Doctors' },
      { id: 't', kind: 'tower', name: 'Tower', at: [5, 3] },
    ];
    const s = scenario(kp);
    expect(errorsOf(s)).toEqual([]);
    const map = scenarioMapToGameMap(s.map);
    expect(keyPointAt(map, offsetToAxial(3, 1))).toMatchObject({ id: 'h', control: 'players', description: 'Doctors' });
    expect(keyPointAt(map, offsetToAxial(5, 3))?.control).toBeNull();
    expect(gameMapToScenarioMap(map).keyPoints).toEqual(kp);
  });

  it('are checked by the validator', () => {
    const s = scenario([
      { id: 'a', kind: 'hospital', name: 'A', at: [3, 1] },
      { id: 'a', kind: 'castle' as never, name: '', at: [3, 1] },
      { id: 'c', kind: 'tower', name: 'C', at: [9, 9], image: 'javascript:alert(1)' },
    ], [{ kind: 'capture', keyPoints: ['a', 'zzz'] }]);
    expect(errorsOf(s)).toEqual([
      'Key point 2: id "a" is used twice',
      'Key point 2: unknown kind "castle"',
      'Key point 2: name is required',
      'Key point 2: hex 3,1 already has a key point',
      'Key point "C" is off the map ([9,9])',
      'Key point "C": picture must be a PNG, JPEG, WebP or GIF image of at most 400 KB',
      'Objective 1: no key point with id "zzz"',
    ]);
    const img = scenario([{ id: 'a', kind: 'depot', name: 'A', at: [1, 1], image: 'data:image/png;base64,iVBORw0KGgo=' }]);
    expect(errorsOf(img)).toEqual([]);
  });

  it('are captured by the side that alone stands in the hex at the end of a turn, and stay captured after leaving', () => {
    const s = battle([{ id: 't', kind: 'tower', name: 'T', at: [1, 2] }]);
    const inf = unit(s, 'players');
    s.orders[inf.id] = { kind: 'move', path: [offsetToAxial(1, 2)] };
    let r = resolveTurn(s);
    expect(r.events).toContainEqual({ type: 'capture', keyPointId: 't', side: 'players', from: null });
    expect(r.state.map.keyPoints![0].control).toBe('players');
    const s2 = r.state;
    s2.orders[inf.id] = { kind: 'move', path: [offsetToAxial(0, 2)] };
    r = resolveTurn(s2);
    expect(r.state.map.keyPoints![0].control).toBe('players');
    expect(r.events.some((e) => e.type === 'capture')).toBe(false);
  });

  it('give their effects only to player units in a point the players hold', () => {
    const s = battle([{ id: 'c', kind: 'command', name: 'HQ', at: [0, 2] }, { id: 'd', kind: 'depot', name: 'D', at: [7, 2], control: 'monsters' }]);
    const inf = unit(s, 'players'), mon = unit(s, 'monsters');
    expect(coverFor(s.map, inf)).toBe(0);
    expect(visionOf(s.map, inf)).toBe(1);
    s.map.keyPoints![0].control = 'players';
    expect(coverFor(s.map, inf)).toBe(10);
    expect(visionOf(s.map, inf)).toBe(2);
    expect(visibleHexes(s.map, s.units, 'players').has('1,2')).toBe(true); // offset 2,2: 2 hexes away, seen only with the bonus
    // Monsters hold the depot but get no accuracy from it.
    expect(shotContext(s.map, mon, inf, false).accuracyBonus).toBeUndefined();
    // A player unit firing from a held depot does.
    s.map.keyPoints![1].control = 'players';
    inf.pos = offsetToAxial(7, 2);
    mon.pos = offsetToAxial(6, 2);
    const ctx = shotContext(s.map, inf, mon, false);
    expect(ctx.accuracyBonus).toBe(10);
    expect(hitChance(WEAPONS.rifles, mon, ctx)).toBeGreaterThan(hitChance(WEAPONS.rifles, mon, { ...ctx, accuracyBonus: 0 }));
  });

  it('heal player units in a held hospital, up to their maximum', () => {
    const s = battle([{ id: 'h', kind: 'hospital', name: 'H', at: [0, 2], control: 'players' }]);
    let r = resolveTurn(s);
    expect(r.events).toContainEqual({ type: 'heal', unitId: unit(s, 'players').id, amount: 1, keyPointId: 'h' });
    expect(unit(r.state, 'players').hp).toBe(7);
    for (let i = 0; i < 5; i++) r = resolveTurn(r.state);
    expect(unit(r.state, 'players').hp).toBe(10);
    expect(r.events.some((e) => e.type === 'heal')).toBe(false);
  });

  it('count for capture objectives, and monsters head for them', () => {
    const s = battle([{ id: 'x', kind: 'mission', name: 'Radio', at: [3, 0] }], [{ kind: 'capture', keyPoints: ['x'] }]);
    const orders = planMonsterOrders(s);
    const m = unit(s, 'monsters');
    const path = (orders[m.id] as { path: { q: number; r: number }[] }).path;
    expect(path.length).toBeGreaterThan(0);
    s.map.keyPoints![0].control = 'players';
    const r = resolveTurn(s);
    expect(r.state.victory.objectives[0].status).toBe('met');
    expect(r.state.status).toBe('won');
  });

  it('ship on the test map', () => {
    expect(RIVER_BRIDGEHEAD.map.keyPoints?.map((k) => k.kind)).toEqual(['hospital', 'command', 'tower', 'depot']);
  });
});

describe('key points in the editor', () => {
  it('place, move and remove, and capture objectives follow', () => {
    const s = scenario([], [{ kind: 'capture', keyPoints: [] }], 5);
    delete s.map.keyPoints;
    expect(placeKeyPoint(s, [2, 2], 'tower')).toBeNull();
    expect(placeKeyPoint(s, [2, 2], 'depot')).toBe('This hex already has a key point');
    expect(placeKeyPoint(s, [3, 2], 'depot')).toBeNull();
    expect(s.map.keyPoints!.map((k) => k.id)).toEqual(['kp1', 'kp2']);
    expect(toggleCaptureKeyPoint(s, 0, 'kp1')).toBe(true);
    expect(toggleCaptureKeyPoint(s, 0, 'kp2')).toBe(true);
    expect(moveKeyPoint(s, [2, 2], [3, 2])).toBe('That hex already has a key point');
    expect(moveKeyPoint(s, [2, 2], [7, 4])).toBeNull();
    expect(removeKeyPoint(s, [3, 2])).toBe(true);
    expect((s.victory!.objectives[0] as { keyPoints: string[] }).keyPoints).toEqual(['kp1']);
    resizeMap(s, 5, 5);
    expect(s.map.keyPoints).toBeUndefined();
    expect((s.victory!.objectives[0] as { keyPoints: string[] }).keyPoints).toEqual([]);
  });
});
