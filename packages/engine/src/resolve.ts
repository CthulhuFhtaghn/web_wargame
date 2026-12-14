import { hexDistance, hexKey, neighbors as neighborsOf, type Hex } from './hex.ts';
import { PASSENGER_DAMAGE_SHARE, UNIT_TYPES } from './data.ts';
import { createRng } from './rng.ts';
import {
  areaWeaponsInRange, bombardError, damagePerHit, firesBackAt, onMap, scatterChance, hasAbility, hasLineOfFire, mustAssault, sees, stanceOf, shotContext, stackLimit, stepCost, unitType, hitChance, saveChance, terrainAt, visibleHexes, weaponsInRange, zocHexes,
} from './rules.ts';
import type { GameState, Order, Shell, TurnEvent, Unit } from './types.ts';
import { acceptsPassenger, freeCapacity, transportSize, whyCantLand } from './transport.ts';
import { updateVictory } from './victory.ts';
import { updateKeyPoints } from './keyPoints.ts';

/**
 * Resolves one simultaneous turn (WEGO): all orders in `state.orders` are executed together.
 * 1. Movement on a shared timeline (faster units arrive first), partial moves when blocked.
 * 2. Fire: every attack (and return fire) and every Area Fire volley uses health from the start of the fire phase,
 *    damage is applied at the end, so both sides shoot "at the same time".
 *    Exception: in an assault the defender fires first and the assaulter shoots with what is left.
 * 3. Units that fell to their retreat threshold fall back one hex.
 * 4. Surviving assaulters advance into the cleared target hex.
 * 5. Passengers get out of transports, then units board them (transport.ts).
 * Passengers ride along all the time: they stand in their transport's hex and take no part in movement or fire.
 * Pure function: returns a new state, never mutates the input.
 */
