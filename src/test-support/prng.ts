/**
 * Deterministic pseudo-random numbers for test fixtures.
 *
 * Fixtures must be reproducible run to run, so nothing in `src/test-support`
 * uses `Math.random`. Every random draw comes from a seeded generator here.
 */

/** A seeded source of uniform and Gaussian random numbers. */
export interface SeededRandom {
  /** Uniform draw in [0, 1). */
  uniform(): number;
  /** Standard normal draw (mean 0, standard deviation 1). */
  gaussian(): number;
}

/**
 * Create a seeded generator (mulberry32 for uniforms, Box-Muller for normals).
 * The same seed always yields the same sequence.
 */
export function createSeededRandom(seed: number): SeededRandom {
  let state = (Math.floor(seed) >>> 0) || 0x9e3779b9;
  let spareGaussian: number | null = null;

  const uniform = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const gaussian = (): number => {
    if (spareGaussian !== null) {
      const value = spareGaussian;
      spareGaussian = null;
      return value;
    }
    let u1 = uniform();
    while (u1 <= Number.MIN_VALUE) u1 = uniform();
    const u2 = uniform();
    const radius = Math.sqrt(-2 * Math.log(u1));
    spareGaussian = radius * Math.sin(2 * Math.PI * u2);
    return radius * Math.cos(2 * Math.PI * u2);
  };

  return { uniform, gaussian };
}
