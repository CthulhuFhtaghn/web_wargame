// Deterministic PRNG (mulberry32). The server keeps the state inside GameState,
// so resolving a turn is fully reproducible from (state, orders).
export interface Rng {
  /** Float in [0, 1). */
  next(): number;
  /** Integer roll 1..100. */
  d100(): number;
  /** Current internal state, to be stored back into GameState. */
  state(): number;
}

export const createRng = (seed: number): Rng => {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    d100: () => Math.floor(next() * 100) + 1,
    state: () => s,
  };
};
