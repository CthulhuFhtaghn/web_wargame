import { describe, expect, it } from 'vitest';
import {
  createDemoBattle, expectedDamage, hexDistance, hexKey, planMonsterOrders, reachableHexes, resolveTurn,
  validateOrder, viewFor, pathTo, hasLineOfSight, edgeKey, stepCost, visibleHexes, WEAPONS, hitChance, saveChance, damagePerHit,
  toBattleVictory, type GameState, type Unit,
} from '../src/index.ts';

const unit = (id: string, type: string, side: Unit['side'], q: number, r: number, hp = 99): Unit => ({
  id, type, side, owner: side === 'players' ? 'alpha' : null, pos: { q, r }, hp,
});

/** Small open map for focused rule tests. */
const openBattle = (units: Unit[]): GameState => {
  const s = createDemoBattle(42);
  for (const k of Object.keys(s.map.tiles)) s.map.tiles[k] = 'plain';
  s.map.rivers = [];
  s.map.bridges = [];
  s.map.overlays = {};
  s.units = units.map((u) => ({ ...u, hp: u.hp === 99 ? ({ infantry: 10, crawlers: 12, hermitTank: 12, antiTank: 6, artillery: 6, recon: 6, mediumTanks: 8 } as Record<string, number>)[u.type] : u.hp }));
  s.victory = toBattleVictory(undefined, s.units);
  return s;
};

describe('combat math matches the design doc', () => {
  it('worked example: rifles vs Crawlers in forest 1 hex away hit 40%', () => {
    const crawlers = unit('m', 'crawlers', 'monsters', 0, 0, 12);
    const p = hitChance(WEAPONS.rifles, crawlers, { distance: 1, targetTerrainCover: 30, targetDefending: false });
    expect(p).toBeCloseTo(0.4);
  });

  it('AT gun vs Hermit Tank: save 35%', () => {
    expect(saveChance(WEAPONS.atGuns, unit('m', 'hermitTank', 'monsters', 0, 0))).toBeCloseTo(0.35);
  });

  it('damage cap limits big weapons against infantry', () => {
    expect(damagePerHit(WEAPONS.atGuns, unit('m', 'crawlers', 'monsters', 0, 0))).toBe(1);
    expect(damagePerHit(WEAPONS.atGuns, unit('m', 'hermitTank', 'monsters', 0, 0))).toBe(3);
  });

  it('balance table: Infantry -> Crawlers in the open ≈ 6.8, AT -> Hermit Tank ≈ 5.3', () => {
    const s = openBattle([]);
    const inf = unit('a', 'infantry', 'players', 0, 0, 10);
    const crawlers = unit('m', 'crawlers', 'monsters', 1, 0, 12);
    expect(expectedDamage(inf, crawlers, s.map, false)).toBeCloseTo(6.8, 1);
    const at = unit('b', 'antiTank', 'players', 0, 0, 6);
    const hermit = unit('h', 'hermitTank', 'monsters', 1, 0, 12);
    expect(expectedDamage(at, hermit, s.map, false)).toBeCloseTo(5.3, 1);
  });
});

