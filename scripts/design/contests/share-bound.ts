// The exact binomial bound on a share the design scripts print beside every `k of n` they count.
import { ALPHA } from "../../../src/schedule.js";

/**
 * The chance of `k` or fewer successes in `n` trials at `share`.
 *
 * @param k - The successes, from 0.
 * @param n - The trials.
 * @param share - The chance of a success, strictly between 0 and 1.
 * @returns The binomial distribution's cumulative chance at `k`.
 */
function binomialAtMost(k: number, n: number, share: number): number {
  let logChoose = 0;
  let sum = 0;
  for (let successes = 0; successes <= k; successes++) {
    if (successes > 0) logChoose += Math.log(n - successes + 1) - Math.log(successes);
    sum += Math.exp(logChoose + successes * Math.log(share) + (n - successes) * Math.log1p(-share));
  }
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
