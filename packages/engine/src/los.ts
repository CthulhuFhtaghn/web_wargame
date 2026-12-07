import { hexDistance, hexKey, type Hex } from './hex.ts';
import type { GameMap } from './types.ts';

/**
 * Line of sight, hex-wargame style.
 * The line runs from hex centre to hex centre; only the hexes strictly between the two ends matter
 * (a unit in a forest can be seen, the forest only gives it cover).
 * - Forest, city and village block, unless one of the two ends is on hills (they see over them).
 * - Hills block, unless both ends are on hills.
 * - A line that runs exactly along a hex edge is blocked only if it is blocked on both sides of that edge.
 * - Adjacent hexes always see each other.
 */

/** Hexes strictly between a and b along the straight line, nudged to one side of any hex edge it touches. */
const lineBetween = (a: Hex, b: Hex, nudge: number): Hex[] => {
  const n = hexDistance(a, b);
  const out: Hex[] = [];
  // Cube coordinates (x = q, z = r, y = -q - r) with a tiny offset so ties round the same way.
  const ax = a.q + nudge, az = a.r + nudge, ay = -a.q - a.r - 2 * nudge;
  const bx = b.q + nudge, bz = b.r + nudge, by = -b.q - b.r - 2 * nudge;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
    let rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
    const dx = Math.abs(rx - x), dy = Math.abs(ry - y), dz = Math.abs(rz - z);
    if (dx > dy && dx > dz) rx = -ry - rz;
    else if (dy > dz) ry = -rx - rz;
    else rz = -rx - ry;
    out.push({ q: rx, r: rz });
  }
  return out;
};

const onHills = (map: GameMap, h: Hex) => map.tiles[hexKey(h)] === 'hills';

/** True if a unit at `a` can see hex `b` (range is checked separately). */
export const hasLineOfSight = (map: GameMap, a: Hex, b: Hex): boolean => {
  if (hexDistance(a, b) <= 1) return true;
  const highA = onHills(map, a), highB = onHills(map, b);
  const blocks = (h: Hex) => {
    const t = map.tiles[hexKey(h)];
    if (t === 'hills' && !(highA && highB)) return true;
    const tall = t === 'forest' || t === 'city' || !!map.overlays?.[hexKey(h)]?.includes('village');
    return tall && !highA && !highB;
  };
  const clear = (nudge: number) => !lineBetween(a, b, nudge).some(blocks);
  return clear(1e-6) || clear(-1e-6);
};
