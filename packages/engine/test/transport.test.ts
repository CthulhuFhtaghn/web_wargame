import { describe, expect, it } from 'vitest';
import {
  RIVER_BRIDGEHEAD, createDemoBattle, newScenario, placeTemplate, reachableHexes, resolveTurn, scenarioToState, toBattleVictory, unitsIn,
  validateOrder, validateScenario, viewFor, visibleHexes, zocHexes, type GameState, type Order, type Unit,
} from '../src/index.ts';
import { UNIT_TYPES } from '../src/data.ts';

const unit = (id: string, type: string, q: number, r: number, extra: Partial<Unit> = {}): Unit => ({
  id, type, side: UNIT_TYPES[type].side, owner: UNIT_TYPES[type].side === 'players' ? 'alpha' : null, pos: { q, r }, hp: UNIT_TYPES[type].hp, ...extra,
});

const openBattle = (units: Unit[]): GameState => {
  const s = createDemoBattle(7);
  for (const k of Object.keys(s.map.tiles)) s.map.tiles[k] = 'plain';
  s.map.rivers = [];
  s.map.bridges = [];
  s.map.overlays = {};
  s.units = units;
  s.victory = toBattleVictory(undefined, s.units);
  return s;
};

const check = (s: GameState, id: string, order: Order) =>
  validateOrder(s.map, s.units, visibleHexes(s.map, s.units, 'players'), s.units.find((u) => u.id === id)!, order, s.orders);

const run = (s: GameState, orders: Record<string, Order>) => resolveTurn({ ...s, orders });

