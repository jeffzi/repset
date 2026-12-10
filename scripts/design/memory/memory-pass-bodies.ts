// The bodies `memory-pass-variants.ts` runs the memory pass on, each a plain case with the bytes it
// allocates per call when that is known. A body renamed here is renamed in every kept file name and
// table row. `BODIES` are the `collection` and `start` measures' bodies and `memory-spread.bench.ts`'s;
// `READING_BODIES` are the `reading` measure's.
//
// The known sizes are those the suite's memory tests pin (`tests/fixtures/child/memory.ts`): a body
// that sums a few thousand numbers allocates nothing, a two-field object of small integers is 40
// bytes on Node's 64-bit heap, and an array created at its final length is a 32-byte header and a
// 16-byte store header beside 8 bytes per slot. The array is enough garbage per call that, without
// the forced collection, a collection lands inside a sample (memory record 4); the update step walks
// state spread over many pages.
import type { Case } from "../../../dist/measure/measure.js";

/** One body of the pass: its name, its case, and its bytes per call, `null` when unknown. */
export interface PassBody {
  readonly name: string;
  readonly bytesPerCall: number | null;
  readonly benchmark: Case<unknown>;
}

/**
 * The numbers the `zero`, `object` and `per-call` bodies sum, so each costs well above an empty
 * body.
 */
const VALUES: readonly number[] = Array.from({ length: 4096 }, (_, index) => index);

const MOVERS = 4096;

const ARRAY_LENGTH = 1024;

/** The bytes of a two-field object of small integers on Node's 64-bit heap. */
const OBJECT_BYTES = 40;

/**
 * The bytes of a heap number, the box V8 allocates for a number a small-integer slot cannot hold,
 * on Node's 64-bit heap.
 */
const HEAP_NUMBER_BYTES = 16;

interface Mover {
  x: number;
  speed: number;
}

/** Where a per-call body keeps the object it built, since repset discards a per-call result. */
const sink: { value: unknown } = { value: undefined };

/** The last value a `pairs` call stored, a small integer, so no field holds a heap number. */
let pairCount = 0;

/** A fresh two-field object holding the next count, declared once so a call allocates no closure. */
function nextPair(): { a: number; b: number } {
  pairCount = (pairCount + 1) & 0x3fffffff;
  return { a: pairCount, b: pairCount };
}

/** The movers the update step's latest `setup` built. */
let movers: Mover[] = [];

/** The sum of `values`, read with an indexed loop that allocates no iterator. */
function sum(values: readonly number[]): number {
  let total = 0;
  for (let index = 0; index < values.length; index++) total += values[index] ?? 0;
  return total;
}

/**
 * Moves every mover one step at its speed, wrapping its position under 1.
 *
 * @param moving - The movers.
 * @returns The last mover's new position, so the body returns a value that depends on the loop.
 */
function step(moving: readonly Mover[]): number {
  let last = 0;
  for (let index = 0; index < moving.length; index++) {
    const mover = moving[index];
    if (mover === undefined) continue;
    mover.x = (mover.x + mover.speed) % 1;
    last = mover.x;
  }
  return last;
}

export const BODIES: readonly PassBody[] = [
  {
    name: "zero",
    bytesPerCall: 0,
    benchmark: { kind: "sharedState", setup: () => VALUES, fn: () => sum(VALUES) },
  },
  {
    name: "object",
    bytesPerCall: OBJECT_BYTES,
    benchmark: { kind: "sharedState", setup: () => VALUES, fn: () => ({ a: sum(VALUES), b: 1 }) },
  },
  {
    name: "array",
    bytesPerCall: null,
    benchmark: {
      kind: "sharedState",
      setup: () => VALUES,
      fn: () => Array.from({ length: ARRAY_LENGTH }, () => 0),
    },
  },
  {
    name: "per-call",
    bytesPerCall: OBJECT_BYTES,
    benchmark: {
      kind: "perCall",
      setup: () => VALUES,
      fn: () => {
        sink.value = { a: sum(VALUES), b: 1 };
      },
    },
  },
  {
    name: "update-step",
    bytesPerCall: null,
    benchmark: {
      kind: "sharedState",
      setup: () => {
        movers = Array.from({ length: MOVERS }, (_, index) => ({
          x: index / MOVERS,
          speed: 1 / (index + 3),
        }));
      },
      fn: () => step(movers),
    },
  },
];

/**
 * The lengths of the `reading` bodies' arrays, kept outside the bodies so a call allocates nothing
 * else: about 2, 8, 32 and 96 KiB, the largest still under the 128 KiB past which an array goes to
 * the large-object space instead of the young generation.
 */
const SLOTS_256 = { length: 256 };
const SLOTS_1024 = { length: ARRAY_LENGTH };
const SLOTS_4096 = { length: 4096 };
const SLOTS_12288 = { length: 12_288 };

/** The two-field objects a `objects` call allocates. */
const MANY_OBJECTS = 100_000;

/** The two-field objects a `objects-10k` call allocates. */
const TEN_THOUSAND_OBJECTS = 10_000;

