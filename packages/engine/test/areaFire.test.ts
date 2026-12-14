import { describe, expect, it } from 'vitest';
import {
  createDemoBattle, eventsFor, hexDistance, hexKey, neighbors, offsetToAxial, resolveTurn, scatterAt, toBattleVictory, validateOrder,
  viewFor, visibleHexes, type GameState, type Hex, type TurnEvent, type Unit,
} from '../src/index.ts';

const at = (col: number, row: number) => offsetToAxial(col, row);
const unit = (id: string, type: string, side: Unit['side'], h: Hex, hp: number): Unit => ({
  id, type, side, owner: side === 'players' ? 'alpha' : null, pos: h, hp,
});
const openBattle = (units: Unit[], seed = 42): GameState => {
  const s = createDemoBattle(seed);
  for (const k of Object.keys(s.map.tiles)) s.map.tiles[k] = 'plain';
  s.map.rivers = [];
  s.map.bridges = [];
  s.map.overlays = {};
  s.units = units;
  s.victory = toBattleVictory(undefined, s.units);
  return s;
};
const bombards = (events: TurnEvent[]) => events.filter((e): e is Extract<TurnEvent, { type: 'bombard' }> => e.type === 'bombard');

describe('Heavy Howitzer: Area Fire', () => {
  const hh = () => unit('hh', 'heavyHowitzer', 'players', at(1, 5), 6);

  it('may shell a hex in the fog of war, within 3..12 hexes', () => {
    const s = openBattle([hh(), unit('m', 'hermitTank', 'monsters', at(11, 5), 12)]);
    const view = viewFor(s, 'players');
    const target = at(11, 5);
    expect(view.visible.includes(hexKey(target))).toBe(false);
    expect(view.units.some((u) => u.id === 'm')).toBe(false);
    const check = validateOrder(view.map, view.units, new Set(view.visible), s.units[0], { kind: 'bombard', hex: target });
    expect(check.ok).toBe(true);
    expect(validateOrder(view.map, view.units, new Set(view.visible), s.units[0], { kind: 'bombard', hex: at(2, 5) }).ok).toBe(false);
    expect(validateOrder(view.map, view.units, new Set(view.visible), s.units[0], { kind: 'bombard', hex: at(15, 5) }).ok).toBe(false);
  });

  it('cannot give a plain attack order', () => {
    const s = openBattle([hh(), unit('m', 'crawlers', 'monsters', at(5, 5), 12)]);
    const r = validateOrder(s.map, s.units, new Set(Object.keys(s.map.tiles)), s.units[0], { kind: 'attack', targetId: 'm' });
    expect(r.ok).toBe(false);
  });

  it('scatter chance grows with range: 10% + 4% per hex, at most 60%', () => {
    const u = hh();
    expect(scatterAt(u, at(4, 5))).toBeCloseTo(0.22);
    expect(scatterAt(u, at(9, 5))).toBeCloseTo(0.42);
    expect(scatterAt(u, at(13, 5))).toBeCloseTo(0.58);
    expect(scatterAt(u, at(2, 5))).toBeNull();
  });

  it('rolls scatter for every shell; scattered shells land in a neighbouring hex', () => {
    const aim = at(11, 5);
    const d = hexDistance(at(1, 5), aim);
    let shells = 0, scattered = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const s = openBattle([hh(), unit('m', 'hermitTank', 'monsters', aim, 12)], seed);
      s.orders = { hh: { kind: 'bombard', hex: aim } };
      const [b] = bombards(resolveTurn(s).events);
      expect(b.shells).toHaveLength(3);
      for (const sh of b.shells) {
        shells++;
        if (sh.scattered) {
          scattered++;
          expect(hexDistance(sh.at, aim)).toBe(1);
          expect(sh.targetId).toBeUndefined();
        } else {
          expect(hexKey(sh.at)).toBe(hexKey(aim));
          expect(sh.targetId).toBe('m');
        }
      }
    }
    expect(scattered / shells).toBeGreaterThan((10 + 4 * d) / 100 - 0.06);
    expect(scattered / shells).toBeLessThan((10 + 4 * d) / 100 + 0.06);
  });

  it('damages what it hits, and scattered shells can hit friendly units', () => {
    const aim = at(8, 5);
    let enemyDmg = 0, friendlyHits = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const friend = unit('f', 'infantry', 'players', neighbors(aim)[0], 10);
      const s = openBattle([hh(), friend, unit('m', 'hermitTank', 'monsters', aim, 12)], seed);
      s.orders = { hh: { kind: 'bombard', hex: aim } };
      const { state, events } = resolveTurn(s);
      const [b] = bombards(events);
      enemyDmg += 12 - (state.units.find((u) => u.id === 'm')?.hp ?? 0);
      if (b.shells.some((sh) => sh.targetId === 'f')) friendlyHits++;
    }
    expect(enemyDmg).toBeGreaterThan(0);
    expect(friendlyHits).toBeGreaterThan(0);
  });

  it('the firing side learns what its shells hit only in hexes it saw; the hit side sees the shells on it', () => {
    const aim = at(11, 5);
    const s = openBattle([hh(), unit('m', 'hermitTank', 'monsters', aim, 12)], 7);
    s.orders = { hh: { kind: 'bombard', hex: aim } };
    const { state, events } = resolveTurn(s);
    expect(visibleHexes(s.map, s.units, 'players').has(hexKey(aim))).toBe(false);
    const [mine] = bombards(eventsFor(events, state, 'players', s));
    expect(mine.shells).toHaveLength(3);
    expect(mine.shells.every((sh) => sh.targetId === undefined && sh.damage === 0)).toBe(true);
    const [theirs] = bombards(eventsFor(events, state, 'monsters', s));
    const [full] = bombards(events);
    expect(theirs.shells.length).toBe(full.shells.filter((sh) => sh.targetId === 'm').length);
  });
});

