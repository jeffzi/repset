import { bench } from "../../../src/bench.js";

/**
 * Numbers each body sums, so every body costs well above an empty body while allocating nothing.
 *
 * A per-call body is timed between its own pair of clock reads, which cost about 300 ns on a
 * Windows runner: summing a few hundred numbers there reads too close to the empty body and fails as
 * optimized away. Several thousand keep each call microseconds long on every platform.
 */
const VALUES: readonly number[] = Array.from({ length: 4096 }, (_, index) => index);

/** Keeps a counter a small integer, which V8 stores in place without a heap number. */
const SMALL_INT_MASK = 0x3fffffff;

/** Where a `setupPerCall` body keeps its sum, a small integer, since repset discards its return. */
let numberSink = 0;

/** Where a body keeps the object it built, so the engine cannot drop the allocation. */
export let objectSink: object = {};

/** Where the `array` body keeps the array it built, so the engine cannot drop the allocation. */
export let arraySink: readonly number[] = [];

/** The two-field object a `pairs` body allocates, one per slot of its array. */
interface Pair {
  a: number;
  b: number;
}

/** Where a `pairs` body keeps the array it built, so the engine cannot drop the allocation. */
export let pairsSink: readonly Pair[] = [];

/** The last value a `pairs` body stored, a small integer, so no field holds a heap number. */
let pairCount = 0;

/** The length of a `pairs` body's array, kept outside the body so a call allocates no length object. */
const PAIRS_LENGTH = { length: 1024 };

/** A fresh pair holding the next count, declared once so a call allocates no closure. */
function nextPair(): Pair {
  pairCount = (pairCount + 1) & SMALL_INT_MASK;
  return { a: pairCount, b: pairCount };
}

/**
 * 1024 two-field objects of 40 bytes each, in an array created at its final length: 49 200 bytes
 * per call on Node's 64-bit heap, 40 960 in the objects and 8240 in the array and its store, which
 * never grows or reallocates mid-call.
 */
function pairs(): readonly Pair[] {
  return Array.from(PAIRS_LENGTH, nextPair);
}

/** The sum of `values`, read with an indexed loop that allocates no iterator. */
function sum(values: readonly number[]): number {
  let total = 0;
  for (let index = 0; index < values.length; index++) total += values[index] ?? 0;
  return total;
}

bench("zero", () => sum(VALUES));

// A two-field object of small integers is 40 bytes on Node's 64-bit heap.
bench("object", () => {
  objectSink = { a: sum(VALUES), b: 1 };
  return objectSink;
});

// A 1024-element array per call is enough garbage that, while V8's young generation is small, a
// collection lands inside a sample unless one is forced before it.
bench("array", () => {
  arraySink = Array.from({ length: 1024 }, () => 0);
  return arraySink;
});

// The child exposes the collector, so every call runs a collection inside its sample.
bench("collect", () => {
  globalThis.gc?.();
});

bench("pairs", () => {
  pairsSink = pairs();
  return pairsSink;
});

bench("pairs-per-call", {
  setup: () => undefined,
  fn: () => {
    pairsSink = pairs();
  },
  setupPerCall: true,
});

bench("zero-per-call", {
  setup: () => VALUES,
  fn: (values) => {
    numberSink = (numberSink + sum(values)) & SMALL_INT_MASK;
  },
  setupPerCall: true,
});

bench("object-per-call", {
  setup: () => VALUES,
  fn: (values) => {
    objectSink = { a: sum(values), b: 1 };
  },
  setupPerCall: true,
});

/** Where an array body keeps the array it built, so the engine cannot drop the allocation. */
export let slotsSink: readonly unknown[] = [];

// A 1024-slot array is 8240 bytes on Node's 64-bit heap, and a 4096-slot one 32 816: a 32-byte
// header and a 16-byte store header beside 8 bytes per slot. Each body fills its array with `null`:
// `Array.from` on an array-like stores `undefined`, which on Node 26.14 and later moves a new array
// to a double store, a second allocation.
bench("array-1024", () => {
  slotsSink = Array<null>(1024).fill(null);
  return slotsSink;
});

bench("array-4096", () => {
  slotsSink = Array<null>(4096).fill(null);
  return slotsSink;
});

bench("array-1024-per-call", {
  setup: () => undefined,
  fn: () => {
    slotsSink = Array<null>(1024).fill(null);
  },
  setupPerCall: true,
});

bench("array-4096-per-call", {
  setup: () => undefined,
  fn: () => {
    slotsSink = Array<null>(4096).fill(null);
  },
  setupPerCall: true,
});

/** The objects one `many-objects` call allocates. */
const MANY_OBJECTS = 100_000;

/** The slots of each ring below; a power of two, which `RING_MASK` relies on. */
const RING_SLOTS = 1024;

/** Wraps an index into a ring's slots; exact only because RING_SLOTS is a power of two. */
const RING_MASK = RING_SLOTS - 1;

/** A ring of RING_SLOTS empty placeholder objects, which the bodies overwrite. */
function emptyRing(): object[] {
  return Array.from({ length: RING_SLOTS }, () => ({}));
}

/** Where a `many-objects` call stores each object, by index, so no store can be dropped. */
const manyObjectsRing: object[] = emptyRing();

// 100 000 two-field objects of small integers per call, 40 bytes each: 4 000 000 bytes.
bench("many-objects", () => {
  for (let index = 0; index < MANY_OBJECTS; index++) {
    manyObjectsRing[index & RING_MASK] = { a: index, b: 1 };
  }
  return manyObjectsRing;
});

/** Where a `ring-1024` call stores each object, by index, so every call replaces all RING_SLOTS. */
const replacedRing: object[] = emptyRing();

// The ring holds RING_SLOTS objects whatever the calls, so a retained reading of this body is 0
// bytes per call.
bench("ring-1024", () => {
  for (let index = 0; index < RING_SLOTS; index++) replacedRing[index] = { a: index, b: 1 };
  return replacedRing;
});

/**
 * Where the `kept-object` body keeps its objects: 1024 slots, more than the calls of any sample, so
 * every object a sample keeps is still alive when it ends, while the heap stays bounded across the
 * millions of calls timing makes.
 */
const keptRing: object[] = emptyRing();

/** How many objects the `kept-object` body has kept, a small integer, so no field holds a heap number. */
let keptCount = 0;

// Each call keeps one two-field object, 40 bytes on Node's 64-bit heap, in a slot no other call of
// the same sample writes.
//
// The sum gives the timing that runs first thousands of times the empty body's cost. Keeping only
// the object reads about 12 times it, and on a loaded machine the empty run's mean can rise past
// that, so the optimized-away check refuses the body before its retained bytes are read.
bench("kept-object", () => {
  keptCount = (keptCount + 1) & SMALL_INT_MASK;
  const kept = { a: keptCount, b: sum(VALUES) };
  keptRing[keptCount & RING_MASK] = kept;
  return kept;
});
