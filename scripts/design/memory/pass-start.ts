// The calls per sample the memory pass starts at. `REPSET_START` must stay equal to `PASS_CALLS` in
// `src/child.ts`, or the `repset` variant no longer runs repset's own pass. The budgets bound the
// start by the allocations a sample may record; repset's own, `SAMPLE_ALLOCATIONS` in
// `src/child.ts`, is 1 000 000, and the sweep keeps values on both sides of it.

/** The calls per sample repset's own pass starts at, which `collection` starts both variants at. */
export const REPSET_START = 64;

/** A start `start` takes: a whole number of 1 or more, without a leading zero. */
export const START = /^[1-9]\d*$/u;

/**
 * The sample allocation budgets `reading`'s `repset` variant sweeps on one body, each by the name
 * that follows `repset ` in its variant.
 */
export const SAMPLE_BUDGETS: ReadonlyMap<string, number> = new Map([
  ["250k", 250_000],
  ["500k", 500_000],
  ["2M", 2_000_000],
  ["4M", 4_000_000],
  ["8M", 8_000_000],
]);