describe('transport', () => {
  it('infantry boards an adjacent APC at the end of the turn and then rides with it', () => {
    // A far-away monster keeps the battle going.
    const s = openBattle([unit('inf', 'motorized', 2, 2), unit('apc', 'apc', 3, 2), unit('m', 'crawlers', 12, 2)]);
    expect(check(s, 'inf', { kind: 'embark', transportId: 'apc' }).ok).toBe(true);
    const { state, events } = run(s, { inf: { kind: 'embark', transportId: 'apc' } });
    expect(events).toContainEqual({ type: 'embark', unitId: 'inf', transportId: 'apc', from: { q: 2, r: 2 }, to: { q: 3, r: 2 } });
    const inf = state.units.find((u) => u.id === 'inf')!;
    expect(inf.carriedBy).toBe('apc');
    expect(inf.pos).toEqual({ q: 3, r: 2 });
    // A passenger can't move or attack on its own.
    expect(reachableHexes(state.map, state.units, inf).cost.size).toBe(0);
    expect(check(state, 'inf', { kind: 'move', path: [{ q: 4, r: 2 }] }).ok).toBe(false);
    // The APC moves and takes it along.
    const next = run(state, { apc: { kind: 'move', path: [{ q: 4, r: 2 }, { q: 5, r: 2 }] } }).state;
    expect(next.units.find((u) => u.id === 'inf')!.pos).toEqual({ q: 5, r: 2 });
  });

  it('moves and unloads in the same turn, next to where the transport stops', () => {
    const s = openBattle([unit('apc', 'apc', 3, 2), unit('inf', 'motorized', 3, 2, { carriedBy: 'apc' }), unit('m', 'crawlers', 12, 2)]);
    s.orders = { apc: { kind: 'move', path: [{ q: 4, r: 2 }, { q: 5, r: 2 }] } };
    // (6,2) is next to the APC's destination, not to where it stands now.
    expect(check(s, 'inf', { kind: 'disembark', to: { q: 6, r: 2 } }).ok).toBe(true);
    expect(check(s, 'inf', { kind: 'disembark', to: { q: 8, r: 2 } }).ok).toBe(false);
    const { state, events } = run(s, { ...s.orders, inf: { kind: 'disembark', to: { q: 6, r: 2 } } });
    expect(events.find((e) => e.type === 'disembark')).toMatchObject({ unitId: 'inf', from: { q: 5, r: 2 }, to: { q: 6, r: 2 } });
    const inf = state.units.find((u) => u.id === 'inf')!;
    expect(inf.carriedBy).toBeUndefined();
    expect(inf.pos).toEqual({ q: 6, r: 2 });
  });

  it('capacity: an APC takes one battalion; the second one fails', () => {
    const s = openBattle([unit('apc', 'apc', 3, 2), unit('a', 'infantry', 2, 2), unit('b', 'infantry', 4, 2), unit('m', 'crawlers', 12, 2)]);
    const { state, events } = run(s, { a: { kind: 'embark', transportId: 'apc' }, b: { kind: 'embark', transportId: 'apc' } });
    expect(state.units.filter((u) => u.carriedBy === 'apc')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'transportFailed' && e.reason === 'full')).toHaveLength(1);
    // Validation already refuses boarding a full transport.
    const loaded = openBattle([unit('apc', 'apc', 3, 2), unit('a', 'infantry', 3, 2, { carriedBy: 'apc' }), unit('b', 'infantry', 4, 2)]);
    expect(check(loaded, 'b', { kind: 'embark', transportId: 'apc' })).toEqual({ ok: false, error: 'The transport is full' });
  });

  it('vehicles and artillery cannot ride; transports must be close', () => {
    const s = openBattle([unit('apc', 'apc', 3, 2), unit('lt', 'lightTanks', 2, 2), unit('inf', 'infantry', 6, 2)]);
    expect(check(s, 'lt', { kind: 'embark', transportId: 'apc' }).ok).toBe(false);
    expect(check(s, 'inf', { kind: 'embark', transportId: 'apc' })).toEqual({ ok: false, error: 'The transport must be in the same or an adjacent hex' });
  });

  it('standing order: own force only, or any friendly unit', () => {
    const s = openBattle([unit('apc', 'apc', 3, 2), unit('ally', 'infantry', 2, 2, { owner: 'bravo' }), unit('m', 'crawlers', 12, 2)]);
    expect(check(s, 'ally', { kind: 'embark', transportId: 'apc' })).toEqual({ ok: false, error: 'This transport takes only units of its own force' });
    s.units[0].stance = { returnFire: 'any', retreatAt: 0, passengers: 'any' };
    expect(check(s, 'ally', { kind: 'embark', transportId: 'apc' }).ok).toBe(true);
    const { state } = run(s, { ally: { kind: 'embark', transportId: 'apc' } });
    expect(state.units.find((u) => u.id === 'ally')!.carriedBy).toBe('apc');
  });

  it('passengers take no stacking slot, cast no ZOC, see nothing and are hidden from the enemy', () => {
    const s = openBattle([unit('apc', 'apc', 3, 2), unit('inf', 'infantry', 3, 2, { carriedBy: 'apc' }), unit('m', 'crawlers', 4, 2)]);
    // The monsters see the APC but not who is inside.
    const monsterView = viewFor(s, 'monsters');
    expect(monsterView.units.map((u) => u.id).sort()).toEqual(['apc', 'm']);
    expect(viewFor(s, 'players').units.map((u) => u.id)).toContain('inf');
    expect(zocHexes([s.units[1]], 'monsters').size).toBe(0);
    // Passengers can't be targeted.
    expect(validateOrder(s.map, monsterView.units.concat(s.units[1]), new Set(monsterView.visible), s.units[2], { kind: 'attack', targetId: 'inf' }).ok).toBe(false);
  });

  it('passengers suffer with their transport, and get out when it is destroyed', () => {
    const s = openBattle([unit('apc', 'apc', 3, 2), unit('inf', 'motorized', 3, 2, { carriedBy: 'apc' }), unit('h', 'hermitTank', 4, 2)]);
    let sawHit = false, sawKill = false;
    for (let seed = 1; seed < 80 && !(sawHit && sawKill); seed++) {
      const { state, events } = run({ ...s, rngState: seed }, { h: { kind: 'attack', targetId: 'apc', assault: true } });
      const apcLoss = events.filter((e) => e.type === 'attack' && e.targetId === 'apc').reduce((n, e) => n + (e.type === 'attack' ? e.damage : 0), 0);
      const lost = Math.min(6, apcLoss);
      const hit = events.find((e) => e.type === 'passengerHit');
      if (!lost) { expect(hit).toBeUndefined(); continue; }
      // Half of the transport's lost share: APC 6 HP, battalion 10 HP.
      const expected = Math.max(1, Math.round((10 * lost * 0.5) / 6));
      expect(hit).toMatchObject({ unitId: 'inf', transportId: 'apc', damage: expected });
      const inf = state.units.find((u) => u.id === 'inf')!;
      expect(inf.hp).toBe(10 - expected);
      sawHit = true;
      if (lost === 6) {
        expect(events.find((e) => e.type === 'bailOut')).toMatchObject({ unitId: 'inf', transportId: 'apc' });
        expect(inf.carriedBy).toBeUndefined();
        expect(inf.hp).toBe(5);
        sawKill = true;
      } else expect(inf.carriedBy).toBe('apc');
    }
    expect(sawHit && sawKill).toBe(true);
  });

  it('scenario: units marked aboard start inside a transport of their force; the bridgehead APCs carry motorized infantry', () => {
    const state = scenarioToState(RIVER_BRIDGEHEAD, 1);
    const riders = state.units.filter((u) => u.carriedBy);
    expect(riders).toHaveLength(2);
    for (const r of riders) {
      expect(r.type).toBe('motorized');
      const t = state.units.find((u) => u.id === r.carriedBy)!;
      expect(t.type).toBe('apc');
      expect(t.pos).toEqual(r.pos);
    }
    const bad = structuredClone(RIVER_BRIDGEHEAD);
    bad.forces[0].units[0].aboard = true; // infantry with no transport in its hex
    expect(validateScenario(bad).ok).toBe(false);
  });

  it('editor template: Motorized Group puts each rifle battalion into its APC', () => {
    const s = newScenario(10, 10);
    expect(placeTemplate(s, 'motorizedRecon', [4, 4], 'new')).toEqual({ force: 'force1' });
    expect(s.forces[0].units.filter((u) => u.aboard).map((u) => u.type)).toEqual(['motorized', 'motorized']);
    // Passengers take no place: both APCs with their riders fit in the clicked hex.
    expect(unitsIn(s, [4, 4]).map((x) => x.unit.type)).toEqual(['apc', 'motorized', 'apc', 'motorized']);
    expect(validateScenario({ ...s, monsters: [{ type: 'crawlers', at: [9, 9] }] }).ok).toBe(true);
  });
});
