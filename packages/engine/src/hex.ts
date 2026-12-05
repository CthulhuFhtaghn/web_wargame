// Axial hex coordinates (pointy-top). See https://www.redblobgames.com/grids/hexagons/
export interface Hex {
  q: number;
  r: number;
}

export const hexKey = (h: Hex): string => `${h.q},${h.r}`;

export const parseHexKey = (k: string): Hex => {
  const [q, r] = k.split(',').map(Number);
  return { q, r };
};

/** Order-independent key of the edge between two adjacent hexes. */
export const edgeKey = (a: Hex, b: Hex): string => {
  const ka = hexKey(a), kb = hexKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
};

export const hexEquals = (a: Hex, b: Hex): boolean => a.q === b.q && a.r === b.r;

const DIRECTIONS: Hex[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

export const neighbors = (h: Hex): Hex[] => DIRECTIONS.map((d) => ({ q: h.q + d.q, r: h.r + d.r }));

export const hexDistance = (a: Hex, b: Hex): number =>
  (Math.abs(a.q - b.q) + Math.abs(a.q + a.r - b.q - b.r) + Math.abs(a.r - b.r)) / 2;

/** Rectangular maps are stored by (col,row) "odd-r" offset; convert to axial. */
export const offsetToAxial = (col: number, row: number): Hex => ({ q: col - Math.floor(row / 2), r: row });

export const axialToOffset = (h: Hex): { col: number; row: number } => ({
  col: h.q + Math.floor(h.r / 2),
  row: h.r,
});