describe('Heavy Howitzer: Deploy (2 turns)', () => {
  it('packs up when it moves and can fire again after standing still for 2 turns', () => {
    const s = openBattle([unit('hh', 'heavyHowitzer', 'players', at(1, 5), 6)]);
    s.orders = { hh: { kind: 'move', path: [at(2, 5)] } };
    let st = resolveTurn(s).state;
    expect(st.units[0].packed).toBe(2);
    const order = { kind: 'bombard' as const, hex: at(9, 5) };
    expect(validateOrder(st.map, st.units, new Set(), st.units[0], order).ok).toBe(false);
    st = resolveTurn(st).state;
    expect(st.units[0].packed).toBe(1);
    expect(validateOrder(st.map, st.units, new Set(), st.units[0], order).ok).toBe(false);
    st = resolveTurn(st).state;
    expect(st.units[0].packed).toBeUndefined();
    expect(validateOrder(st.map, st.units, new Set(), st.units[0], order).ok).toBe(true);
  });

  it('moves 1 MP a turn', () => {
    const s = openBattle([unit('hh', 'heavyHowitzer', 'players', at(1, 5), 6)]);
    const r = validateOrder(s.map, s.units, new Set(), s.units[0], { kind: 'move', path: [at(3, 5)] });
    expect(r.ok).toBe(false);
  });
});

describe('Area Fire and transports', () => {
  it('never picks a passenger as a shell target: it suffers through its transport', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const s = openBattle([
        unit('hh', 'heavyHowitzer', 'players', at(1, 5), 6),
        unit('apc', 'apc', 'monsters', at(6, 5), 6),
        { ...unit('inf', 'motorized', 'monsters', at(6, 5), 10), carriedBy: 'apc' },
      ], seed);
      s.orders = { hh: { kind: 'bombard', hex: at(6, 5) } };
      const { events } = resolveTurn(s);
      for (const b of bombards(events)) expect(b.shells.every((sh) => sh.targetId !== 'inf')).toBe(true);
    }
  });
});
