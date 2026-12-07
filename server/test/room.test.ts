import { describe, expect, it } from 'vitest';
import { RIVER_BRIDGEHEAD, takeForceError, type ScenarioFile, type ServerMessage } from '@wargame/engine';
import { BattleRoom } from '../src/room.ts';

const client = (room: BattleRoom, token: string) => {
  const inbox: ServerMessage[] = [];
  const h = room.connect({ send: (m) => inbox.push(m) });
  const send = (m: object) => h.onMessage(JSON.stringify(m));
  send({ t: 'join', token, name: token });
  return {
    send,
    state: () => [...inbox].reverse().find((m) => m.t === 'state') as Extract<ServerMessage, { t: 'state' }>,
    forces: () => ([...inbox].reverse().find((m) => m.t === 'state') as Extract<ServerMessage, { t: 'state' }>).myForces,
    take: (force: string, take = true) => send({ t: 'takeForce', force, take }),
    close: () => h.onClose(),
    errors: () => inbox.filter((m) => m.t === 'error').map((m) => (m as { message: string }).message),
  };
};

const threeForces = (): ScenarioFile => ({
  format: 'wargame-scenario',
  version: 1,
  name: 'Three roads',
  map: { width: 6, height: 4, terrain: Array(4).fill('......'), rivers: [], bridges: [] },
  forces: [
    { id: 'red', name: 'Red', units: [{ type: 'infantry', at: [0, 0] }] },
    { id: 'alpha', name: 'Old alpha', units: [{ type: 'infantry', at: [0, 1] }] },
    { id: 'green', name: 'Green', units: [{ type: 'recon', at: [0, 2] }] },
  ],
  monsters: [{ type: 'crawlers', at: [5, 2] }],
});

/** The built-in map cut down to two forces, "alpha" and "bravo". */
const twoForces = (): ScenarioFile => {
  const s = structuredClone(RIVER_BRIDGEHEAD);
  s.forces = [{ ...s.forces[0], id: 'alpha' }, { ...s.forces[1], id: 'bravo' }];
  return s;
};