/** The heap numbers a `numbers` call allocates, 16 bytes each: 992 000 bytes, just under 1 MB. */
const HEAP_NUMBERS = 62_000;

/**
 * The two-field objects a `past-young` call allocates: 40 000 000 bytes, more than the young
 * generation holds, so a collection lands inside every sample.
 */
const PAST_YOUNG_OBJECTS = 1_000_000;

/** The slots of each store ring, a power of two so an index wraps with a mask. */
const RING_SLOTS = 1024;

/** Where the object bodies store each object, by index, so no store can be dropped. */
const ring: object[] = Array.from({ length: RING_SLOTS }, () => ({}));

/**
 * Where the `numbers` body stores each number, by index. It starts holding objects, so its slots
 * stay tagged and each fractional number stored is boxed as a fresh heap number.
 */
const numberRing: unknown[] = Array.from({ length: RING_SLOTS }, () => ({}));

/** The bytes of an array of `slots` slots created at its final length. */
function arrayBytes(slots: number): number {
  return 48 + 8 * slots;
}

/**
 * A shared-state body that builds an array of `slots.length` slots of `null` per call. It fills
 * with `null`: `Array.from` on `slots` stores `undefined`, which on Node 26.14 and later moves a new
 * array to a double store, a second allocation that {@link arrayBytes} does not count.
 *
 * @param name - The body's name.
 * @param slots - Holds the array's length.
 * @returns The body.
 */
function arrayBody(name: string, slots: { readonly length: number }): PassBody {
  return {
    name,
    bytesPerCall: arrayBytes(slots.length),
    benchmark: {
      kind: "sharedState",
      setup: () => undefined,
      fn: () => {
        sink.value = Array<null>(slots.length).fill(null);
      },
    },
  };
}

/**
 * Stores `count` fresh heap numbers, 16 bytes each, in the number ring.
 *
 * @param count - How many numbers to allocate.
 * @returns The number ring, so the body returns a value that depends on the loop.
 */
function storeNumbers(count: number): readonly unknown[] {
  for (let index = 0; index < count; index++) numberRing[index & (RING_SLOTS - 1)] = index + 0.5;
  return numberRing;
}

/**
 * Stores `count` fresh two-field objects of small integers, 40 bytes each, in the ring.
 *
 * @param count - How many objects to allocate.
 * @returns The ring, so the body returns a value that depends on the loop.
 */
function storeObjects(count: number): readonly object[] {
  for (let index = 0; index < count; index++) ring[index & (RING_SLOTS - 1)] = { a: index, b: 1 };
  return ring;
}

/** A shared-state body that stores `count` fresh two-field objects per call. */
function objectsBody(name: string, count: number): PassBody {
  return {
    name,
    bytesPerCall: OBJECT_BYTES * count,
    benchmark: {
      kind: "sharedState",
      setup: () => undefined,
      fn: () => storeObjects(count),
    },
  };
}

/**
 * The `reading` measure's bodies: `pairs`, the shape the suite pins at 49 200 bytes per call (1024
 * two-field objects in an array created at its final length); single arrays of about 2, 8, 32 and
 * 96 KiB and the 8 KiB one per call; `past-young`, which allocates past the young generation within
 * one call; and `numbers`, 62 000 heap numbers per call, `objects-10k`, 10 000 objects per call,
 * and `objects`, 100 000 objects per call, which repset's sample byte budget starts below 64 calls.
 * `past-young`'s size is left unknown: the table prints its readings, which the collections inside
 * each sample move.
 */
export const READING_BODIES: readonly PassBody[] = [
  {
    name: "pairs",
    bytesPerCall: 49_200,
    benchmark: {
      kind: "sharedState",
      setup: () => undefined,
      fn: () => {
        sink.value = Array.from(SLOTS_1024, nextPair);
      },
    },
  },
  arrayBody("array-256", SLOTS_256),
  arrayBody("array-1024", SLOTS_1024),
  arrayBody("array-4096", SLOTS_4096),
  arrayBody("array-12288", SLOTS_12288),
  {
    name: "call-1024",
    bytesPerCall: arrayBytes(ARRAY_LENGTH),
    benchmark: {
      kind: "perCall",
      setup: () => undefined,
      fn: () => {
        sink.value = Array<null>(ARRAY_LENGTH).fill(null);
      },
    },
  },
  {
    name: "past-young",
    bytesPerCall: null,
    benchmark: {
      kind: "sharedState",
      setup: () => undefined,
      fn: () => storeObjects(PAST_YOUNG_OBJECTS),
    },
  },
  {
    name: "numbers",
    bytesPerCall: HEAP_NUMBER_BYTES * HEAP_NUMBERS,
    benchmark: {
      kind: "sharedState",
      setup: () => undefined,
      fn: () => storeNumbers(HEAP_NUMBERS),
    },
  },
  objectsBody("objects-10k", TEN_THOUSAND_OBJECTS),
  objectsBody("objects", MANY_OBJECTS),
];
