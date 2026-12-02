// The square-root loop the contest bench files time, and its input. It registers nothing, so every
// bench file can import it.

/**
 * `length` values in [1, 2), the same in every process.
 *
 * @param length - How many values to build.
 * @returns The values.
 */
export function inputOf(length: number): Float64Array {
  return Float64Array.from({ length }, (_, index) => 1 + ((index * 7919) % 1000) / 1000);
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
