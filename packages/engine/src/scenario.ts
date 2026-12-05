import { hexKey, offsetToAxial } from './hex.ts';
import { UNIT_TYPES, type Terrain } from './data.ts';
import type { GameState, Unit } from './types.ts';

// Map legend: . plain, f forest, h hills, ~ water. Rows are odd-r offset rows.
// A river runs north-south with two crossings (rows 6 and 10). Players hold the west bank.
const MAP = [
  '..f.....~...hh..',
  '.ff.....~....h..',
  '.f......~....ff.',
  '...hh...~~...f..',
  '...h.....~......',
  '.........~..fff.',
  '..ff.....h...ff.',
  '..f.....~.....h.',
  '........~...hhh.',
  '.ff.....~.......',
  '.fff.........ff.',
  '.....hh.~.....f.',
];

const TERRAIN: Record<string, Terrain> = { '.': 'plain', f: 'forest', h: 'hills', '~': 'water' };

type Placement = [type: string, col: number, row: number, owner: string | null];

const PLAYER_UNITS: Placement[] = [
  ['infantry', 2, 2, 'alpha'],
  ['infantry', 2, 9, 'alpha'],
  ['antiTank', 3, 6, 'alpha'],
  ['artillery', 0, 5, 'alpha'],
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
    map: { width: MAP[0].length, height: MAP.length, tiles },
    units: [...PLAYER_UNITS.map(place('players')), ...MONSTER_UNITS.map(place('monsters'))],
    slots: [
      { id: 'alpha', name: 'Commander 1' },
      { id: 'bravo', name: 'Commander 2' },
    ],
    orders: {},
    rngState: seed >>> 0,
  };
};
