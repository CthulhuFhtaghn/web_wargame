import { axialToOffset, hexDistance, hexKey, offsetToAxial, parseHexKey, type Hex } from './hex.ts';
import { canAttack, expectedDamage, hasLineOfFire, mustAssault, pathTo, reachableHexes, shellOf, visibleHexes } from './rules.ts';
import type { GameState, Order } from './types.ts';
import { objectiveHexes } from './victory.ts';

/**
 * Monster AI from the design doc: "rush the nearest target".
 * - If an enemy is in weapon range, attack the one we expect to hurt most.
 * - Otherwise move to the reachable hex closest to the nearest enemy.
 * - It knows only what the monsters see (vision and line of sight, shared by all monsters).
 *   With no player in sight, monsters push west, toward the players' side of the map.
 * - If the scenario marks objective hexes (hold / protect), monsters head for the nearest one instead
 *   and stay once they stand on it. They still attack whatever is in range first.
 */
export const planMonsterOrders = (state: GameState): Record<string, Order> => {
  const orders: Record<string, Order> = {};
  const monsters = state.units.filter((u) => u.side === 'monsters' && u.hp > 0);
  const seen = visibleHexes(state.map, state.units, 'monsters');
  const targets = state.units.filter((u) => u.side === 'players' && u.hp > 0 && seen.has(hexKey(u.pos)));
  // Movement plans may only use what the monsters know: their own units and the players they see.
  const known = state.units.filter((u) => u.side === 'monsters' || targets.includes(u));
  const claimed = new Set<string>();
  const objectives = objectiveHexes(state.victory);
  const objectiveKeys = new Set(objectives.map(hexKey));

  for (const m of monsters) {
    const inRange = targets.filter((t) => canAttack(m, t) && hasLineOfFire(state.map, m, t));
    if (inRange.length) {
      // Crawlers and the Hermit Tank (melee weapons) always assault.
      const assault = mustAssault(m);
      const dmg = (t: (typeof inRange)[number]) => expectedDamage(m, t, state.map, false, assault, false, shellOf(state.units, t));
      inRange.sort((a, b) => dmg(b) - dmg(a));
      orders[m.id] = assault ? { kind: 'attack', targetId: inRange[0].id, assault: true } : { kind: 'attack', targetId: inRange[0].id };
      continue;
    }
    if (objectiveKeys.has(hexKey(m.pos))) {
      claimed.add(hexKey(m.pos));
      continue;
    }
    const goals: Hex[] = objectives.length ? objectives : targets.length ? targets.map((t) => t.pos) : [offsetToAxial(0, axialToOffset(m.pos).row)];
    const nearestDist = (h: Hex) => Math.min(...goals.map((g) => hexDistance(h, g)));
    const reach = reachableHexes(state.map, known, m);
    let best: string | null = null;
    let bestScore = nearestDist(m.pos);
    for (const [k, cost] of reach.cost) {
      if (claimed.has(k)) continue;
      const score = nearestDist(parseHexKey(k)) + cost * 0.01; // tie-break: cheaper moves
      if (score < bestScore) { bestScore = score; best = k; }
    }
    if (best) {
      claimed.add(best);
      orders[m.id] = { kind: 'move', path: pathTo(reach, parseHexKey(best))! };
    } else {
      claimed.add(hexKey(m.pos));
    }
  }
  return orders;
};
