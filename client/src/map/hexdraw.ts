import type { Hex } from '@wargame/engine';

export const SIZE = 34; // hex radius in px (pointy-top)
const SQRT3 = Math.sqrt(3);
export const PAD = SIZE + 6;

export const hexCenter = (h: Hex) => ({
  x: PAD + SIZE * SQRT3 * (h.q + h.r / 2),
  y: PAD + SIZE * 1.5 * h.r,
});

export const hexCorners = (h: Hex): string => {
  const { x, y } = hexCenter(h);
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    pts.push(`${(x + SIZE * Math.cos(a)).toFixed(1)},${(y + SIZE * Math.sin(a)).toFixed(1)}`);
  }
  return pts.join(' ');
};

export const cornerPoints = (h: Hex) => {
  const { x, y } = hexCenter(h);
  return [0, 1, 2, 3, 4, 5].map((i) => {
    const a = (Math.PI / 180) * (60 * i - 30);
    return { x: x + SIZE * Math.cos(a), y: y + SIZE * Math.sin(a) };
  });
};

/** The two corners shared by adjacent hexes a and b (the edge between them). */
export const edgeSegment = (a: Hex, b: Hex) => {
  const cb = cornerPoints(b);
  const shared = cornerPoints(a).filter((p) => cb.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 0.5));
  return shared.length === 2 ? shared : null;
};

export const mapPixelSize = (width: number, height: number) => ({
  w: PAD * 2 + SIZE * SQRT3 * (width - 0.5) + SIZE,
  h: PAD * 2 + SIZE * 1.5 * (height - 1),
});

/** Small NATO-like symbol inside a 26x16 frame centred at (0,0). */
export const symbolSvg = (symbol: string): string => {
  const frame = '<rect class="sym" x="-13" y="-8" width="26" height="16"/>';
  switch (symbol) {
    case 'infantry':
      return frame + '<path class="sym" d="M-13,-8 L13,8 M13,-8 L-13,8"/>';
    case 'motorized':
      return frame + '<path class="sym" d="M-13,-8 L13,8 M13,-8 L-13,8 M0,-8 L0,8"/>';
    case 'apc':
      // Armoured personnel carriers: infantry cross with a track oval (NATO mechanized infantry).
      return frame + '<path class="sym" d="M-13,-8 L13,8 M13,-8 L-13,8"/><rect class="sym" x="-9" y="-4.5" width="18" height="9" rx="4.5"/>';
    case 'armor':
      return frame + '<rect class="sym" x="-9" y="-4.5" width="18" height="9" rx="4.5"/>';
    case 'recon':
      return frame + '<path class="sym" d="M-13,8 L13,-8"/>';
    case 'antitank':
      return frame + '<path class="sym" d="M-13,8 L0,-8 L13,8"/>';
    case 'artillery':
      return frame + '<circle class="symfill" r="3.2"/>';
    case 'mortar':
      // NATO mortar: an upward arrow standing on a small circle.
      return frame + '<path class="sym" d="M0,5 L0,-5 M-3.5,-1.5 L0,-5 L3.5,-1.5"/><circle class="sym" cy="6" r="1.6"/>';
    case 'monster':
      return '<path class="sym" d="M-11,0 Q-6,-10 0,-3 Q6,-10 11,0 Q6,10 0,3 Q-6,10 -11,0 Z"/><circle class="symfill" cx="-4" cy="0" r="1.6"/><circle class="symfill" cx="4" cy="0" r="1.6"/>';
    case 'monsterHeavy':
      return '<path class="sym" d="M-13,6 L-9,-6 L9,-6 L13,6 Z M-6,-6 L-3,-10 L3,-10 L6,-6"/><circle class="symfill" cx="0" cy="1" r="2.4"/>';
    default:
      return frame;
  }
};

/** Hex under a map pixel (inverse of hexCenter, with cube rounding). */
export const pixelToHex = (px: number, py: number): Hex => {
  const r = (py - PAD) / (SIZE * 1.5);
  const q = (px - PAD) / (SIZE * SQRT3) - r / 2;
  let rq = Math.round(q), rr = Math.round(r);
  const rs = Math.round(-q - r);
  const dq = Math.abs(rq - q), dr = Math.abs(rr - r), ds = Math.abs(rs - (-q - r));
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq, r: rr };
};

/** The edge nearest to a map pixel: the hex under it and the neighbour across the closest side. */
export const edgeAtPixel = (px: number, py: number): [Hex, Hex] => {
  const h = pixelToHex(px, py);
  const c = hexCenter(h);
  const dirs: Hex[] = [{ q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 }, { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 }];
  let best = dirs[0], bestD = Infinity;
  for (const d of dirs) {
    const n = hexCenter({ q: h.q + d.q, r: h.r + d.r });
    const d2 = Math.hypot((c.x + n.x) / 2 - px, (c.y + n.y) / 2 - py);
    if (d2 < bestD) { bestD = d2; best = d; }
  }
  return [h, { q: h.q + best.q, r: h.r + best.r }];
};
