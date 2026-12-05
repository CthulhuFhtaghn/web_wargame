import { hexDistance, hexKey, type Hex } from './hex.ts';
import { TERRAIN_COVER } from './data.ts';
import { createRng, type Rng } from './rng.ts';
import {
  damagePerHit, hasAbility, stackLimit, hitChance, saveChance, terrainAt, visibleHexes, weaponsInRange, zocHexes,
} from './rules.ts';
import type { GameState, Order, TurnEvent, Unit } from './types.ts';

/**
 * Resolves one simultaneous turn (WEGO): all orders in `state.orders` are executed together.
 * 1. Movement, one hex per step for every moving unit, in random order within a step.
 * 2. Fire: every attack (and return fire) uses health from the start of the fire phase,
 *    damage is applied at the end, so both sides shoot "at the same time".
 * Pure function: returns a new state, never mutates the input.
 */
export const resolveTurn = (input: GameState): { state: GameState; events: TurnEvent[] } => {
  const state: GameState = structuredClone(input);
  const rng = createRng(state.rngState);
  const events: TurnEvent[] = [];
  const alive = () => state.units.filter((u) => u.hp > 0);
  const orderOf = (u: Unit): Order | undefined => state.orders[u.id];

  // ---------- 1. Movement ----------
  const movers = alive()
    .map((u) => ({ unit: u, order: orderOf(u) }))
    .filter((m): m is { unit: Unit; order: Extract<Order, { kind: 'move' }> } => m.order?.kind === 'move')
    .map((m) => ({ unit: m.unit, path: m.order.path, from: m.unit.pos, done: false, travelled: [] as Hex[] }));

  const maxSteps = Math.max(0, ...movers.map((m) => m.path.length));
  for (let step = 0; step < maxSteps; step++) {
    for (const m of shuffle(movers, rng)) {
      if (m.done) continue;
      const next = m.path[step];
      if (!next) { m.done = true; continue; }
      const units = alive();
      const there = units.filter((u) => u.id !== m.unit.id && hexKey(u.pos) === hexKey(next));
      const zoc = zocHexes(units, m.unit.side);
      const enemyThere = there.some((u) => u.side !== m.unit.side);
      if (enemyThere || there.length >= stackLimit(state.map, next)) {
        events.push({ type: 'moveBlocked', unitId: m.unit.id, at: m.unit.pos, reason: enemyThere ? 'occupied' : 'full' });
        m.done = true;
        continue;
      }
      if (zoc.has(hexKey(m.unit.pos)) && zoc.has(hexKey(next)) && !hasAbility(m.unit, 'disengage')) {
        events.push({ type: 'moveBlocked', unitId: m.unit.id, at: m.unit.pos, reason: 'zoc' });
        m.done = true;
        continue;
      }
      m.unit.pos = next;
      m.travelled.push(next);
      if (zoc.has(hexKey(next)) && step < m.path.length - 1) {
        events.push({ type: 'moveBlocked', unitId: m.unit.id, at: next, reason: 'zoc' });
        m.done = true;
      }
    }
  }
  const moveEvents: TurnEvent[] = movers.filter((m) => m.travelled.length).map((m) => ({ type: 'move', unitId: m.unit.id, from: m.from, path: m.travelled }));
  events.unshift(...moveEvents);

  // ---------- 2. Fire ----------
  const startHp = new Map(state.units.map((u) => [u.id, u.hp]));
  const snapshot = (u: Unit): Unit => ({ ...u, hp: startHp.get(u.id)! });
  const damage = new Map<string, number>();
  const byId = new Map(state.units.map((u) => [u.id, u]));
  const vis = {
    players: visibleHexes(state.map, alive(), 'players'),
    monsters: visibleHexes(state.map, alive(), 'monsters'),
  };
  // A unit without an order holds its ground: it is in defence.
  const defending = (u: Unit) => !orderOf(u);

  const fire = (attacker: Unit, target: Unit, returnFire: boolean) => {
    const a = snapshot(attacker);
    const t = snapshot(target);
    const distance = hexDistance(a.pos, t.pos);
    const ctx = { distance, targetTerrainCover: TERRAIN_COVER[terrainAt(state.map, t.pos)], targetDefending: defending(t) };
    let shots = 0, hits = 0, saved = 0, dealt = 0;
    for (const { weapon, count } of weaponsInRange(a, distance)) {
      const p = hitChance(weapon, t, ctx);
      const save = saveChance(weapon, t);
      for (let i = 0; i < count; i++) {
        shots++;
        if (rng.next() >= p) continue;
        hits++;
        if (rng.d100() <= save * 100) { saved++; continue; }
        dealt += damagePerHit(weapon, t);
      }
    }
    damage.set(t.id, (damage.get(t.id) ?? 0) + dealt);
    events.push({ type: 'attack', attackerId: a.id, targetId: t.id, returnFire, shots, hits, saved, damage: dealt });
  };

  const attacks: { attacker: Unit; target: Unit }[] = [];
  for (const attacker of alive()) {
    const order = orderOf(attacker);
    if (order?.kind !== 'attack') continue;
    const target = byId.get(order.targetId);
    if (!target || target.hp <= 0) {
      events.push({ type: 'attackFailed', attackerId: attacker.id, targetId: order.targetId, reason: 'targetGone' });
      continue;
    }
    if (!vis[attacker.side].has(hexKey(target.pos))) {
      events.push({ type: 'attackFailed', attackerId: attacker.id, targetId: target.id, reason: 'notVisible' });
      continue;
    }
    if (weaponsInRange(attacker, hexDistance(attacker.pos, target.pos)).length === 0) {
      events.push({ type: 'attackFailed', attackerId: attacker.id, targetId: target.id, reason: 'outOfRange' });
      continue;
    }
    attacks.push({ attacker, target });
  }

  const returnedFire = new Set<string>();
  for (const { attacker, target } of attacks) {
    fire(attacker, target, false);
    // Return fire: a target that is not busy with its own attack shoots back once.
    const canReturn =
      orderOf(target)?.kind !== 'attack' &&
      !returnedFire.has(target.id) &&
      !hasAbility(target, 'noReturnFire') &&
      !hasAbility(attacker, 'noReturnFire') &&
      weaponsInRange(target, hexDistance(target.pos, attacker.pos)).length > 0;
    if (canReturn) {
      returnedFire.add(target.id);
      fire(target, attacker, true);
    }
  }

  for (const [id, dmg] of damage) {
    const u = byId.get(id)!;
    u.hp = Math.max(0, u.hp - dmg);
    if (u.hp === 0) events.push({ type: 'destroyed', unitId: id });
  }

  // ---------- 3. Cleanup ----------
  state.units = state.units.filter((u) => u.hp > 0);
  state.orders = {};
  state.turn += 1;
  state.rngState = rng.state();
  if (!state.units.some((u) => u.side === 'monsters')) state.status = 'won';
  else if (!state.units.some((u) => u.side === 'players')) state.status = 'lost';
  return { state, events };
};

const shuffle = <T>(arr: T[], rng: Rng): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
