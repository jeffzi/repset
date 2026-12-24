// The memory timing check's body names, the bench name each is registered under, and the two
// bodies it adds to the timing accuracy check's. The bench file that registers them and the driver
// that filters on them share this module, so the two cannot drift. The contest bench files
// `scripts/design/contests/aa.bench.ts` and `count.bench.ts` time the same bodies.
//
// This module registers nothing: importing `memory.bench.ts` would register its cases
// with the built repset, so the driver and other bench files import the bodies from here. `each`
// and `inlined` are the timing accuracy check's bodies.
import { BODY_NAMES } from "./accuracy-bodies.ts";

export const MEMORY_BODY_NAMES = [...BODY_NAMES, "allocating", "setup-per-call"] as const;

export type MemoryBodyName = (typeof MEMORY_BODY_NAMES)[number];

/**
 * The name the memory timing bench registers `body` under.
 *
 * @param body - The body the case times.
 * @returns The bench name, `check-memory-timing/` followed by the body's name.
 */
export function memoryBenchName(body: MemoryBodyName): string {
  return `check-memory-timing/${body}`;
}

/**
 * The allocating body's state: a counter, so no call's object is a constant, and the last object.
 */
export interface Holder {
  calls: number;
  latest: { readonly a: number; readonly b: number } | undefined;
}

const SORTED_SIZE = 64;

/** The prime stride {@link scattered} scatters its values by. */
const SCATTER_STRIDE = 7919;

/** A prime smaller than the stride, so no run of the sorted body's values is sorted. */
const SCATTER_MODULUS = 101;

/** A fresh allocating state, with no call made yet. */
export function newHolder(): Holder {
  return { calls: 0, latest: undefined };
}

/**
 * The allocating body: allocates one object per call and keeps the latest on `holder`.
 *
 * @param holder - The state the call counts on and keeps its object in.
 */
export function allocate(holder: Holder): void {
  holder.calls += 1;
  holder.latest = { a: holder.calls, b: holder.calls * 2 };
}

/**
 * Builds values scattered by a prime stride.
 *
 * @param length - How many values to build.
 * @param modulus - What each value is taken modulo.
 * @returns At each index, the index times the stride, modulo `modulus`.
 */
export function scattered(length: number, modulus: number): number[] {
  return Array.from({ length }, (_, index) => (index * SCATTER_STRIDE) % modulus);
}

/** The setup-per-call body's fresh state: {@link SORTED_SIZE} values in no sorted run. */
export function scatteredValues(): number[] {
  return scattered(SORTED_SIZE, SCATTER_MODULUS);
}

/**
 * The setup-per-call body: sorts `values` in place, so each call needs the fresh array its setup
 * builds.
 *
 * @param values - The values to sort.
 */
export function sortValues(values: number[]): void {
  values.sort((left, right) => left - right);
}
