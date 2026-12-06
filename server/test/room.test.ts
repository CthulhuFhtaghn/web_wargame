import { describe, expect, it } from 'vitest';
import { RIVER_BRIDGEHEAD, type ScenarioFile, type ServerMessage } from '@wargame/engine';
import { BattleRoom } from '../src/room.ts';

const client = (room: BattleRoom, token: string) => {
  const inbox: ServerMessage[] = [];
  const h = room.connect({ send: (m) => inbox.push(m) });
  const send = (m: object) => h.onMessage(JSON.stringify(m));
  send({ t: 'join', token, name: token });
  return {
    send,
    slot: () => [...inbox].reverse().find((m) => m.t === 'welcome')?.slot as string | null | undefined,
    state: () => [...inbox].reverse().find((m) => m.t === 'state') as Extract<ServerMessage, { t: 'state' }>,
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

describe('battle room', () => {
  it('plays River Bridgehead by default and gives each player a force', () => {
    const room = new BattleRoom();
    const a = client(room, 'a');
    const b = client(room, 'b');
    const c = client(room, 'c');
    expect(a.state().view.name).toBe(RIVER_BRIDGEHEAD.name);
    expect([a.slot(), b.slot(), c.slot()]).toEqual(['alpha', 'bravo', null]);
  });

  it('a player can switch to a free force, not to a taken one', () => {
    const room = new BattleRoom();
    const a = client(room, 'a');
    const b = client(room, 'b');
    b.send({ t: 'takeForce', force: 'alpha' });
    expect(b.errors()).toEqual(['This force is taken']);
    a.send({ t: 'takeForce', force: null });
    expect(a.slot()).toBe(null);
    a.send({ t: 'takeForce', force: 'nope' });
    expect(a.errors()).toEqual(['No such force']);
    b.send({ t: 'takeForce', force: 'alpha' });
    expect(b.slot()).toBe('alpha');
    expect(b.state().slots.map((s) => s.player)).toEqual(['b', null]);
  });

  it('restarts on a map sent by a client, keeping forces with the same id', () => {
    const room = new BattleRoom();
    const a = client(room, 'a');
    const b = client(room, 'b');
    a.send({ t: 'restart', scenario: threeForces() });
    expect(a.state().view.name).toBe('Three roads');
    expect(a.state().view.map.width).toBe(6);
    expect(a.slot()).toBe('alpha'); // same id kept
    expect(b.slot()).toBe('red'); // bravo is gone: first free force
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