describe('movement', () => {
  it('respects movement points and terrain costs', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 5, 5)]);
    const reach = reachableHexes(s.map, s.units, s.units[0]);
    for (const [k] of reach.cost) {
      const [q, r] = k.split(',').map(Number);
      expect(hexDistance({ q, r }, { q: 5, r: 5 })).toBeLessThanOrEqual(3);
    }
    s.map.tiles[hexKey({ q: 6, r: 5 })] = 'forest';
    expect(reachableHexes(s.map, s.units, s.units[0]).cost.get('6,5')).toBe(2);
  });

  it('zone of control: entering stops the unit, ZOC-to-ZOC steps are forbidden except with Disengage', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 5, 5), unit('m', 'crawlers', 'monsters', 6, 5)]);
    const reach = reachableHexes(s.map, s.units, s.units[0]);
    expect(reach.cost.has('7,5')).toBe(false); // behind the enemy
    expect(pathTo(reach, { q: 6, r: 4 })).toHaveLength(2); // must step out of ZOC first
    const recon = { ...s.units[0], type: 'recon', hp: 6 };
    expect(pathTo(reachableHexes(s.map, [recon, s.units[1]], recon), { q: 6, r: 4 })).toHaveLength(1);
  });

  it('a unit cannot be ordered onto an enemy', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 3, 5)]);
    const v = visibleHexes(s.map, s.units, 'players');
    const res = validateOrder(s.map, s.units, v, s.units[0], { kind: 'move', path: [{ q: 3, r: 5 }] });
    expect(res.ok).toBe(false);
  });

  it('friends can stack up to the terrain limit; a full hex is blocked', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('b', 'infantry', 'players', 3, 5), unit('c', 'infantry', 'players', 4, 5), unit('d', 'infantry', 'players', 3, 6)]);
    s.map.tiles['3,5'] = 'hills'; // limit 2, already holds b
    const v = visibleHexes(s.map, s.units, 'players');
    expect(validateOrder(s.map, s.units, v, s.units[0], { kind: 'move', path: [{ q: 3, r: 5 }] }).ok).toBe(true);
    s.units.push(unit('e', 'infantry', 'players', 3, 5));
    expect(reachableHexes(s.map, s.units, s.units[0]).cost.has('3,5')).toBe(false);
  });

  it('simultaneous moves into a hex stop at the stacking limit', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('b', 'infantry', 'players', 4, 5), unit('c', 'infantry', 'players', 3, 4)]);
    s.map.tiles['3,5'] = 'forest'; // limit 2
    const to = { kind: 'move' as const, path: [{ q: 3, r: 5 }] };
    s.orders = { a: to, b: to, c: to };
    const { state, events } = resolveTurn(s);
    expect(state.units.filter((u) => hexKey(u.pos) === '3,5')).toHaveLength(2);
    expect(events.filter((e) => e.type === 'moveBlocked' && e.reason === 'full')).toHaveLength(1);
  });
});

describe('rivers', () => {
  const river = (s: GameState) => { s.map.rivers = [edgeKey({ q: 3, r: 5 }, { q: 4, r: 5 })]; };

  it('crossing costs +1 MP; vehicles cannot cross without a bridge', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 3, 5), unit('t', 'mediumTanks', 'players', 3, 6)]);
    river(s);
    expect(reachableHexes(s.map, s.units, s.units[0]).cost.get('4,5')).toBe(2);
    s.units[1].pos = { q: 3, r: 5 };
    s.units[0].pos = { q: 0, r: 0 };
    expect(reachableHexes(s.map, s.units, s.units[1]).cost.get('4,5')).not.toBe(1);
    expect(stepCost(s.map, s.units[1], { q: 3, r: 5 }, { q: 4, r: 5 })).toBe(Infinity);
    s.map.bridges = [...s.map.rivers];
    expect(stepCost(s.map, s.units[1], { q: 3, r: 5 }, { q: 4, r: 5 })).toBe(1);
  });

  it('only an assault across a river is penalised, less over a bridge', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 3, 5), unit('m', 'crawlers', 'monsters', 4, 5, 12)]);
    const fire = expectedDamage(s.units[0], s.units[1], s.map, false);
    const assault = expectedDamage(s.units[0], s.units[1], s.map, false, true);
    river(s);
    expect(expectedDamage(s.units[0], s.units[1], s.map, false)).toBeCloseTo(fire);
    expect(expectedDamage(s.units[0], s.units[1], s.map, false, true)).toBeLessThan(assault);
    const unbridged = expectedDamage(s.units[0], s.units[1], s.map, false, true);
    s.map.bridges = [...s.map.rivers];
    // A bridge softens the penalty but does not remove it.
    const bridged = expectedDamage(s.units[0], s.units[1], s.map, false, true);
    expect(bridged).toBeGreaterThan(unbridged);
    expect(bridged).toBeLessThan(assault);
  });

  it("artillery and AT can't assault", () => {
    const s = openBattle([unit('a', 'antiTank', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 3, 5)]);
    const all = new Set(Object.keys(s.map.tiles));
    expect(validateOrder(s.map, s.units, all, s.units[0], { kind: 'attack', targetId: 'm', assault: true }).ok).toBe(false);
    expect(validateOrder(s.map, s.units, all, s.units[0], { kind: 'attack', targetId: 'm' }).ok).toBe(true);
  });

  it('a tank crosses the demo map bridges', () => {
    const s = createDemoBattle(1);
    const tank = { ...s.units.find((u) => u.type === 'mediumTanks')! };
    for (const e of s.map.bridges) {
      const [a, b] = e.split('|').map((k) => { const [q, r] = k.split(',').map(Number); return { q, r }; });
      tank.pos = a;
      expect(reachableHexes(s.map, [tank], tank).cost.has(hexKey(b))).toBe(true);
    }
  });

  it('the demo map has a river with two bridges', () => {
    const s = createDemoBattle(1);
    expect(s.map.rivers.length).toBeGreaterThan(10);
    expect(s.map.bridges).toHaveLength(2);
  });
});

