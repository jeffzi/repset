// The bodies `memory-pass-variants.ts` runs the memory pass on, each a plain case with the bytes it
// allocates per call when that is known. A body renamed here is renamed in every kept file name and
// table row.
//
// The two known sizes are those the suite's memory tests pin (`tests/fixtures/child/memory.ts`): a
// body that sums a few thousand numbers allocates nothing, and a two-field object of small integers
// is 40 bytes on Node's 64-bit heap. The array is enough garbage per call that, without the forced
// collection, a collection lands inside a sample (memory record 4); the update step walks state
// spread over many pages.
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

interface Mover {
  x: number;
  speed: number;
}

/** Where a per-call body keeps the object it built, since repset discards a per-call result. */
const sink: { value: unknown } = { value: undefined };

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
    bytesPerCall: 40,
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
    bytesPerCall: 40,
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
