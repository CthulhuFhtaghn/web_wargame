// Unit and weapon stats from the design doc docs/unit-design.md ("Unit Design: Battalions & Monsters").
// Keep this file in sync with the doc: it is the single source of numbers for the game.

export type Side = 'players' | 'monsters';
export type MoveType = 'foot' | 'wheeled' | 'tracked';
export type Terrain = 'plain' | 'forest' | 'hills' | 'water' | 'city' | 'swamp';
/** Features that lie on top of the terrain, in a separate map layer. A hex may have several. */
export type Overlay = 'road' | 'fortification' | 'village';
export const OVERLAYS: Overlay[] = ['road', 'fortification', 'village'];
export type Ability = 'breakthrough' | 'disengage' | 'indirectFire' | 'deploy' | 'noReturnFire' | 'cantCrossRivers' | 'cantAssault' | 'areaFire';

export interface WeaponProfile {
  id: string;
  name: string;
  accuracy: number;
  penetration: number;
  damage: number;
  minRange: number;
  maxRange: number;
  /** Melee weapons are used only in an assault (and when returning fire against one). */
  melee?: boolean;
  /** Area Fire weapons: chance (%) that a shell lands in a random neighbouring hex instead of the aimed one, see scatterChance. */
  scatter?: Scatter;
}

/** Scatter chance in % at distance d: min(max, base + perHex * d). Rolled for every shell of a volley. */
export interface Scatter {
  base: number;
  perHex: number;
  max: number;
}

export interface UnitType {
  id: string;
  name: string;
  /** Short label for the counter on the map. */
  short: string;
  /** Counter symbol family, used by the client to draw a NATO-like icon. */
  symbol: 'infantry' | 'motorized' | 'apc' | 'armor' | 'recon' | 'antitank' | 'artillery' | 'mortar' | 'monster' | 'monsterHeavy';
  side: Side;
  hp: number;
  mp: number;
  moveType: MoveType;
  armor: number;
  defence: number;
  damageCap: number;
  vision: number;
  weapons: { weapon: string; count: number }[];
  abilities: Ability[];
  /** Deploy: turns the unit must stand still after a move before it can fire again (none = fires at once). */
  deployTurns?: number;
  /** Transport: how many passenger slots it has (see transportSize). Missing = not a transport. */
  transportCapacity?: number;
  /** Passenger: how many transport slots it takes. Missing = can't ride in a transport. */
  transportSize?: number;
}

const w = (id: string, name: string, accuracy: number, penetration: number, damage: number, maxRange: number, minRange = 1, melee = false): WeaponProfile => ({
  id, name, accuracy, penetration, damage, minRange, maxRange, ...(melee ? { melee } : {}),
});

export const WEAPONS: Record<string, WeaponProfile> = Object.fromEntries(
  [
    // Player weapons
    w('rifles', 'Rifles', 30, 0, 1, 1),
    w('carbines', 'Carbines', 25, 0, 1, 1),
    w('mg', 'Machine guns', 40, 10, 1, 1),
    w('acMg', 'Armored-car MGs', 35, 10, 1, 1),
    w('coaxMg', 'Coaxial MGs', 35, 10, 1, 1),
    w('lightGuns', 'Light guns', 40, 25, 1, 1),
    w('mainGuns', 'Main guns', 45, 40, 2, 2),
    w('atGuns', 'AT guns', 45, 55, 3, 2),
    w('howitzers', 'Howitzers', 35, 30, 2, 8, 2),
    w('mortars', 'Mortars', 30, 10, 1, 4, 2),
    { ...w('heavyHowitzers', 'Heavy howitzers (203 mm)', 45, 65, 4, 12, 3), scatter: { base: 10, perHex: 4, max: 60 } },
    // Monster weapons
    w('claws', 'Claws', 25, 0, 1, 1, 1, true),
    w('mandibles', 'Mandibles', 35, 20, 1, 1),
    w('heavyCannon', 'Heavy cannon', 60, 70, 4, 1),
  ].map((x) => [x.id, x]),
);

const u = (t: UnitType): UnitType => t;