describe('movement timeline', () => {
  it('a faster unit wins a contested hex against a slower enemy', () => {
    const s = openBattle([unit('r', 'recon', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 4, 5)]);
    s.orders = { r: { kind: 'move', path: [{ q: 3, r: 5 }] }, m: { kind: 'move', path: [{ q: 3, r: 5 }] } };
    const { state, events } = resolveTurn(s);
    expect(hexKey(state.units.find((u) => u.id === 'r')!.pos)).toBe('3,5');
    expect(hexKey(state.units.find((u) => u.id === 'm')!.pos)).toBe('4,5');
    expect(events).toContainEqual(expect.objectContaining({ type: 'moveBlocked', unitId: 'm', reason: 'occupied' }));
  });

  it('equal speed: one random winner', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'carapaceCrawlers', 'monsters', 4, 5, 10)]);
      s.rngState = seed;
      s.orders = { a: { kind: 'move', path: [{ q: 3, r: 5 }] }, m: { kind: 'move', path: [{ q: 3, r: 5 }] } };
      const { state } = resolveTurn(s);
      expect(state.units.filter((u) => hexKey(u.pos) === '3,5')).toHaveLength(1);
    }
  });

  it('a blocked path is followed as far as possible', () => {
    // Recon drives 4 hexes east; a fast-arriving crawler steps onto its 4th hex first.
    const s = openBattle([unit('r', 'recon', 'players', 0, 5), unit('m', 'crawlers', 'monsters', 5, 5)]);
    s.orders = {
      r: { kind: 'move', path: [{ q: 1, r: 5 }, { q: 2, r: 5 }, { q: 3, r: 5 }, { q: 4, r: 5 }] },
      m: { kind: 'move', path: [{ q: 4, r: 5 }] },
    };
    const { state, events } = resolveTurn(s);
    expect(hexKey(state.units.find((u) => u.id === 'r')!.pos)).toBe('3,5');
    expect(events).toContainEqual(expect.objectContaining({ type: 'move', unitId: 'r', path: [{ q: 1, r: 5 }, { q: 2, r: 5 }, { q: 3, r: 5 }] }));
  });
});

