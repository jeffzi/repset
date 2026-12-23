// The bodies the timing loop variants probe times, each a plain case. `timing-loop-variants.ts` names
// them by these names: a body renamed here must be renamed there.
//
// `walk-objects` reads state built in `setup` that spans many pages, so where a collection moves
// that state changes its timing: the `collection` and `order` measures rest on it (timing records
// 10 and 12 in docs/design/timing.md), so keep the state large. `square-roots` is the 1 µs
// square-root loop of the contest bench files. `under-step` reads far
// under one clock step per call, and `part-step` between 0.2 and 1 step: sized for the 41 ns step
// macOS Node reads. The growth table prints each body's time per call in clock steps, so a body
// that lands outside its range on another machine shows there.
//
// The `loop-warmup` measure adds the timing accuracy check's `each` and `inlined` and the memory
// timing check's `allocating`. The `per-call-warmup` measure has two bodies that consume their state:
// `sort-numbers` sorts its array in place, and `map-edits` changes, removes and adds entries of its
// map.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { BODIES, buildState } from "../../timing-checks/accuracy-bodies.js";
import { allocate, newHolder, sortValues } from "../../timing-checks/memory-bodies.js";
import { inputOf, sumRoots } from "../contests/square-roots.js";

/** The objects `walk-objects` sums, enough that its state spans many pages. */
const WALKED_OBJECTS = 4000;

/** The square-root loop's values that take about 1 µs per call. */
const MICROSECOND_VALUES = 200;

/** Values whose square roots take about 2 ns per call. */
const UNDER_STEP_VALUES = 1;

/** Values whose square roots take about 20 ns per call, half a 41 ns clock step. */
const PART_STEP_VALUES = 6;

/** The numbers `sort-numbers` sorts. */
const SORTED_NUMBERS = 200;

/** Scatters the sorted numbers: a prime stride modulo a larger prime, so no two are equal. */
const SCATTER_STRIDE = 7919;

const SCATTER_MODULUS = 10_007;

/** The entries `map-edits` starts from. */
const MAP_ENTRIES = 100;

/** One object `walk-objects` reads. */
interface Walked {
  readonly value: number;
}

bench("walk-objects", {
  setup: () => Array.from({ length: WALKED_OBJECTS }, (_, index): Walked => ({ value: index })),
  fn: (objects) => {
    let sum = 0;
    for (const object of objects) sum += object.value;
    return sum;
  },
});

bench("square-roots", { setup: () => inputOf(MICROSECOND_VALUES), fn: sumRoots });

bench("under-step", { setup: () => inputOf(UNDER_STEP_VALUES), fn: sumRoots });

bench("part-step", { setup: () => inputOf(PART_STEP_VALUES), fn: sumRoots });

bench("each", { setup: buildState, fn: BODIES.each });

bench("inlined", { setup: buildState, fn: BODIES.inlined });

bench("allocating", { setup: newHolder, fn: allocate });

bench("sort-numbers", {
  setupPerCall: true,
  setup: () =>
    Array.from(
      { length: SORTED_NUMBERS },
      (_, index) => (index * SCATTER_STRIDE) % SCATTER_MODULUS,
    ),
  fn: sortValues,
});

bench("map-edits", {
  setupPerCall: true,
  setup: () => new Map(Array.from({ length: MAP_ENTRIES }, (_, key) => [key, key])),
  fn: (entries) => {
    for (let key = 0; key < MAP_ENTRIES; key += 2) {
      entries.set(key, key + 1);
      entries.delete(key + 1);
      entries.set(MAP_ENTRIES + key, key);
    }
  },
});
