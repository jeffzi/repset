// The exact binomial bound on a share the design scripts print beside every `k of n` they count.
import { ALPHA } from "../../../src/schedule.js";

/**
 * The chance of each count of successes from 0 to `most` in `n` trials at `share`.
 *
 * @param n - The trials.
 * @param share - The chance of a success, from 0 to 1.
 * @param most - The largest count read, `n` when omitted.
 * @returns The binomial distribution's chance at each count, from 0.
 */
export function binomialMasses(n: number, share: number, most = n): number[] {
  const masses: number[] = [];
  let logChoose = 0;
  for (let successes = 0; successes <= most; successes++) {
    if (successes > 0) logChoose += Math.log(n - successes + 1) - Math.log(successes);
    if (share === 0) masses.push(successes === 0 ? 1 : 0);
    else if (share === 1) masses.push(successes === n ? 1 : 0);
    else {
      const failures = n - successes;
      masses.push(
        Math.exp(logChoose + successes * Math.log(share) + failures * Math.log1p(-share)),
      );
    }
  }
  return masses;
}

/** The chance of `k` or fewer successes in `n` trials at `share`. */
function binomialAtMost(k: number, n: number, share: number): number {
  let sum = 0;
  for (const mass of binomialMasses(n, share, k)) sum += mass;
  return sum;
}

/** Enough times halving a bracket at most 1 wide to reach a double's resolution. */
const BISECTION_STEPS = 64;

/**
 * Reads the exact binomial one-sided upper bound on a share at level `1 − ALPHA`.
 *
 * @param k - The count seen, from 0 to `n`.
 * @param n - The trials, 1 or more.
 * @returns The share at which `k` or fewer in `n` has chance `ALPHA`, or 1 when `k` is `n`.
 */
export function shareBound(k: number, n: number): number {
  if (k >= n) return 1;
  let low = k / n;
  let high = 1;
  for (let step = 0; step < BISECTION_STEPS; step++) {
    const middle = (low + high) / 2;
    if (binomialAtMost(k, n, middle) > ALPHA) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}