describe('lobby', () => {
  it('starts in the lobby with every force free; orders are refused there', () => {
    const room = new BattleRoom(twoForces());
    const a = client(room, 'a');
    expect(a.state().phase).toBe('lobby');
    expect(a.state().view.name).toBe(RIVER_BRIDGEHEAD.name);
    expect(a.forces()).toEqual([]);
    expect(a.state().slots.map((s) => s.player)).toEqual([null, null]);
    // All units of all forces are visible in the lobby, to look at their properties.
    expect(new Set(a.state().view.units.filter((u) => u.side === 'players').map((u) => u.owner))).toEqual(new Set(['alpha', 'bravo']));
    a.take('alpha');
    const unit = a.state().view.units.find((u) => u.owner === 'alpha')!;
    a.send({ t: 'order', unitId: unit.id, order: { kind: 'move', path: [] } });
    a.send({ t: 'ready', ready: true });
    expect(a.state().view.orders).toEqual({});
    expect(a.state().view.turn).toBe(1);
    expect(a.state().slots[0].ready).toBe(false);
  });

  it('a player may take any number of free forces; the battle starts when all are taken', () => {
    const room = new BattleRoom(twoForces());
    const a = client(room, 'a');
    const b = client(room, 'b');
    a.take('alpha');
    b.take('alpha');
    expect(b.errors()).toEqual(['This force is taken']);
    b.take('nope');
    expect(b.errors()).toEqual(['This force is taken', 'No such force']);
    expect(b.state().phase).toBe('lobby');
    a.take('bravo');
    expect(a.forces()).toEqual(['alpha', 'bravo']);
    expect(a.state().phase).toBe('battle');
    expect(b.state().phase).toBe('battle');
    expect(b.forces()).toEqual([]); // spectator
  });

  it('a force can be given back in the lobby and taken by someone else', () => {
    const room = new BattleRoom(twoForces());
    const a = client(room, 'a');
    const b = client(room, 'b');
    a.take('alpha');
    a.take('alpha', false);
    b.take('alpha');
    expect(b.forces()).toEqual(['alpha']);
    a.take('bravo');
    expect(a.state().phase).toBe('battle');
    expect(a.state().slots.map((s) => s.player)).toEqual(['b', 'a']);
  });

  it('the limit per player is one setting', () => {
    expect(takeForceError('bravo', [{ id: 'alpha', player: 'me' }, { id: 'bravo', player: null }], ['alpha'], 1)).toBe('You can hold at most 1 force');
    expect(takeForceError('bravo', [{ id: 'alpha', player: 'me' }, { id: 'bravo', player: null }], ['alpha'], null)).toBe(null);
    const room = new BattleRoom(twoForces(), 1);
    const a = client(room, 'a');
    a.take('alpha');
    a.take('bravo');
    expect(a.errors()).toEqual(['You can hold at most 1 force']);
    expect(a.state().forceLimit).toBe(1);
    expect(a.state().phase).toBe('lobby');
  });

  it('a reconnecting player gets their forces back; a player who left can be replaced', () => {
    const room = new BattleRoom(twoForces());
    const a = client(room, 'a');
    a.take('alpha');
    a.take('bravo');
    a.close();
    const a2 = client(room, 'a');
    expect(a2.forces()).toEqual(['alpha', 'bravo']);
    expect(a2.state().phase).toBe('battle');
    a2.close();
    // Someone else takes over a force mid-battle.
    const b = client(room, 'b');
    b.take('alpha');
    expect(b.forces()).toEqual(['alpha']);
    const a3 = client(room, 'a');
    expect(a3.forces()).toEqual(['bravo']);
  });

  it('the turn resolves when every commander is ready; a player holding all forces plays alone', () => {
    const room = new BattleRoom(twoForces());
    const a = client(room, 'a');
    const b = client(room, 'b');
    a.take('alpha');
    b.take('bravo');
    a.send({ t: 'ready', ready: true });
    expect(a.state().view.turn).toBe(1);
    b.send({ t: 'ready', ready: true });
    expect(a.state().view.turn).toBe(2);
    // Solo: one player, both forces.
    const solo = new BattleRoom(twoForces());
    const s = client(solo, 's');
    s.take('alpha');
    s.take('bravo');
    s.send({ t: 'ready', ready: true });
    expect(s.state().view.turn).toBe(2);
  });
});

describe('battle room', () => {
  it('plays River Bridgehead by default', () => {
    const room = new BattleRoom();
    const a = client(room, 'a');
    expect(a.state().view.name).toBe(RIVER_BRIDGEHEAD.name);
    expect(a.state().slots).toHaveLength(RIVER_BRIDGEHEAD.forces.length);
  });

  it('restarts on a map sent by a client and goes back to the lobby', () => {
    const room = new BattleRoom(twoForces());
    const a = client(room, 'a');
    const b = client(room, 'b');
    a.take('alpha');
    b.take('bravo');
    expect(a.state().phase).toBe('battle');
    a.send({ t: 'restart', scenario: threeForces() });
    expect(a.state().view.name).toBe('Three roads');
    expect(a.state().view.map.width).toBe(6);
    expect(a.state().phase).toBe('lobby');
    expect(a.forces()).toEqual([]);
    expect(b.forces()).toEqual([]);
    expect(a.state().slots.map((s) => s.id)).toEqual(['red', 'alpha', 'green']);
    // "New battle" replays the same map.
    b.send({ t: 'restart' });
    expect(b.state().view.name).toBe('Three roads');
  });

  it('rejects a broken map and keeps the battle', () => {
    const room = new BattleRoom();
    const a = client(room, 'a');
    const bad = threeForces();
    bad.monsters = [];
    a.send({ t: 'restart', scenario: bad });
    expect(a.errors()).toEqual(['Map rejected: At least one monster is required']);
    expect(a.state().view.name).toBe(RIVER_BRIDGEHEAD.name);
  });
});
