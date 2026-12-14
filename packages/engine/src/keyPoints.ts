// Key points: special places on the map (key city buildings, mission sites). Each one sits on a hex,
// belongs to a side once captured, and gives the battalions of that side standing in its hex some effects.
// Rules (proposed, tune freely):
// - Capture: at the end of a turn, a key point goes to the side whose units alone stand in its hex.
//   Leaving the hex keeps the control until the enemy takes it.
// - Effects work only for player battalions in the hex, and only while the players control the point.
//   Monsters can take a key point to deny it, but they get nothing from buildings.
// - Control is public: both sides see who holds every key point (a flag over the building).
import { hexKey, type Hex } from './hex.ts';
import type { Side } from './data.ts';
import type { GameMap, KeyPoint, TurnEvent, Unit } from './types.ts';

export type KeyPointKind = 'command' | 'hospital' | 'tower' | 'depot' | 'mission';

export interface KeyPointEffects {
  /** Added to the cover of the hex. */
  cover?: number;
  /** Added to the vision range of units in the hex. */
  vision?: number;
  /** Added to the accuracy of every weapon of units firing from the hex. */
  accuracy?: number;
  /** HP restored at the end of every turn to each unit in the hex (up to its maximum). */
  heal?: number;
}

export interface KeyPointType {
  id: KeyPointKind;
  name: string;
  /** Default text for the key point panel, when the scenario has no description. */
  blurb: string;
  effects: KeyPointEffects;
}

export const KEY_POINT_TYPES: Record<KeyPointKind, KeyPointType> = {
  command: {
    id: 'command', name: 'Command Post',
    blurb: 'A fortified headquarters building with radio masts on the roof. Whoever holds it sees and directs the fight around it.',
    effects: { cover: 10, vision: 1 },
  },
  hospital: {
    id: 'hospital', name: 'Field Hospital',
    blurb: 'Doctors and supplies to patch up the wounded and bring stragglers back into the ranks.',
    effects: { heal: 1 },
  },
  tower: {
    id: 'tower', name: 'Observation Tower',
    blurb: 'A tall water tower or bell tower: a lookout on top sees far across the battlefield.',
    effects: { vision: 2 },
  },
  depot: {
    id: 'depot', name: 'Supply Depot',
    blurb: 'Stacks of ammunition crates. Units fighting from here never run short of shells.',
    effects: { accuracy: 10 },
  },
  mission: {
    id: 'mission', name: 'Mission Site',
    blurb: 'A place that matters for the mission. It gives no bonus by itself: see the objectives.',
    effects: {},
  },
};
export const KEY_POINT_KINDS = Object.keys(KEY_POINT_TYPES) as KeyPointKind[];

/** One line per effect, for the key point panel and the editor. */
export const describeEffects = (e: KeyPointEffects): string[] => [
  ...(e.cover ? [`+${e.cover} cover`] : []),
  ...(e.vision ? [`+${e.vision} vision`] : []),
  ...(e.accuracy ? [`+${e.accuracy} accuracy`] : []),
  ...(e.heal ? [`Heals ${e.heal} HP per turn`] : []),
];

export const keyPointAt = (map: GameMap, h: Hex): KeyPoint | undefined => map.keyPoints?.find((k) => hexKey(k.hex) === hexKey(h));

/** Effects a unit gets from the key point in a hex (by default its own hex): none unless its side holds the point. */
export const keyPointEffectsFor = (map: GameMap, u: Unit, at: Hex = u.pos): KeyPointEffects => {
  const kp = keyPointAt(map, at);
  if (!kp || u.side !== 'players' || kp.control !== u.side) return {};
  return KEY_POINT_TYPES[kp.kind]?.effects ?? {};
};

/**
 * End of a turn (after fire, retreats and advances): capture key points, then heal in the ones that heal.
 * Mutates the units and the map's key points; returns the events.
 */
export const updateKeyPoints = (map: GameMap, units: Unit[], maxHp: (u: Unit) => number): TurnEvent[] => {
  const events: TurnEvent[] = [];
  for (const kp of map.keyPoints ?? []) {
    const sides = new Set<Side>(units.filter((u) => u.hp > 0 && hexKey(u.pos) === hexKey(kp.hex)).map((u) => u.side));
    if (sides.size !== 1) continue;
    const [side] = sides;
    if (kp.control === side) continue;
    events.push({ type: 'capture', keyPointId: kp.id, side, from: kp.control });
    kp.control = side;
  }
  for (const u of units) {
    if (u.hp <= 0) continue;
    const heal = keyPointEffectsFor(map, u).heal ?? 0;
    const amount = Math.min(heal, maxHp(u) - u.hp);
    if (amount <= 0) continue;
    u.hp += amount;
    events.push({ type: 'heal', unitId: u.id, amount, keyPointId: keyPointAt(map, u.pos)!.id });
  }
  return events;
};
