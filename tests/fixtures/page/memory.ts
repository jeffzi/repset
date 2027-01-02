import { bench } from "repset";

/** Numbers each body sums, so every body costs well above an empty body while allocating nothing. */
const VALUES: readonly number[] = Array.from({ length: 4096 }, (_, index) => index);

/** Keeps a counter a small integer, which V8 stores in place without a heap number. */
const SMALL_INT_MASK = 0x3fffffff;

/** Where a body keeps the object it built, so the engine cannot drop the allocation. */
export let objectSink: object = {};

/** The sum of `values`, read with an indexed loop that allocates no iterator. */
function sum(values: readonly number[]): number {
  let total = 0;
  for (let index = 0; index < values.length; index++) total += values[index] ?? 0;
  return total;
}

// A two-field object of small integers is 20 bytes on Chromium's compressed heap.
bench("object", () => {
  objectSink = { a: sum(VALUES), b: 1 };
  return objectSink;
});

bench("object-per-call", {
  setup: () => VALUES,
  fn: (values) => {
    objectSink = { a: sum(values), b: 1 };
  },
  setupPerCall: true,
});

/** Builds the two-field object of the `object` body `depth` calls below this one. */
function objectBelow(depth: number): object {
  return depth === 0 ? { a: sum(VALUES), b: 1 } : objectBelow(depth - 1);
}

// Keep the recursion deeper than STACK_DEPTH in src/heap-profile.ts: the profiler then cuts this
// allocation's stack before the sample loop's frame, the case under test.
bench("object-500-deep", () => {
  objectSink = objectBelow(500);
  return objectSink;
});

/** The slots the `kept-object` body keeps its objects in, more than the calls of any sample. */
const RING_SLOTS = 1024;

/** Wraps an index into the ring's slots; exact only because RING_SLOTS is a power of two. */
const RING_MASK = RING_SLOTS - 1;

/**
 * Where the `kept-object` body keeps its objects, built at its full size so a call adds no slot:
 * every object a sample keeps is still alive when it ends.
 */
const keptRing: object[] = Array.from({ length: RING_SLOTS }, () => ({}));

/** How many objects the `kept-object` body has kept, a small integer, so no field holds a heap number. */
let keptCount = 0;

// Each call keeps one two-field object, 20 bytes on Chromium's compressed heap, in a slot no other
// call of the same sample writes.
bench("kept-object", () => {
  keptCount = (keptCount + 1) & SMALL_INT_MASK;
  const kept = { a: keptCount, b: sum(VALUES) };
  keptRing[keptCount & RING_MASK] = kept;
  return kept;
});
