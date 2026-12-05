import { hexDistance, hexKey, parseHexKey } from './hex.ts';
import { canAttack, expectedDamage, mustAssault, pathTo, reachableHexes } from './rules.ts';
import type { GameState, Order } from './types.ts';

/**
 * Monster AI from the design doc: "rush the nearest target".
 * - If an enemy is in weapon range, attack the one we expect to hurt most.
 * - Otherwise move to the reachable hex closest to the nearest enemy.
 * The AI is omniscient for now (sees all units); fog for AI can come later.
 */
export const planMonsterOrders = (state: GameState): Record<string, Order> => {
  const orders: Record<string, Order> = {};
  const monsters = state.units.filter((u) => u.side === 'monsters' && u.hp > 0);
  const targets = state.units.filter((u) => u.side === 'players' && u.hp > 0);
  if (!targets.length) return orders;
  const claimed = new Set<string>();

  for (const m of monsters) {
    const inRange = targets.filter((t) => canAttack(m, t));
    if (inRange.length) {
      // Crawlers and the Hermit Tank (melee weapons) always assault.
      const assault = mustAssault(m);
      inRange.sort((a, b) => expectedDamage(m, b, state.map, false, assault) - expectedDamage(m, a, state.map, false, assault));
      orders[m.id] = assault ? { kind: 'attack', targetId: inRange[0].id, assault: true } : { kind: 'attack', targetId: inRange[0].id };
      continue;
    }
    const nearestDist = (h: { q: number; r: number }) => Math.min(...targets.map((t) => hexDistance(h, t.pos)));
    const reach = reachableHexes(state.map, state.units, m);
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
