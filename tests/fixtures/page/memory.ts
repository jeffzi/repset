import { bench } from "repset";

import { emptyRing, RING_MASK, SMALL_INT_MASK, sum, VALUES } from "../memory-bodies.ts";

/** Where a body keeps the object it built, so the engine cannot drop the allocation. */
export let objectSink: object = {};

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

/**
 * Where the `kept-object` body keeps its objects, built at its full size so a call adds no slot:
 * every object a sample keeps is still alive when it ends.
 */
const keptRing: object[] = emptyRing();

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