export const UNIT_TYPES: Record<string, UnitType> = Object.fromEntries(
  [
    u({ id: 'infantry', name: 'Infantry Battalion', short: 'INF', symbol: 'infantry', side: 'players',
      hp: 10, mp: 2, moveType: 'foot', armor: 0, defence: 20, damageCap: 1, vision: 1,
      weapons: [{ weapon: 'rifles', count: 8 }, { weapon: 'mg', count: 2 }], abilities: [], transportSize: 1 }),
    // Motorized infantry is the riflemen alone, with the stats of an Infantry Battalion: they ride in an APC battalion
    // (see transport.ts) and fight on foot.
    u({ id: 'motorized', name: 'Motorized Infantry', short: 'MOT', symbol: 'motorized', side: 'players',
      hp: 10, mp: 2, moveType: 'foot', armor: 0, defence: 20, damageCap: 1, vision: 1,
      weapons: [{ weapon: 'rifles', count: 8 }, { weapon: 'mg', count: 2 }], abilities: [], transportSize: 1 }),
    u({ id: 'apc', name: 'APC Battalion', short: 'APC', symbol: 'apc', side: 'players',
      hp: 6, mp: 3, moveType: 'wheeled', armor: 30, defence: 10, damageCap: 6, vision: 1,
      weapons: [{ weapon: 'mg', count: 2 }], abilities: ['cantCrossRivers', 'cantAssault'], transportCapacity: 1 }),
    u({ id: 'lightTanks', name: 'Light Tanks', short: 'LT', symbol: 'armor', side: 'players',
      hp: 8, mp: 4, moveType: 'tracked', armor: 40, defence: 15, damageCap: 8, vision: 2,
      weapons: [{ weapon: 'lightGuns', count: 3 }, { weapon: 'coaxMg', count: 3 }], abilities: ['breakthrough', 'cantCrossRivers'] }),
    u({ id: 'mediumTanks', name: 'Medium Tanks', short: 'MT', symbol: 'armor', side: 'players',
      hp: 8, mp: 3, moveType: 'tracked', armor: 60, defence: 10, damageCap: 8, vision: 1,
      weapons: [{ weapon: 'mainGuns', count: 2 }, { weapon: 'coaxMg', count: 3 }], abilities: ['breakthrough', 'cantCrossRivers'] }),
    u({ id: 'recon', name: 'Recon Battalion', short: 'REC', symbol: 'recon', side: 'players',
      hp: 6, mp: 5, moveType: 'wheeled', armor: 0, defence: 25, damageCap: 1, vision: 5,
      weapons: [{ weapon: 'carbines', count: 4 }, { weapon: 'acMg', count: 2 }], abilities: ['disengage', 'cantCrossRivers'] }),
    u({ id: 'antiTank', name: 'Anti-Tank Battalion', short: 'AT', symbol: 'antitank', side: 'players',
      hp: 6, mp: 2, moveType: 'foot', armor: 0, defence: 15, damageCap: 1, vision: 1,
      weapons: [{ weapon: 'atGuns', count: 3 }], abilities: ['cantAssault'], transportSize: 1 }),
    u({ id: 'artillery', name: 'Field Artillery', short: 'ART', symbol: 'artillery', side: 'players',
      hp: 6, mp: 2, moveType: 'wheeled', armor: 0, defence: 10, damageCap: 1, vision: 1,
      weapons: [{ weapon: 'howitzers', count: 3 }], abilities: ['indirectFire', 'deploy', 'noReturnFire', 'cantCrossRivers', 'cantAssault'] }),
    u({ id: 'heavyHowitzer', name: 'Heavy Howitzer Battalion', short: 'HH', symbol: 'artillery', side: 'players',
      hp: 6, mp: 1, moveType: 'wheeled', armor: 0, defence: 5, damageCap: 1, vision: 1,
      weapons: [{ weapon: 'heavyHowitzers', count: 3 }], abilities: ['indirectFire', 'areaFire', 'deploy', 'noReturnFire', 'cantCrossRivers', 'cantAssault'],
      deployTurns: 2 }),
    u({ id: 'mortars', name: 'Mortar Battalion', short: 'MOR', symbol: 'mortar', side: 'players',
      hp: 6, mp: 2, moveType: 'foot', armor: 0, defence: 15, damageCap: 1, vision: 1,
      weapons: [{ weapon: 'mortars', count: 4 }], abilities: ['indirectFire', 'cantAssault'], transportSize: 1 }),
    u({ id: 'crawlers', name: 'Crawlers', short: 'CRW', symbol: 'monster', side: 'monsters',
      hp: 12, mp: 3, moveType: 'foot', armor: 0, defence: 15, damageCap: 1, vision: 1,
      weapons: [{ weapon: 'claws', count: 8 }], abilities: [] }),
    u({ id: 'carapaceCrawlers', name: 'Carapace Crawlers', short: 'CAR', symbol: 'monster', side: 'monsters',
      hp: 10, mp: 2, moveType: 'foot', armor: 85, defence: 15, damageCap: 2, vision: 1,
      weapons: [{ weapon: 'mandibles', count: 6 }], abilities: [] }),
    u({ id: 'hermitTank', name: 'Hermit Tank', short: 'HRM', symbol: 'monsterHeavy', side: 'monsters',
      hp: 12, mp: 2, moveType: 'tracked', armor: 90, defence: 5, damageCap: 12, vision: 2,
      weapons: [{ weapon: 'claws', count: 4 }, { weapon: 'heavyCannon', count: 1 }], abilities: [] }),
  ].map((x) => [x.id, x]),
);

