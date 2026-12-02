// The square-root loop the contest bench files time, and its input. It registers nothing, so every
// bench file can import it.

const SCATTER_PRIME = 7919;

const STEPS = 1000;

/**
 * Builds the loop's input.
 *
 * @param length - How many values to build.
 * @returns `length` values in [1, 2), the same in every process.
 */
export function inputOf(length: number): Float64Array {
  return Float64Array.from({ length }, (_, index) => 1 + ((index * SCATTER_PRIME) % STEPS) / STEPS);
}

/**
 * Sums the square roots of `values`.
 *
 * @param values - The values to sum.
 * @returns The sum.
 */
export function sumRoots(values: Float64Array): number {
  let sum = 0;
  for (const value of values) sum += Math.sqrt(value);
  return sum;
}
