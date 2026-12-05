// Is a difference between two matchers more than chance? The tests of
// research/benchmarking-metrics.md: the patient is the unit, not the point.

/** The exact test tries all 2^n sign patterns, so it takes this many patients at most. */
const MAX_UNITS = 25;

/**
 * Sign-flip test for paired differences, one per patient: the share of all sign patterns whose
 * sum is at least as far from 0 as the observed one. Two-sided and exact, so it needs no seed.
 */
export function signFlipTest(differences: readonly number[]): number {
  if (differences.length > MAX_UNITS) {
    throw new Error(
      `The exact sign-flip test takes at most ${MAX_UNITS} units, got ${differences.length}`,
    );
  }
  const sizes = differences.map(Math.abs);
  // Sums that differ only by rounding count as equal.
  const observed = Math.abs(differences.reduce((sum, d) => sum + d, 0)) - 1e-9;
  const signs = sizes.map(() => -1);
  let sum = -sizes.reduce((total, size) => total + size, 0);
  let extreme = Math.abs(sum) >= observed ? 1 : 0;
  const patterns = 2 ** sizes.length;
  // In the order of a Gray code each step flips one sign.
  for (let step = 1; step < patterns; step++) {
    const flipped = 31 - Math.clz32(step & -step);
    signs[flipped] = -signs[flipped];
    sum += 2 * signs[flipped] * sizes[flipped];
    if (Math.abs(sum) >= observed) extreme++;
  }
  return extreme / patterns;
}

/**
 * Benjamini-Hochberg: the p-values of several comparisons made at once, corrected so that on
 * average at most the chosen share of the differences called real are false.
 */
export function benjaminiHochberg(pValues: readonly number[]): number[] {
  const adjusted = new Array<number>(pValues.length);
  let lowest = 1;
  pValues
    .map((p, index) => ({ p, index }))
    .sort((a, b) => b.p - a.p)
    .forEach(({ p, index }, position) => {
      const rank = pValues.length - position;
      lowest = Math.min(lowest, (p * pValues.length) / rank);
      adjusted[index] = lowest;
    });
  return adjusted;
}
