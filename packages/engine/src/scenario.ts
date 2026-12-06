import { axialToOffset, edgeKey, hexKey, neighbors, offsetToAxial, type Hex } from './hex.ts';
import { UNIT_TYPES, type Terrain } from './data.ts';
import type { GameState, Unit } from './types.ts';

// Map legend: . plain, f forest, h hills, ~ water (impassable). Rows are odd-r offset rows.
const MAP = [
  '..f.........hh..',
  '.ff..........h..',
  '.f...........ff.',
  '...hh........f..',
  '...h............',
  '............fff.',
  '..ff.....h...ff.',
  '..f...........h.',
  '............hhh.',
  '.ff.............',
  '.fff.........ff.',
  '.....hh.......f.',
];

const TERRAIN: Record<string, Terrain> = { '.': 'plain', f: 'forest', h: 'hills', '~': 'water' };

// A river runs north-south along hex edges. In each row it passes east of this column,
// so the players hold the west bank. Two bridges cross it (rows 3 and 9).
const RIVER_WEST_COL = [7, 7, 7, 8, 8, 8, 8, 7, 7, 7, 7, 7];
const BRIDGES: [col: number, row: number][] = [[8, 3], [7, 9]]; // bridge over the east edge of this hex

const riverEdges = (): { rivers: string[]; bridges: string[] } => {
  const west = (h: Hex) => { const { col, row } = axialToOffset(h); return col <= RIVER_WEST_COL[row]; };
  const rivers = new Set<string>();
  MAP.forEach((line, row) => [...line].forEach((_, col) => {
    const h = offsetToAxial(col, row);
    if (!west(h)) return;
    for (const n of neighbors(h)) {
      const { col: c, row: r } = axialToOffset(n);
      if (r >= 0 && r < MAP.length && c >= 0 && c < line.length && !west(n)) rivers.add(edgeKey(h, n));
    }
  }));
  const bridges = BRIDGES.map(([c, r]) => edgeKey(offsetToAxial(c, r), offsetToAxial(c + 1, r)));
  for (const b of bridges) if (!rivers.has(b)) throw new Error(`Bridge ${b} is not on the river`);
  return { rivers: [...rivers], bridges };
};

type Placement = [type: string, col: number, row: number, owner: string | null];

const PLAYER_UNITS: Placement[] = [
  ['infantry', 2, 2, 'alpha'],
  ['infantry', 2, 9, 'alpha'],
  ['antiTank', 3, 6, 'alpha'],
  ['artillery', 0, 5, 'alpha'],
  ['mortars', 1, 3, 'alpha'],
  ['motorized', 3, 4, 'bravo'],
  ['lightTanks', 4, 8, 'bravo'],
  ['mediumTanks', 4, 6, 'bravo'],
  ['recon', 5, 3, 'bravo'],
];

const MONSTER_UNITS: Placement[] = [
  ['crawlers', 12, 2, null],
  ['crawlers', 13, 5, null],
  ['crawlers', 12, 9, null],
  ['carapaceCrawlers', 13, 3, null],
  ['carapaceCrawlers', 13, 7, null],
  ['hermitTank', 14, 6, null],
  // Test: an enemy right next to Infantry Battalion #1, to try fire and assault on turn 1.
  ['crawlers', 3, 2, null],
];


export const createDemoBattle = (seed = Date.now()): GameState => {
  const tiles: Record<string, Terrain> = {};
  MAP.forEach((row, r) => [...row].forEach((ch, c) => (tiles[hexKey(offsetToAxial(c, r))] = TERRAIN[ch])));
  let n = 0;
  const place = (side: Unit['side']) => ([type, col, row, owner]: Placement): Unit => ({
    id: `${side === 'players' ? 'p' : 'm'}${++n}`,
    type,
    side,
    owner,
    pos: offsetToAxial(col, row),
    hp: UNIT_TYPES[type].hp,
  });
  return {
    turn: 1,
    status: 'orders',
    map: { width: MAP[0].length, height: MAP.length, tiles, ...riverEdges() },
    units: [...PLAYER_UNITS.map(place('players')), ...MONSTER_UNITS.map(place('monsters'))],
    slots: [
      { id: 'alpha', name: 'Commander 1' },
      { id: 'bravo', name: 'Commander 2' },
    ],
    orders: {},
    rngState: seed >>> 0,
  };
};