/** Movement point cost to enter a hex. Infinity = impassable. */
export const MOVE_COST: Record<Terrain, Record<MoveType, number>> = {
  plain: { foot: 1, wheeled: 1, tracked: 1 },
  forest: { foot: 2, wheeled: 3, tracked: 2 },
  hills: { foot: 2, wheeled: 2, tracked: 2 },
  water: { foot: Infinity, wheeled: Infinity, tracked: Infinity },
  // Streets and rubble slow vehicles down.
  city: { foot: 1, wheeled: 2, tracked: 2 },
  // Vehicles bog down: only a road takes them through a swamp.
  swamp: { foot: 2, wheeled: Infinity, tracked: Infinity },
};

/** MP for a step from one road hex into an adjacent road hex, whatever the terrain (half the open-ground cost). */
export const ROAD_MOVE_COST = 0.5;

/** Terrain cover, added to the target's resistance. */
export const TERRAIN_COVER: Record<Terrain, number> = { plain: 0, forest: 30, hills: 20, water: 0, city: 20, swamp: 0 };
/** Vehicles (wheeled, tracked) in a city get this instead of the city cover: tight streets make them easy prey. */
export const CITY_VEHICLE_COVER = -10;
/** Accuracy bonus for player foot units in close combat (an assault, or fire back at one) when either hex is a city. */
export const CITY_INFANTRY_CLOSE_COMBAT_BONUS = 10;
/** Overlay cover, added to the terrain cover of the hex. Roads give none. */
export const OVERLAY_COVER: Record<Overlay, number> = { road: 0, fortification: 20, village: 10 };

/**
 * Stacking: how many units of ONE side may share a hex. Enemies never share a hex.
 * Proposed values, tune freely: open ground fits a bigger force, forest and hills are cramped.
 */
export const STACK_LIMIT: Record<Terrain, number> = { plain: 3, forest: 2, hills: 2, water: 0, city: 3, swamp: 2 };

export const DEFEND_BONUS = 15;
/** Extra MP to cross a river edge without a bridge. */
export const RIVER_CROSSING_COST = 1;
/** Added to the target's resistance when it is assaulted across a river (no bridge). */
export const RIVER_ASSAULT_PENALTY = 20;
/** Assault over a bridge: smaller, but still a penalty. */
export const BRIDGE_ASSAULT_PENALTY = 10;
/** Armor at or above this counts as heavy for the return-fire setting; below (soft included) is light. */
export const HEAVY_ARMOR = 50;
export const RANGE_PENALTY_PER_HEX = 10;
/**
 * Passengers suffer with their transport: when it loses a share of its max HP, each passenger loses this part of that
 * share of its own max HP (rounded, at least 1). APC 6 HP takes 2 -> a 10 HP battalion inside loses round(10 * 2/6 * 0.5) = 2.
 */
export const PASSENGER_DAMAGE_SHARE = 0.5;
