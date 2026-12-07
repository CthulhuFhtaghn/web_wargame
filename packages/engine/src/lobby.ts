// Lobby rules: before a battle every force must be taken by a player.
// Shared by the server (which decides) and the client (which shows what is allowed).

/**
 * How many forces one player may hold at once. null = no limit.
 * To introduce a limit, set a number here: the server enforces it and the lobby screen shows it.
 */
export const MAX_FORCES_PER_PLAYER: number | null = null;

export interface ForceHolder {
  id: string;
  /** Name of the connected player holding the force, or null if it is free. */
  player: string | null;
}

/** Why this player may not take the force now, or null if they may. */
export const takeForceError = (
  force: string,
  slots: ForceHolder[],
  myForces: string[],
  limit: number | null = MAX_FORCES_PER_PLAYER,
): string | null => {
  const slot = slots.find((s) => s.id === force);
  if (!slot) return 'No such force';
  if (myForces.includes(force)) return null;
  if (slot.player) return 'This force is taken';
  if (limit !== null && myForces.length >= limit) return `You can hold at most ${limit} force${limit === 1 ? '' : 's'}`;
  return null;
};

/** The battle starts once every force has a player. */
export const allForcesTaken = (slots: ForceHolder[]) => slots.length > 0 && slots.every((s) => !!s.player);