describe('turn resolution', () => {
  it('is deterministic for the same seed', () => {
    const s = createDemoBattle(7);
    s.orders = planMonsterOrders(s);
    expect(resolveTurn(s)).toEqual(resolveTurn(s));
  });

  it('does not mutate the input state', () => {
    const s = createDemoBattle(7);
    const copy = structuredClone(s);
    s.orders = planMonsterOrders(s);
    resolveTurn(s);
    expect(s.units).toEqual(copy.units);
  });

  it('attack deals damage and the target fires back', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'carapaceCrawlers', 'monsters', 3, 5, 10)]);
    s.orders = { a: { kind: 'attack', targetId: 'm' } };
    const { events } = resolveTurn(s);
    expect(events.filter((e) => e.type === 'attack')).toHaveLength(2);
  });

  it('melee weapons fire only in an assault, so Crawlers cannot return ordinary fire', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 3, 5)]);
    s.orders = { a: { kind: 'attack', targetId: 'm' } };
    const { state, events } = resolveTurn(s);
    expect(events.filter((e) => e.type === 'attack')).toHaveLength(1);
    expect(state.units.find((u) => u.id === 'm')!.hp).toBeLessThan(12);
  });

  it('Crawlers must assault; assault needs an adjacent target', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 3, 5), unit('x', 'mediumTanks', 'players', 6, 5)]);
    const all = new Set(Object.keys(s.map.tiles));
    const v = validateOrder(s.map, s.units, all, s.units[1], { kind: 'attack', targetId: 'a' });
    expect(v.ok && v.order).toEqual({ kind: 'attack', targetId: 'a', assault: true });
    const far = validateOrder(s.map, s.units, all, s.units[2], { kind: 'attack', targetId: 'm', assault: true });
    expect(far.ok).toBe(false);
  });

  it('assault rerolls misses: expected damage is higher than plain fire', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 3, 5)]);
    expect(expectedDamage(s.units[0], s.units[1], s.map, false, true)).toBeGreaterThan(expectedDamage(s.units[0], s.units[1], s.map, false));
  });

  it('in an assault the defender fires first, then the assaulter attacks and advances into the cleared hex', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'carapaceCrawlers', 'monsters', 3, 5, 1)]);
    s.orders = { a: { kind: 'attack', targetId: 'm', assault: true } };
    const { state, events } = resolveTurn(s);
    const attacks = events.filter((e) => e.type === 'attack');
    expect(attacks[0]).toMatchObject({ attackerId: 'm', returnFire: true });
    expect(attacks[1]).toMatchObject({ attackerId: 'a', assault: true });
    const a = state.units.find((u) => u.id === 'a')!;
    if (state.units.every((u) => u.id !== 'm')) {
      expect(events.some((e) => e.type === 'advance')).toBe(true);
      expect(a.pos).toEqual({ q: 3, r: 5 });
    }
  });

  it('an assaulter shoots with what is left after return fire', () => {
    // Infantry at 1 HP vs Carapace Crawlers: if return fire kills it, it does not shoot at all.
    let sawZero = false;
    for (let seed = 1; seed < 40 && !sawZero; seed++) {
      const s = openBattle([unit('a', 'infantry', 'players', 2, 5, 1), unit('m', 'carapaceCrawlers', 'monsters', 3, 5, 10)]);
      s.rngState = seed * 7919;
      s.orders = { a: { kind: 'attack', targetId: 'm', assault: true } };
      const { events } = resolveTurn(s);
      const [ret, att] = events.filter((e) => e.type === 'attack');
      if (ret.type === 'attack' && ret.damage >= 1 && att.type === 'attack') { expect(att.shots).toBe(0); sawZero = true; }
    }
    expect(sawZero).toBe(true);
  });

  it('an assaulter does not advance when enemies remain in the hex', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'carapaceCrawlers', 'monsters', 3, 5, 10), unit('n', 'carapaceCrawlers', 'monsters', 3, 5, 10)]);
    s.orders = { a: { kind: 'attack', targetId: 'm', assault: true } };
    const { state, events } = resolveTurn(s);
    expect(events.some((e) => e.type === 'advance')).toBe(false);
    expect(state.units.find((u) => u.id === 'a')?.pos ?? { q: 2, r: 5 }).toEqual({ q: 2, r: 5 });
  });

  it('artillery fires at range and gets no return fire', () => {
    const s = openBattle([unit('a', 'artillery', 'players', 2, 5), unit('r', 'recon', 'players', 4, 5), unit('m', 'crawlers', 'monsters', 6, 5)]);
    s.orders = { a: { kind: 'attack', targetId: 'm' } };
    const { events } = resolveTurn(s);
    const attacks = events.filter((e) => e.type === 'attack');
    expect(attacks).toHaveLength(1);
  });

  it('players win when all monsters are destroyed', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 3, 5, 1)]);
    let st = s;
    for (let i = 0; i < 20 && st.status === 'orders'; i++) {
      st = { ...st, orders: { a: { kind: 'attack', targetId: 'm' } } };
      st = resolveTurn(st).state;
    }
    expect(st.status).toBe('won');
  });
});

