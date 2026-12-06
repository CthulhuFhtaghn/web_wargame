// SVG drawing of the map, shared by the battle screen and the map editor. Pure functions: they take
// the data to draw and return SVG markup.
import { parseHexKey, unitType, type BattleVictory, type GameMap, type Hex, type PlayerSlot, type Unit } from '@wargame/engine';
import { edgeSegment, hexCenter, hexCorners, symbolSvg } from './hexdraw.ts';

/** Each player force gets its own tint of the players' counter colour, by its place in the scenario. */
export const FORCE_TINTS = ['#c9dcf5', '#cdebc6', '#f1e3a6', '#dccff4', '#bfe9e4', '#f4d2b5', '#e9c9e6', '#d9dde3'];
export const forceTint = (slots: PlayerSlot[], slotId: string | null) => {
  const i = slots.findIndex((s) => s.id === slotId);
  return FORCE_TINTS[(i < 0 ? 0 : i) % FORCE_TINTS.length];
};

const forestDeco = (h: Hex) => {
  const { x, y } = hexCenter(h);
  return [[-10, -4], [8, -8], [0, 8], [12, 8], [-12, 10]]
    .map(([dx, dy]) => `<path d="M${x + dx},${y + dy - 7} l5,9 h-10 z" fill="#27401f" opacity=".8" pointer-events="none"/>`)
    .join('');
};
const hillsDeco = (h: Hex) => {
  const { x, y } = hexCenter(h);
  return `<path d="M${x - 16},${y + 8} q8,-14 16,0 q8,-12 16,0" fill="none" stroke="#5d5136" stroke-width="2" pointer-events="none"/>`;
};

/** Terrain fill and decorations. */
export const terrainSvg = (map: GameMap) => {
  let s = '';
  for (const [k, terrain] of Object.entries(map.tiles)) {
    const hex = parseHexKey(k);
    s += `<polygon class="hex t-${terrain}" points="${hexCorners(hex)}"/>`;
    if (terrain === 'forest') s += forestDeco(hex);
    if (terrain === 'hills') s += hillsDeco(hex);
  }
  return s;
};

const line = (cls: string, a: { x: number; y: number }, b: { x: number; y: number }) =>
  `<line class="${cls}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}"/>`;

/** Rivers along hex edges, bridges across them. */
export const riversSvg = (map: GameMap) => {
  let s = '';
  for (const e of map.rivers) {
    const [a, b] = e.split('|').map(parseHexKey);
    const seg = edgeSegment(a, b);
    if (seg) s += line('river', seg[0], seg[1]);
  }
  for (const e of map.bridges) s += bridgeSvg(e);
  return s;
};

export const bridgeSvg = (edge: string, cls = '') => {
  const [a, b] = edge.split('|').map(parseHexKey);
  const ca = hexCenter(a), cb = hexCenter(b);
  const mx = (ca.x + cb.x) / 2, my = (ca.y + cb.y) / 2;
  const len = Math.hypot(cb.x - ca.x, cb.y - ca.y);
  const dx = ((cb.x - ca.x) / len) * 15, dy = ((cb.y - ca.y) / len) * 15;
  const p = { x: mx - dx, y: my - dy }, q = { x: mx + dx, y: my + dy };
  return line(`bridge ${cls}`, p, q) + line(`bridge-deck ${cls}`, p, q);
};

/** Objective hexes: a dashed outline and a flag (gold = hold, blue = protect; grey once failed). */
export const objectivesSvg = (victory: Pick<BattleVictory, 'objectives'>) => {
  let s = '';
  for (const o of victory.objectives) {
    if (o.kind !== 'hold' && o.kind !== 'protect') continue;
    const cls = `obj obj-${o.kind} obj-${o.status}`;
    for (const h of o.hexes) {
      const { x, y } = hexCenter(h);
      s += `<g class="${cls}" pointer-events="none"><polygon class="obj-outline" points="${hexCorners(h)}"/>` +
        `<path class="obj-pole" d="M${x + 12},${y - 4} v-22"/><path class="obj-flag" d="M${x + 12},${y - 26} h12 l-4,5 l4,5 h-12 z"/></g>`;
    }
  }
  return s;
};

export interface CounterOptions {
  /** Body colour for player units (force tint). */
  tint?: string;
  selected?: boolean;
  targetable?: boolean;
  locked?: boolean;
  /** Pixel offset inside a stack. */
  offset?: number;
  /** Pixel position overriding the hex (animation). */
  at?: { x: number; y: number };
  opacity?: number;
  /** Order marker: a shield (no order = defending) or a dot (has an order). */
  badge?: 'defend' | 'order';
}

/** A unit counter: frame, NATO-like symbol, short name and HP bar. */
export const counterSvg = (u: Unit, o: CounterOptions = {}) => {
  const t = unitType(u);
  const c = o.at ?? hexCenter(u.pos);
  const off = o.at ? 0 : o.offset ?? 0;
  const x = c.x + off, y = c.y + off;
  const hpFrac = u.hp / t.hp;
  const hpColor = hpFrac > 0.6 ? '#5fbf6a' : hpFrac > 0.3 ? '#e3b341' : '#d9534f';
  const cls = ['counter', u.side, o.selected ? 'selected' : '', o.locked ? 'locked' : ''].join(' ');
  let s = `<g class="${cls}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" opacity="${(o.opacity ?? 1).toFixed(2)}">`;
  if (o.targetable) s += '<circle class="targetable" r="28"/>';
  s += `<rect class="body" x="-22" y="-18" width="44" height="34" rx="4"${o.tint ? ` style="fill:${o.tint}"` : ''}/>`;
  s += `<g transform="translate(0,-6)">${symbolSvg(t.symbol)}</g>`;
  s += `<text class="lbl" y="11">${t.short}</text>`;
  s += `<rect x="-20" y="12.5" width="40" height="3" fill="#3a1d1d"/><rect x="-20" y="12.5" width="${(40 * hpFrac).toFixed(1)}" height="3" fill="${hpColor}"/>`;
  if (o.badge === 'defend') s += '<path class="order-badge" transform="translate(16,-17)" d="M0,-6 L6,-3 L5,4 L0,8 L-5,4 L-6,-3 Z"/>';
  else if (o.badge === 'order') s += '<circle class="order-badge" cx="18" cy="-15" r="4"/>';
  return s + '</g>';
};

/** Stack of units in one hex, fanned out; `top` (if in the stack) is drawn on top. */
export const stackSvg = (here: Unit[], top: string | null, draw: (u: Unit, offset: number) => string) => {
  const ordered = [...here.filter((u) => u.id !== top), ...here.filter((u) => u.id === top)];
  let s = ordered.map((u, i) => draw(u, (i - (ordered.length - 1)) * 8)).join(''); // top unit at the hex centre, the rest peek out up-left
  if (here.length > 1) {
    const { x, y } = hexCenter(here[0].pos);
    s += `<g transform="translate(${x - 24},${y + 10})"><circle class="stack-badge" r="8"/><text class="stack-num" y="3.5">${here.length}</text></g>`;
  }
  return s;
};

/** Invisible hit areas on top of everything, for clicks and hover (data-hex). */
export const hitAreasSvg = (map: GameMap) =>
  Object.keys(map.tiles).map((k) => `<polygon class="hex-hit" data-hex="${k}" points="${hexCorners(parseHexKey(k))}"/>`).join('');
