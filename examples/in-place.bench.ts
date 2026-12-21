// Scenario: compare functions that change their input.
//
// An in-place sort leaves its input sorted, so from its second call on it would time sorting a
// sorted array. `setupPerCall: true` runs `setup` before every call, off the clock, and each call
// of either contender sorts a fresh copy of the same shuffled numbers:
//
//   npx repset in-place.bench.ts
//
// `repset.config.ts` here also measures memory, which repset reads on Node and in Chromium; Bun
// tables show times alone. Memory is the bytes each sort allocates, without those `setup` does.
import { bench } from "repset";

const LENGTH = 500;

/** The same shuffled numbers on every call, so every call does the same work. */
function shuffled(): number[] {
  return Array.from({ length: LENGTH }, (_, index) => (index * 7919) % LENGTH);
}

bench("sort-in-place", {
  // The contenders share one `setup`, so it builds an input for each, from the same numbers.
  setup: () => ({ array: shuffled(), float64Array: Float64Array.from(shuffled()) }),
  fn: {
    // oxlint-disable-next-line unicorn/no-array-sort -- the in-place sort is what this contender times
    array: ({ array }) => array.sort((a, b) => a - b),
    // A typed array sorts its numbers by value, with no comparator to call.
    // oxlint-disable-next-line unicorn/no-array-sort -- the in-place sort is what this contender times
    "float64-array": ({ float64Array }) => float64Array.sort(),
  },
  setupPerCall: true,
});