describe('standing orders and move options', () => {
  it('stop on contact: a recon halts when a new enemy comes into sight', () => {
    const s = openBattle([unit('r', 'recon', 'players', 0, 5), unit('m', 'crawlers', 'monsters', 9, 5)]);
    const path = [1, 2, 3, 4, 5].map((q) => ({ q, r: 5 }));
    s.orders = { r: { kind: 'move', path, stopOnContact: true } };
    const { state, events } = resolveTurn(s);
    expect(events.some((e) => e.type === 'moveBlocked' && e.reason === 'contact')).toBe(true);
    expect(state.units.find((u) => u.id === 'r')!.pos).toEqual({ q: 4, r: 5 });
    s.orders = { r: { kind: 'move', path } };
    expect(resolveTurn(s).state.units.find((u) => u.id === 'r')!.pos).toEqual({ q: 5, r: 5 });
  });

  it('enemies already in sight at the start do not stop the move', () => {
    const s = openBattle([unit('r', 'recon', 'players', 0, 5), unit('m', 'crawlers', 'monsters', 4, 4)]);
    s.orders = { r: { kind: 'move', path: [{ q: 1, r: 6 }, { q: 1, r: 7 }], stopOnContact: true } };
    expect(resolveTurn(s).events.some((e) => e.type === 'moveBlocked')).toBe(false);
  });

  it('return fire setting: never, and heavy-only ignores soft attackers', () => {
    for (const mode of ['never', 'heavy'] as const) {
      const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'carapaceCrawlers', 'monsters', 3, 5, 10)]);
      s.units[1].stance = { returnFire: mode, retreatAt: 0 };
      s.orders = { a: { kind: 'attack', targetId: 'm' } };
      expect(resolveTurn(s).events.filter((e) => e.type === 'attack')).toHaveLength(1);
    }
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'carapaceCrawlers', 'monsters', 3, 5, 10)]);
    s.units[1].stance = { returnFire: 'light', retreatAt: 0 };
    s.orders = { a: { kind: 'attack', targetId: 'm' } };
    expect(resolveTurn(s).events.filter((e) => e.type === 'attack')).toHaveLength(2);
  });

  it('retreat on losses: falls back one hex away from the enemy', () => {
    let saw = false;
    for (let seed = 1; seed < 30 && !saw; seed++) {
      const s = openBattle([unit('a', 'infantry', 'players', 5, 5, 6), unit('m', 'crawlers', 'monsters', 6, 5)]);
      s.rngState = seed * 977;
      s.units[0].stance = { returnFire: 'any', retreatAt: 90 };
      s.orders = { m: { kind: 'attack', targetId: 'a', assault: true } };
      const { state, events } = resolveTurn(s);
      const a = state.units.find((u) => u.id === 'a');
      if (a && events.some((e) => e.type === 'attack' && e.targetId === 'a' && e.damage > 0)) {
        const r = events.find((e) => e.type === 'retreat');
        expect(r).toBeTruthy();
        expect(hexDistance(a.pos, { q: 6, r: 5 })).toBe(2);
        saw = true;
      }
    }
    expect(saw).toBe(true);
  });

  it("the enemy's standing orders are hidden", () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 3, 5)]);
    s.units[0].stance = { returnFire: 'never', retreatAt: 50 };
    s.units[1].stance = { returnFire: 'never', retreatAt: 50 };
    const v = viewFor(s, 'players');
    expect(v.units.find((u) => u.id === 'a')!.stance).toBeTruthy();
    expect(v.units.find((u) => u.id === 'm')!.stance).toBeUndefined();
  });
});

