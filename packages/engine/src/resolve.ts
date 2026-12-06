import { hexDistance, hexKey, type Hex } from './hex.ts';
import { createRng } from './rng.ts';
import {
  damagePerHit, hasAbility, mustAssault, shotContext, stackLimit, stepCost, unitType, hitChance, saveChance, terrainAt, visibleHexes, weaponsInRange, zocHexes,
} from './rules.ts';
import type { GameState, Order, TurnEvent, Unit } from './types.ts';

/**
 * Resolves one simultaneous turn (WEGO): all orders in `state.orders` are executed together.
 * 1. Movement on a shared timeline (faster units arrive first), partial moves when blocked.
 * 2. Fire: every attack (and return fire) uses health from the start of the fire phase,
 *    damage is applied at the end, so both sides shoot "at the same time".
 *    Exception: in an assault the defender fires first and the assaulter shoots with what is left.
 * 3. Surviving assaulters advance into the cleared target hex.
 * Pure function: returns a new state, never mutates the input.
 */
export const resolveTurn = (input: GameState): { state: GameState; events: TurnEvent[] } => {
  const state: GameState = structuredClone(input);
  const rng = createRng(state.rngState);
  const events: TurnEvent[] = [];
  const alive = () => state.units.filter((u) => u.hp > 0);
  const orderOf = (u: Unit): Order | undefined => state.orders[u.id];

  // ---------- 1. Movement ----------
  // Every step of every path gets an arrival time: MP spent so far / unit MP (fraction of the turn).
  // Steps are executed in time order, so faster units get to a contested hex first;
  // on equal time the unit with more MP wins, then a random tie-break.
  // A unit whose next step became impossible stops where it is (it keeps the part it already moved).
  const movers = alive()
    .map((u) => ({ unit: u, order: orderOf(u) }))
    .filter((m): m is { unit: Unit; order: Extract<Order, { kind: 'move' }> } => m.order?.kind === 'move')
    .map((m) => ({
      unit: m.unit, path: m.order.path, from: m.unit.pos, done: false, travelled: [] as Hex[],
      blocked: null as Extract<TurnEvent, { type: 'moveBlocked' }> | null, tie: rng.next(), firstTime: Infinity,
    }));

  const steps: { m: (typeof movers)[number]; index: number; time: number; mp: number }[] = [];
  for (const m of movers) {
    const t = unitType(m.unit);
    let spent = 0;
    let prev = m.unit.pos;
    m.path.forEach((h, index) => {
      spent += stepCost(state.map, m.unit, prev, h);
      prev = h;
      steps.push({ m, index, time: spent / t.mp, mp: t.mp });
    });
    m.firstTime = steps.find((s) => s.m === m)?.time ?? Infinity;
  }
  steps.sort((a, b) => a.time - b.time || b.mp - a.mp || a.m.tie - b.m.tie);

  for (const { m, index } of steps) {
    if (m.done) continue;
    const next = m.path[index];
    const stop = (reason: 'occupied' | 'full' | 'zoc', at: Hex) => {
      m.blocked = { type: 'moveBlocked', unitId: m.unit.id, at, reason };
      m.done = true;
    };
    const units = alive();
    const there = units.filter((u) => u.id !== m.unit.id && hexKey(u.pos) === hexKey(next));
    const zoc = zocHexes(units, m.unit.side);
    const enemyThere = there.some((u) => u.side !== m.unit.side);
    if (enemyThere || there.length >= stackLimit(state.map, next)) { stop(enemyThere ? 'occupied' : 'full', m.unit.pos); continue; }
    if (zoc.has(hexKey(m.unit.pos)) && zoc.has(hexKey(next)) && !hasAbility(m.unit, 'disengage')) { stop('zoc', m.unit.pos); continue; }
    m.unit.pos = next;
    m.travelled.push(next);
    if (index === m.path.length - 1) m.done = true;
    else if (zoc.has(hexKey(next))) stop('zoc', next);
  }
  // Events in the order units started moving: each move followed by why it stopped early.
  for (const m of [...movers].sort((a, b) => a.firstTime - b.firstTime || a.tie - b.tie)) {
    if (m.travelled.length) events.push({ type: 'move', unitId: m.unit.id, from: m.from, path: m.travelled });
    if (m.blocked) events.push(m.blocked);
  }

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

  /**
   * One unit fires at another. `lossBefore`: HP the shooter already lost in this exchange
   * (an assaulter shoots after taking return fire). Returns the damage dealt.
   */
  const fire = (attacker: Unit, target: Unit, opts: { returnFire?: boolean; assault?: boolean; closeCombat?: boolean; lossBefore?: number }) => {
    const a = snapshot(attacker);
    a.hp = Math.max(0, a.hp - (opts.lossBefore ?? 0));
    const t = snapshot(target);
    const distance = hexDistance(a.pos, t.pos);
    const ctx = shotContext(state.map, a, t, defending(t), !!opts.assault);
    let shots = 0, hits = 0, saved = 0, dealt = 0, rerolled = 0;
    for (const { weapon, count } of weaponsInRange(a, distance, !!(opts.assault || opts.closeCombat))) {
      const p = hitChance(weapon, t, ctx);
      const save = saveChance(weapon, t);
      for (let i = 0; i < count; i++) {
        shots++;
        let hit = rng.next() < p;
        // Assault: every miss is rerolled once.
        if (!hit && opts.assault) { rerolled++; hit = rng.next() < p; }
        if (!hit) continue;
        hits++;
        if (rng.d100() <= save * 100) { saved++; continue; }
        dealt += damagePerHit(weapon, t);
      }
    }
    damage.set(t.id, (damage.get(t.id) ?? 0) + dealt);
    events.push({
      type: 'attack', attackerId: a.id, targetId: t.id, returnFire: !!opts.returnFire,
      ...(opts.assault ? { assault: true, rerolled } : {}), shots, hits, saved, damage: dealt,
    });
    return dealt;
  };

  const attacks: { attacker: Unit; target: Unit; assault: boolean }[] = [];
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
    const d = hexDistance(attacker.pos, target.pos);
    const assault = !!order.assault || mustAssault(attacker);
    // An assault needs the target in the adjacent hex (it may have moved away).
    if ((assault && d !== 1) || weaponsInRange(attacker, d, assault).length === 0) {
      events.push({ type: 'attackFailed', attackerId: attacker.id, targetId: target.id, reason: 'outOfRange' });
      continue;
    }
    attacks.push({ attacker, target, assault });
  }

  const returnedFire = new Set<string>();
  const noReturn = (a: Unit, t: Unit) => hasAbility(t, 'noReturnFire') || hasAbility(a, 'noReturnFire');
  for (const { attacker, target, assault } of attacks) {
    if (assault) {
      // Assault: the defender fires first (melee weapons included, against every assault);
      // the assaulter then attacks with what is left of it, rerolling misses.
      let loss = 0;
      if (!noReturn(attacker, target) && weaponsInRange(target, 1, true).length > 0) {
        loss = fire(target, attacker, { returnFire: true, closeCombat: true });
      }
      fire(attacker, target, { assault: true, lossBefore: loss });
      continue;
    }
    fire(attacker, target, {});
    // Return fire against ordinary fire: a target that is not busy with its own attack shoots back once.
    const canReturn =
      orderOf(target)?.kind !== 'attack' &&
      !returnedFire.has(target.id) &&
      !noReturn(attacker, target) &&
      weaponsInRange(target, hexDistance(target.pos, attacker.pos)).length > 0;
    if (canReturn) {
      returnedFire.add(target.id);
      fire(target, attacker, { returnFire: true });
    }
  }

  for (const [id, dmg] of damage) {
    const u = byId.get(id)!;
    u.hp = Math.max(0, u.hp - dmg);
    if (u.hp === 0) events.push({ type: 'destroyed', unitId: id });
  }

  // ---------- 3. Assaulters advance ----------
  // An assaulter that survived takes the target hex if no enemy is left there and it can step in.
  for (const { attacker, target, assault } of attacks) {
    if (!assault || attacker.hp <= 0) continue;
    const units = state.units.filter((u) => u.hp > 0);
    const to = target.pos;
    if (units.some((u) => u.side !== attacker.side && hexKey(u.pos) === hexKey(to))) continue;
    const friends = units.filter((u) => u.side === attacker.side && u.id !== attacker.id && hexKey(u.pos) === hexKey(to)).length;
    if (friends >= stackLimit(state.map, to) || !Number.isFinite(stepCost(state.map, attacker, attacker.pos, to))) continue;
    events.push({ type: 'advance', unitId: attacker.id, from: attacker.pos, to });
    attacker.pos = to;
  }

  // ---------- 4. Cleanup ----------
  state.units = state.units.filter((u) => u.hp > 0);
  state.orders = {};
  state.turn += 1;
  state.rngState = rng.state();
  if (!state.units.some((u) => u.side === 'monsters')) state.status = 'won';
  else if (!state.units.some((u) => u.side === 'players')) state.status = 'lost';
  return { state, events };
};
