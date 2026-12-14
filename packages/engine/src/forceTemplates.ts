// Force templates: ready-made groups of battalions the map editor places as one force.
// Adding a template is a data-only change: add an entry to FORCE_TEMPLATES (unit type ids from UNIT_TYPES).

export type ForceTemplateKind = 'infantry' | 'mechanized' | 'artillery';

export interface ForceTemplate {
  id: string;
  /** Also the name of the force it creates (with a number if that name is taken). */
  name: string;
  kind: ForceTemplateKind;
  /** Unit type ids, in placement order: the first ones go nearest to the clicked hex. A rider right after a transport is placed aboard it. */
  units: string[];
}

/** Display order and names of the template kinds. */
export const FORCE_TEMPLATE_KINDS: { id: ForceTemplateKind; name: string }[] = [
  { id: 'infantry', name: 'Infantry' },
  { id: 'mechanized', name: 'Mechanized' },
  { id: 'artillery', name: 'Artillery' },
];

const t = (x: ForceTemplate): ForceTemplate => x;

export const FORCE_TEMPLATES: ForceTemplate[] = [
  t({ id: 'rifleAt', name: 'Rifle Group (AT)', kind: 'infantry', units: ['infantry', 'infantry', 'infantry', 'antiTank'] }),
  t({ id: 'rifleMortars', name: 'Rifle Group (Mortars)', kind: 'infantry', units: ['infantry', 'infantry', 'infantry', 'mortars'] }),
  t({ id: 'motorizedRecon', name: 'Motorized Group', kind: 'mechanized', units: ['apc', 'motorized', 'apc', 'motorized'] }),
  t({ id: 'tankGroup', name: 'Tank Group', kind: 'mechanized', units: ['lightTanks', 'lightTanks', 'mediumTanks'] }),
  t({ id: 'artilleryGroup', name: 'Artillery Group', kind: 'artillery', units: ['artillery', 'artillery'] }),
  t({ id: 'heavyArtillery', name: 'Heavy Artillery', kind: 'artillery', units: ['heavyHowitzer', 'heavyHowitzer'] }),
];

export const forceTemplate = (id: string) => FORCE_TEMPLATES.find((x) => x.id === id);