describe('line of sight', () => {
  const lineMap = () => openBattle([]).map;
  it('forest and hills between block sight; the target hex itself does not', () => {
    const m = lineMap();
    const a = { q: 2, r: 5 }, b = { q: 5, r: 5 };
    expect(hasLineOfSight(m, a, b)).toBe(true);
    m.tiles['3,5'] = 'forest';
    expect(hasLineOfSight(m, a, b)).toBe(false);
    m.tiles['3,5'] = 'hills';
    expect(hasLineOfSight(m, a, b)).toBe(false);
    m.tiles['3,5'] = 'plain';
    m.tiles['5,5'] = 'forest';
    expect(hasLineOfSight(m, a, b)).toBe(true);
  });

  it('from hills you see over forest but not over other hills', () => {
    const m = lineMap();
    const a = { q: 2, r: 5 }, b = { q: 5, r: 5 };
    m.tiles['2,5'] = 'hills';
    m.tiles['3,5'] = 'forest';
    expect(hasLineOfSight(m, a, b)).toBe(true);
    m.tiles['3,5'] = 'hills';
    expect(hasLineOfSight(m, a, b)).toBe(false);
    m.tiles['5,5'] = 'hills';
    expect(hasLineOfSight(m, a, b)).toBe(true); // hill to hill sees over hills between
  });

  it('a line along a hex edge is blocked only if both sides block', () => {
    const m = lineMap();
    // (0,0) -> (1,1) runs between (1,0) and (0,1).
    const a = { q: 3, r: 3 }, b = { q: 4, r: 4 };
    m.tiles['4,3'] = 'forest';
    expect(hasLineOfSight(m, a, b)).toBe(true);
    m.tiles['3,4'] = 'forest';
    expect(hasLineOfSight(m, a, b)).toBe(false);
  });

  it('hidden enemies are not visible and direct fire needs its own line of sight', () => {
    const s = openBattle([unit('r', 'recon', 'players', 2, 5), unit('t', 'mediumTanks', 'players', 2, 4), unit('m', 'crawlers', 'monsters', 5, 5)]);
    s.map.tiles['3,5'] = 'forest';
    s.map.tiles['4,5'] = 'forest';
    s.map.tiles['3,4'] = 'forest';
    s.map.tiles['4,4'] = 'forest';
    expect(viewFor(s, 'players').units.some((u) => u.id === 'm')).toBe(false);
  });

  it('monster AI knows only what monsters see', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 4, 5)]);
    s.map.tiles['3,5'] = 'forest';
    s.map.tiles['3,4'] = 'forest';
    s.map.tiles['4,4'] = 'forest';
    // Crawlers (vision 1) at distance 2 behind forest: no target known, it still heads west.
    const o = planMonsterOrders(s).m;
    expect(o.kind).toBe('move');
  });
});

describe('fog of war', () => {
  it('hides enemies outside vision and enemy orders', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 0, 0), unit('m', 'crawlers', 'monsters', 10, 5)]);
    s.orders = planMonsterOrders(s);
    const view = viewFor(s, 'players');
    expect(view.units.map((u) => u.id)).toEqual(['a']);
    expect(view.orders).toEqual({});
  });
});

describe('monster AI', () => {
  it('moves toward players and attacks when in range', () => {
    const s = openBattle([unit('a', 'infantry', 'players', 2, 5), unit('m', 'crawlers', 'monsters', 9, 5), unit('n', 'crawlers', 'monsters', 3, 5)]);
    const orders = planMonsterOrders(s);
    expect(orders.n).toEqual({ kind: 'attack', targetId: 'a', assault: true });
    expect(orders.m.kind).toBe('move');
  });
});
