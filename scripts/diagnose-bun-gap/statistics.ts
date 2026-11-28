/**
 * The statistics the Bun gap diagnosis's analysis reports: paired intervals, speed levels, the
 * two-proportion test and exact bounds on a binomial share.
 */
import { valueAt } from "../../src/utils.js";

/** The mean of paired differences and its 95 % interval. */
export interface Interval {
  n: number;
  mean: number;
  low: number;
  high: number;
}

const Z_95 = 1.96;

/**
 * Computes the mean of paired differences and its 95 % interval, mean ± 1.96 × sd/√n with sd the
 * sample standard deviation.
 *
 * @param differences - One difference per pair.
 * @returns The pair count, the mean and the interval's bounds; the bounds are NaN under two pairs.
 */
export function pairedInterval(differences: readonly number[]): Interval {
  const n = differences.length;
  const mean = differences.reduce((total, value) => total + value, 0) / n;
  const variance = differences.reduce((total, value) => total + (value - mean) ** 2, 0) / (n - 1);
  const half = Z_95 * Math.sqrt(variance / n);
  return { n, mean, low: mean - half, high: mean + half };
}

/**
 * Splits values into speed levels: sorted, a new level starts wherever two neighbors differ by
 * more than the gap.
 *
 * @param values - The values to split, in any order.
 * @param gap - The largest difference between neighbors on one level.
 * @returns The ascending cuts, each midway between the two neighbors it separates; a value above
 *   `k` cuts sits on level `k`.
 */
export function levelCuts(values: readonly number[], gap: number): number[] {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.slice(1).flatMap((high, index) => {
    const low = valueAt(sorted, index);
    return high - low > gap ? [(low + high) / 2] : [];
  });
}

/** The speed level `value` sits on: how many of `cuts` it lies above. */
export function levelOf(value: number, cuts: readonly number[]): number {
  return cuts.filter((cut) => value > cut).length;
}

/**
 * The complementary error function for x ≥ 0, to 1.5e-7: Handbook of Mathematical Functions,
 * formula 7.1.26.
 */
function complementaryError(x: number): number {
  const t = 1 / (1 + 0.327_591_1 * x);
  const poly =
    t *
    (0.254_829_592 +
      t * (-0.284_496_736 + t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
  return poly * Math.exp(-x * x);
}

/**
 * Tests whether two shares differ, with the two-sided two-proportion z-test on the pooled
 * proportion.
 *
 * @param offA - The count of hits in the first sample.
 * @param totalA - The size of the first sample.
 * @param offB - The count of hits in the second sample.
 * @param totalB - The size of the second sample.
 * @returns The p-value; 1 when the pooled proportion is 0 or 1, as no difference is possible.
 */
export function twoProportionP(offA: number, totalA: number, offB: number, totalB: number): number {
  const pooled = (offA + offB) / (totalA + totalB);
  if (pooled === 0 || pooled === 1) {
    return 1;
  }
  const standardError = Math.sqrt(pooled * (1 - pooled) * (1 / totalA + 1 / totalB));
  const z = (offA / totalA - offB / totalB) / standardError;
  return complementaryError(Math.abs(z) / Math.SQRT2);
}

/** The one-sided 99 % exact bounds on a binomial share. */
export interface ShareBounds {
  low: number;
  high: number;
}

const ALPHA_99 = 0.01;
const BISECTION_STEPS = 100;

/** The natural logarithm of `n!` for every `n` from 0 to `top`. */
function logFactorials(top: number): number[] {
  const logs = [0];
  for (let n = 1; n <= top; n++) {
    logs.push(valueAt(logs, n - 1) + Math.log(n));
  }
  return logs;
}

/** The chance of at most `hits` hits in `n` draws each hit with chance `p`, for 0 < p < 1. */
function binomialAtMost(hits: number, n: number, p: number, logs: readonly number[]): number {
  let total = 0;
  for (let i = 0; i <= hits; i++) {
    const logChoose = valueAt(logs, n) - valueAt(logs, i) - valueAt(logs, n - i);
    total += Math.exp(logChoose + i * Math.log(p) + (n - i) * Math.log(1 - p));
  }
  return total;
}

/** The `p` in (0, 1) where `rising`, which grows with `p`, reaches `target`. */
function bisect(rising: (p: number) => number, target: number): number {
  let low = 0;
  let high = 1;
  for (let step = 0; step < BISECTION_STEPS; step++) {
    const middle = (low + high) / 2;
    if (rising(middle) < target) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

/**
 * Bounds a binomial share with the exact one-sided 99 % bounds: the lower bound is the share at
 * which `hits` or more hits have chance 1 %, the upper bound the share at which `hits` or fewer
 * have chance 1 %.
 *
 * @param hits - The count of hits, from 0 to `n`.
 * @param n - The count of draws.
 * @returns The lower bound, 0 when `hits` is 0, and the upper bound, 1 when `hits` is `n`.
 */
export function binomialBounds(hits: number, n: number): ShareBounds {
  const logs = logFactorials(n);
  const low = hits === 0 ? 0 : bisect((p) => 1 - binomialAtMost(hits - 1, n, p, logs), ALPHA_99);
  const high = hits === n ? 1 : bisect((p) => 1 - binomialAtMost(hits, n, p, logs), 1 - ALPHA_99);
  return { low, high };
}
