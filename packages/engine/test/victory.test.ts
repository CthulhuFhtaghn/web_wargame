import { describe, expect, it } from 'vitest';
import {
  RIVER_BRIDGEHEAD, offsetToAxial, planMonsterOrders, resolveTurn, scenarioToState, toBattleVictory, updateVictory,
  type GameState, type Objective, type ScenarioFile, type Unit,
} from '../src/index.ts';

/** Open 8x5 plain map; players' infantry at 0,2, crawlers far east at 7,2. */
const battle = (objectives: Objective[], turnLimit?: number, extra: Partial<ScenarioFile> = {}): GameState =>
  scenarioToState({
    format: 'wargame-scenario',
    version: 1,
    name: 'T',
    map: { width: 8, height: 5, terrain: Array(5).fill('........'), rivers: [], bridges: [] },
    forces: [{ id: 'a', name: 'A', units: [{ type: 'infantry', at: [0, 2] }, { type: 'infantry', at: [0, 4] }] }],
    monsters: [{ type: 'crawlers', at: [7, 2] }],
    victory: { objectives, ...(turnLimit ? { turnLimit } : {}) },
    ...extra,
  }, 1);

/** End `n` turns with no orders. */
const pass = (s: GameState, n = 1) => {
  for (let i = 0; i < n; i++) {
    s.turn += 1;
    updateVictory(s);
  }
  return s;
};
const at = (s: GameState, id: string, col: number, row: number) => { s.units.find((u) => u.id === id)!.pos = offsetToAxial(col, row); };
const kill = (s: GameState, side: Unit['side']) => { s.units = s.units.filter((u) => u.side !== side); };

describe('objectives', () => {
  it('a scenario without a victory block plays as before: destroy all monsters, no turn limit', () => {
    const s = battle([{ kind: 'destroyAll' }]);
    s.victory = toBattleVictory(undefined, s.units);
    pass(s, 50);
    expect(s.status).toBe('orders');
    kill(s, 'monsters');
    pass(s);
    expect(s.status).toBe('won');
    expect(s.victory.reason).toBe('All objectives completed.');
  });

  it('players lose when all their units are gone', () => {
    const s = battle([{ kind: 'destroyAll' }]);
    kill(s, 'players');
    expect(pass(s).status).toBe('lost');
  });

  it('turn limit: pending objectives fail when it is reached', () => {
    const s = battle([{ kind: 'destroyAll' }], 3);
    pass(s, 2);
    expect(s.status).toBe('orders');
    pass(s);
    expect(s.status).toBe('lost');
    expect(s.victory.reason).toBe('Turn limit reached (3).');
    expect(s.victory.objectives[0].status).toBe('failed');
  });

  it('hold: met as soon as the hexes are held at the end of a turn, and stays met', () => {
    const s = battle([{ kind: 'hold', name: 'Crossroads', hexes: [[3, 2], [3, 3]], count: 1 }, { kind: 'destroyAll' }]);
    pass(s);
    expect(s.victory.objectives[0].status).toBe('pending');
    at(s, 'p1', 3, 2);
    pass(s);
    expect(s.victory.objectives[0].status).toBe('met');
    at(s, 'p1', 0, 2);
    pass(s);
    expect(s.victory.objectives[0].status).toBe('met');
    kill(s, 'monsters');
    expect(pass(s).status).toBe('won');
  });

  it('hold at the end: only the last turn counts', () => {
    const s = battle([{ kind: 'hold', hexes: [[3, 2]], atEnd: true }], 2);
    at(s, 'p1', 3, 2);
    pass(s);
    expect(s.victory.objectives[0].status).toBe('pending');
    at(s, 'p1', 0, 2);
    pass(s);
    expect(s.status).toBe('lost');
    expect(s.victory.reason).toBe('Failed: Hold the marked hex at the end of turn 2.');

    const t = battle([{ kind: 'hold', hexes: [[3, 2]], atEnd: true }], 2);
    pass(t);
    at(t, 'p1', 3, 2);
    expect(pass(t).status).toBe('won');
  });

  it('protect: fails when a monster ends a turn in the hex, met at the turn limit', () => {
    const s = battle([{ kind: 'protect', name: 'Field hospital', hexes: [[1, 1]] }], 5);
    at(s, 'm3', 1, 1);
    pass(s);
    expect(s.status).toBe('lost');
    expect(s.victory.reason).toBe('Failed: Keep monsters out of Field hospital.');

    const t = battle([{ kind: 'protect', hexes: [[1, 1]] }], 5);
    expect(pass(t, 5).status).toBe('won');
  });

  it('survive: fails once too few units are left', () => {
    const s = battle([{ kind: 'survive', minUnits: 2 }], 4);
    pass(s, 2);
    s.units = s.units.filter((u) => u.id !== 'p2');
    pass(s);
    expect(s.status).toBe('lost');
    const t = battle([{ kind: 'survive', minHpPercent: 50 }], 4);
    t.units[0].hp = 1;
    expect(pass(t, 4).status).toBe('won'); // 11 of 20 HP left
  });

  it('a resolved turn updates the result', () => {
    const s = battle([{ kind: 'destroyAll' }], 1);
    const { state } = resolveTurn(s);
    expect(state.status).toBe('lost');
    expect(s.status).toBe('orders');
  });
});

describe('monster AI with objectives', () => {
  it('heads for the nearest objective hex instead of the players', () => {
    const s = battle([{ kind: 'protect', hexes: [[6, 0]] }], 10);
    const o = planMonsterOrders(s).m3;
    expect(o.kind).toBe('move');
    if (o.kind === 'move') expect(o.path[o.path.length - 1]).toEqual(offsetToAxial(6, 0));
  });

  it('stays on an objective hex it already holds', () => {
    const s = battle([{ kind: 'hold', hexes: [[7, 2]] }], 10);
    expect(planMonsterOrders(s).m3).toBeUndefined();
  });

  it('River Bridgehead has a field hospital to protect and a turn limit', () => {
    const s = scenarioToState(RIVER_BRIDGEHEAD, 1);
    expect(s.victory.turnLimit).toBe(15);
    expect(s.victory.objectives.map((o) => o.kind)).toEqual(['destroyAll', 'protect']);
  });
});
