/** The per-call statistics of a sampler's timed spans, or of any values in ascending order. */

import { quantile } from "../utils.js";

export const NS_PER_MS = 1_000_000;

/**
 * Statistics of per-call readings, named as the report prints them: nanoseconds for timed samples,
 * bytes for the memory and retained blocks.
 */
export interface Statistics {
  readonly min: number;
  readonly p25: number;
  readonly median: number;
  readonly p75: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
  readonly sampleCount: number;
}

/**
 * Summarizes a sampler's timed spans as per-call statistics in nanoseconds.
 *
 * @param spansMs - Each timed sample's span in milliseconds, for `callsPerSample` body calls, in any
 *   order; the array itself is left untouched.
 * @param callsPerSample - How many body calls each span timed.
 * @returns The per-call statistics of the spans.
 * @throws RangeError when `spansMs` is empty.
 */
export function summarize(spansMs: Float64Array, callsPerSample: number): Statistics {
  return statisticsOfSorted(perCallNs(spansMs.toSorted(), callsPerSample));
}

/**
 * Converts a sampler's timed spans to nanoseconds per call.
 *
 * @param spansMs - Each timed sample's span in milliseconds, for `callsPerSample` body calls.
 * @param callsPerSample - How many body calls each span timed.
 * @returns The nanoseconds per call of each span, in the order of `spansMs`.
 */
export function perCallNs(spansMs: Float64Array, callsPerSample: number): Float64Array {
  return spansMs.map((spanMs) => (spanMs / callsPerSample) * NS_PER_MS);
}

/**
 * Summarizes values already in ascending order.
 *
 * @param sorted - The values, ascending, at least one.
 * @returns Their statistics, the quartiles and the median interpolated.
 * @throws RangeError when `sorted` is empty.
 */
export function statisticsOfSorted(sorted: Float64Array): Statistics {
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    min: quantile(sorted, 0),
    p25: quantile(sorted, 0.25),
    median: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    p99: quantile(sorted, 0.99),
    max: quantile(sorted, 1),
    mean: total / sorted.length,
    sampleCount: sorted.length,
  };
}
