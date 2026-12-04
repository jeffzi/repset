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
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { inputOf, sumRoots } from "../contests/square-roots.js";

/** The objects `walk-objects` sums, enough that its state spans many pages. */
const WALKED_OBJECTS = 4000;

/** The square-root loop's values that take about 1 µs per call. */
const MICROSECOND_VALUES = 200;

/** Values whose square roots take about 2 ns per call. */
const UNDER_STEP_VALUES = 1;

/** Values whose square roots take about 20 ns per call, half a 41 ns clock step. */
const PART_STEP_VALUES = 6;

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