export const resolveTurn = (input: GameState): { state: GameState; events: TurnEvent[] } => {
  const state: GameState = structuredClone(input);
  const rng = createRng(state.rngState);
  const events: TurnEvent[] = [];
  const alive = () => state.units.filter((u) => u.hp > 0);
  /** Living units on the map (not riding in a transport). */
  const field = () => alive().filter((u) => !u.carriedBy);
  const orderOf = (u: Unit): Order | undefined => state.orders[u.id];
  const unitOf = (id: string | undefined) => state.units.find((u) => u.id === id);
  /** Passengers stand wherever their transport is. */
  const syncPassengers = () => {
    for (const p of state.units) {
      const t = unitOf(p.carriedBy);
      if (t) p.pos = { ...t.pos };
    }
  };

  // ---------- 1. Movement ----------
  // Every step of every path gets an arrival time: MP spent so far / unit MP (fraction of the turn).
  // Steps are executed in time order, so faster units get to a contested hex first;
  // on equal time the unit with more MP wins, then a random tie-break.
  // A unit whose next step became impossible stops where it is (it keeps the part it already moved).
  const movers = field()
    .map((u) => ({ unit: u, order: orderOf(u) }))
    .filter((m): m is { unit: Unit; order: Extract<Order, { kind: 'move' }> } => m.order?.kind === 'move')
    .map((m) => ({
      unit: m.unit, path: m.order.path, from: m.unit.pos, done: false, travelled: [] as Hex[],
      stopOnContact: !!m.order.stopOnContact,
      // Enemies this unit already saw when the turn began: only new ones count as contact.
      seen: new Set(field().filter((e) => e.side !== m.unit.side && sees(state.map, m.unit, e)).map((e) => e.id)),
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
    const stop = (reason: 'occupied' | 'full' | 'zoc' | 'contact', at: Hex) => {
      m.blocked = { type: 'moveBlocked', unitId: m.unit.id, at, reason };
      m.done = true;
    };
    const units = field();
    // Stop on contact: a new enemy came into sight (by our move or theirs) before this step.
    if (m.stopOnContact && units.some((e) => e.side !== m.unit.side && !m.seen.has(e.id) && sees(state.map, m.unit, e))) { stop('contact', m.unit.pos); continue; }
    const there = units.filter((u) => u.id !== m.unit.id && hexKey(u.pos) === hexKey(next));
    const zoc = zocHexes(units, m.unit.side);
    const enemyThere = there.some((u) => u.side !== m.unit.side);
    if (enemyThere || there.length >= stackLimit(state.map, next)) { stop(enemyThere ? 'occupied' : 'full', m.unit.pos); continue; }
    if (zoc.has(hexKey(m.unit.pos)) && zoc.has(hexKey(next)) && !hasAbility(m.unit, 'disengage')) { stop('zoc', m.unit.pos); continue; }
    m.unit.pos = next;
    m.travelled.push(next);
    if (index === m.path.length - 1) m.done = true;
    else if (zoc.has(hexKey(next))) stop('zoc', next);
    else if (m.stopOnContact && units.some((e) => e.side !== m.unit.side && !m.seen.has(e.id) && sees(state.map, m.unit, e))) stop('contact', next);
  }
  // Events in the order units started moving: each move followed by why it stopped early.
  for (const m of [...movers].sort((a, b) => a.firstTime - b.firstTime || a.tie - b.tie)) {
    if (m.travelled.length) events.push({ type: 'move', unitId: m.unit.id, from: m.from, path: m.travelled });
    if (m.blocked) events.push(m.blocked);
  }
  syncPassengers();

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
    const ctx = shotContext(state.map, a, t, defending(t), !!opts.assault, !!(opts.assault || opts.closeCombat));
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
  for (const attacker of field()) {
    const order = orderOf(attacker);
    if (order?.kind !== 'attack') continue;
    const target = byId.get(order.targetId);
    if (!target || target.hp <= 0 || target.carriedBy) {
      events.push({ type: 'attackFailed', attackerId: attacker.id, targetId: order.targetId, reason: 'targetGone' });
      continue;
    }
    if (!vis[attacker.side].has(hexKey(target.pos))) {
      events.push({ type: 'attackFailed', attackerId: attacker.id, targetId: target.id, reason: 'notVisible' });
      continue;
    }
    if (!hasLineOfFire(state.map, attacker, target)) {
      events.push({ type: 'attackFailed', attackerId: attacker.id, targetId: target.id, reason: 'noLineOfSight' });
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

  // Area Fire (heavy artillery): every shell of the volley is aimed at the ordered hex, seen or not.
  // A shell scatters with the weapon's scatter chance into a random neighbouring hex of the map; it falls on a random
  // unit standing where it lands (either side: scattered shells can hit friends), which then rolls hit and save as usual.
  // Nobody fires back at artillery (No Return Fire).
  for (const attacker of field()) {
    const order = orderOf(attacker);
    if (order?.kind !== 'bombard') continue;
    const a = snapshot(attacker);
    if (bombardError(state.map, a, order.hex)) continue; // checked when ordered; nothing changes it before fire
    const shells: Shell[] = [];
    let total = 0;
    const d = hexDistance(a.pos, order.hex);
    for (const { weapon, count } of areaWeaponsInRange(a, d)) {
      const scatter = scatterChance(weapon.scatter!, d);
      for (let i = 0; i < count; i++) {
        let at = order.hex;
        let scattered = false;
        if (rng.next() < scatter) {
          const around = neighborsOf(order.hex).filter((h) => onMap(state.map, h));
          if (around.length) { at = around[Math.floor(rng.next() * around.length)]; scattered = true; }
        }
        const shell: Shell = { at, scattered, damage: 0, seen: vis[a.side].has(hexKey(at)) };
        // Passengers are not hit directly: they suffer through their transport.
        const here = field().filter((u) => hexKey(u.pos) === hexKey(at) && u.id !== a.id);
        if (here.length) {
          const t = snapshot(here[Math.floor(rng.next() * here.length)]);
          shell.targetId = t.id;
          const ctx = shotContext(state.map, a, t, defending(t));
          shell.hit = rng.next() < hitChance(weapon, t, ctx);
          if (shell.hit) {
            shell.saved = rng.d100() <= saveChance(weapon, t) * 100;
            if (!shell.saved) shell.damage = damagePerHit(weapon, t);
          }
          damage.set(t.id, (damage.get(t.id) ?? 0) + shell.damage);
          total += shell.damage;
        }
        shells.push(shell);
      }
    }
    events.push({ type: 'bombard', attackerId: a.id, aim: order.hex, shells, damage: total });
  }

  const returnedFire = new Set<string>();
  const noReturn = (a: Unit, t: Unit) => hasAbility(t, 'noReturnFire') || hasAbility(a, 'noReturnFire');
  for (const { attacker, target, assault } of attacks) {
    if (assault) {
      // Assault: the defender fires first (melee weapons included, against every assault);
      // the assaulter then attacks with what is left of it, rerolling misses.
      let loss = 0;
      if (!noReturn(attacker, target) && firesBackAt(target, attacker) && weaponsInRange(target, 1, true).length > 0) {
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
      firesBackAt(target, attacker) &&
      hasLineOfFire(state.map, target, attacker) &&
      weaponsInRange(target, hexDistance(target.pos, attacker.pos)).length > 0;
    if (canReturn) {
      returnedFire.add(target.id);
      fire(target, attacker, { returnFire: true });
    }
  }

  for (const [id, dmg] of [...damage]) {
    const u = byId.get(id)!;
    const lost = Math.min(u.hp, dmg);
    u.hp -= lost;
    if (u.hp === 0) events.push({ type: 'destroyed', unitId: id });
    // Passengers suffer with their transport: a part of the share of HP it lost.
    if (!lost) continue;
    for (const p of state.units.filter((x) => x.carriedBy === u.id && x.hp > 0)) {
      const loss = Math.min(p.hp, Math.max(1, Math.round((unitType(p).hp * lost * PASSENGER_DAMAGE_SHARE) / unitType(u).hp)));
      p.hp -= loss;
      damage.set(p.id, (damage.get(p.id) ?? 0) + loss);
      events.push({ type: 'passengerHit', unitId: p.id, transportId: u.id, damage: loss });
      if (p.hp === 0) events.push({ type: 'destroyed', unitId: p.id });
    }
  }

  // A destroyed transport's surviving passengers are put down in its hex.
  for (const p of alive()) {
    const t = unitOf(p.carriedBy);
    if (!t || t.hp > 0) continue;
    delete p.carriedBy;
    p.pos = { ...t.pos };
    events.push({ type: 'bailOut', unitId: p.id, transportId: t.id, at: p.pos });
  }

  // ---------- 3. Retreat on losses ----------
  // A unit that took losses this turn and fell to its retreat threshold falls back one hex, away from the enemy.
  const retreated = new Set<string>();
  for (const u of field()) {
    const at = stanceOf(u).retreatAt;
    if (!at || !(damage.get(u.id) ?? 0) || u.hp > (unitType(u).hp * at) / 100) continue;
    const to = retreatHex(u);
    if (!to) continue;
    events.push({ type: 'retreat', unitId: u.id, from: u.pos, to });
    u.pos = to;
    retreated.add(u.id);
  }

  // ---------- 4. Assaulters advance ----------
  // An assaulter that survived takes the target hex if no enemy is left there and it can step in.
  for (const { attacker, target, assault } of attacks) {
    if (!assault || attacker.hp <= 0 || retreated.has(attacker.id)) continue;
    const units = field();
    const to = target.pos;
    if (units.some((u) => u.side !== attacker.side && hexKey(u.pos) === hexKey(to))) continue;
    const friends = units.filter((u) => u.side === attacker.side && u.id !== attacker.id && hexKey(u.pos) === hexKey(to)).length;
    if (friends >= stackLimit(state.map, to) || !Number.isFinite(stepCost(state.map, attacker, attacker.pos, to))) continue;
    events.push({ type: 'advance', unitId: attacker.id, from: attacker.pos, to });
    attacker.pos = to;
  }

  syncPassengers();

  // ---------- 5. Transport ----------
  // First passengers get out (freeing room), then units board. Each happens where the transport stands now.
  const transportFailed = (u: Unit, transportId: string, reason: Extract<TurnEvent, { type: 'transportFailed' }>['reason']) =>
    events.push({ type: 'transportFailed', unitId: u.id, transportId, reason });
  const byTie = (list: Unit[]) => list.map((u) => ({ u, tie: rng.next() })).sort((a, b) => a.tie - b.tie).map((x) => x.u);
  for (const p of byTie(alive().filter((u) => orderOf(u)?.kind === 'disembark'))) {
    const order = orderOf(p) as Extract<Order, { kind: 'disembark' }>;
    const t = unitOf(p.carriedBy);
    if (!t || t.hp <= 0) continue; // already bailed out
    const units = alive();
    // The chosen hex if it is still next to the transport, otherwise the transport's own hex.
    const options = hexDistance(order.to, t.pos) <= 1 ? [order.to, t.pos] : [t.pos];
    const to = options.find((h) => !whyCantLand(state.map, units, p, t.pos, h));
    if (!to) { transportFailed(p, t.id, 'blocked'); continue; }
    delete p.carriedBy;
    p.pos = { ...to };
    events.push({ type: 'disembark', unitId: p.id, transportId: t.id, from: { ...t.pos }, to: { ...to } });
  }
  for (const p of byTie(alive().filter((u) => orderOf(u)?.kind === 'embark' && !u.carriedBy))) {
    const order = orderOf(p) as Extract<Order, { kind: 'embark' }>;
    const t = unitOf(order.transportId);
    if (!t || t.hp <= 0 || t.carriedBy) { transportFailed(p, order.transportId, 'transportGone'); continue; }
    const d = hexDistance(p.pos, t.pos);
    if (d > 1 || (d === 1 && !Number.isFinite(stepCost(state.map, p, p.pos, t.pos)))) { transportFailed(p, t.id, 'tooFar'); continue; }
    if (!acceptsPassenger(t, p)) { transportFailed(p, t.id, 'notAllowed'); continue; }
    if (freeCapacity(state.units, t) < transportSize(p)) { transportFailed(p, t.id, 'full'); continue; }
    events.push({ type: 'embark', unitId: p.id, transportId: t.id, from: { ...p.pos }, to: { ...t.pos } });
    p.carriedBy = t.id;
    p.pos = { ...t.pos };
  }

  // ---------- 6. Deploy ----------
  // Units with deployTurns (heavy artillery) pack up when they move or retreat and need that many still turns to fire again.
  const moved = new Set(events.flatMap((e) => (e.type === 'move' || e.type === 'retreat' || e.type === 'advance' ? [e.unitId] : [])));
  for (const u of alive()) {
    const turns = UNIT_TYPES[u.type]?.deployTurns;
    if (!turns) continue;
    if (moved.has(u.id)) u.packed = turns;
    else if (u.packed) u.packed -= 1;
    if (!u.packed) delete u.packed;
  }

  // ---------- 7. Key points: capture, then healing ----------
  state.units = state.units.filter((u) => u.hp > 0);
  events.push(...updateKeyPoints(state.map, state.units, (u) => unitType(u).hp));

  // ---------- 8. Cleanup ----------
  state.orders = {};
  state.turn += 1;
  state.rngState = rng.state();
  updateVictory(state);
  return { state, events };

  /** Best adjacent hex to fall back to: farther from every enemy, enterable, not full. Ignores ZOC. */
  function retreatHex(u: Unit): Hex | null {
    const units = field();
    const enemies = units.filter((e) => e.side !== u.side);
    const nearest = (h: Hex) => Math.min(...enemies.map((e) => hexDistance(h, e.pos)));
    const now = nearest(u.pos);
    let best: { h: Hex; d: number; cost: number; tie: number } | null = null;
    for (const h of neighborsOf(u.pos)) {
      const cost = stepCost(state.map, u, u.pos, h);
      if (!Number.isFinite(cost) || cost > unitType(u).mp) continue;
      const here = units.filter((x) => x.id !== u.id && hexKey(x.pos) === hexKey(h));
      if (here.some((x) => x.side !== u.side) || here.length >= stackLimit(state.map, h)) continue;
      const d = nearest(h);
      if (d <= now) continue;
      const c = { h, d, cost, tie: rng.next() };
      if (!best || c.d > best.d || (c.d === best.d && (c.cost < best.cost || (c.cost === best.cost && c.tie < best.tie)))) best = c;
    }
    return best?.h ?? null;
  }
};
