/**
 * Deterministic pseudo-random number generation for the engine.
 *
 * The whole game must be replayable from `EngineState.seed`, so nothing in the
 * engine may call `Math.random()`. All randomness flows through the mutable
 * `EngineState.rngState` uint32 using the Mulberry32 algorithm.
 */

/** Mulberry32 works on a single uint32 that is advanced by this constant each step. */
const MULBERRY32_INCREMENT = 0x6d2b79f5;

/** Number of distinct values returned by `nextRandom` (2^32). */
const UINT32_RANGE = 4_294_967_296;

/**
 * Normalise a match seed into the mutable uint32 PRNG state.
 * Seeds are compared by their unsigned 32-bit value, so `-1` and `4294967295`
 * produce the same stream.
 */
export function initRngState(seed: number): number {
  return seed >>> 0;
}

/**
 * Advance the state and return the next value in `[0, 1)`.
 * Uses Mulberry32: uint32 add, two xorshift-multiply mixing rounds.
 */
export function nextRandom(state: { rngState: number }): number {
  state.rngState = (state.rngState + MULBERRY32_INCREMENT) >>> 0;
  let t = state.rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const mixed = (t ^ (t >>> 14)) >>> 0;
  return mixed / UINT32_RANGE;
}

/**
 * Return a uniformly distributed integer in `[0, maxExclusive)`.
 * Throws on a non-positive or non-integer bound so authoring mistakes surface
 * immediately instead of silently consuming extra randomness.
 */
export function randomInt(state: { rngState: number }, maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError(`randomInt requires a positive integer maxExclusive, received ${maxExclusive}`);
  }
  return Math.floor(nextRandom(state) * maxExclusive);
}

/**
 * Fisher-Yates shuffle of `items` in place, driven by the deterministic PRNG.
 * Returns the same array reference for convenient chaining.
 */
export function shuffleInPlace<T>(state: { rngState: number }, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = randomInt(state, i + 1);
    const swap = items[i] as T;
    items[i] = items[j] as T;
    items[j] = swap;
  }
  return items;
}
