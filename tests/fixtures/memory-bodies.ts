/** What the memory benchmarks of the Node child and of the page share: what a body sums and the rings it stores in. */

/**
 * Numbers each body sums, so every body costs well above an empty body while allocating nothing.
 *
 * A per-call body is timed between its own pair of clock reads, which cost about 300 ns on a
 * Windows runner: summing a few hundred numbers there reads too close to the empty body and fails as
 * optimized away. Several thousand keep each call microseconds long on every platform.
 */
export const VALUES: readonly number[] = Array.from({ length: 4096 }, (_, index) => index);

/** Keeps a counter a small integer, which V8 stores in place without a heap number. */
export const SMALL_INT_MASK = 0x3fffffff;

/** The sum of `values`, read with an indexed loop that allocates no iterator. */
export function sum(values: readonly number[]): number {
  let total = 0;
  for (let index = 0; index < values.length; index++) total += values[index] ?? 0;
  return total;
}

/** The slots of each ring, more than the calls of any sample; a power of two, which `RING_MASK` relies on. */
export const RING_SLOTS = 1024;

/** Wraps an index into a ring's slots; exact only because RING_SLOTS is a power of two. */
export const RING_MASK = RING_SLOTS - 1;

/** A ring of RING_SLOTS empty placeholder objects, built at its full size so a store adds no slot. */
export function emptyRing(): object[] {
  return Array.from({ length: RING_SLOTS }, () => ({}));
}
