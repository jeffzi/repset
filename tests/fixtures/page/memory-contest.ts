import { bench } from "repset";

/** Numbers each body sums, so every body costs well above an empty body. */
const VALUES: readonly number[] = Array.from({ length: 4096 }, (_, index) => index);

/** Where the `object` contender keeps the object it built, so the engine cannot drop the allocation. */
export let objectSink: object = {};

/** The sum of `values`, read with an indexed loop that allocates no iterator. */
function sum(values: readonly number[]): number {
  let total = 0;
  for (let index = 0; index < values.length; index++) total += values[index] ?? 0;
  return total;
}

// `object` allocates one two-field object per call, 20 bytes on Chromium's compressed heap; `zero`
// allocates nothing.
bench("sum", {
  fn: {
    zero: () => sum(VALUES),
    object: () => {
      objectSink = { a: sum(VALUES), b: 1 };
      return objectSink;
    },
  },
});
