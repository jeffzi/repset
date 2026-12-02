// Known gaps: in each contest, `slow` runs the same loop as `base` over 2, 5 or 15 % more values,
// about 1 µs per call, so a contest should call `base` faster at the rate the simulated power
// gives.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { inputOf, sumRoots } from "./square-roots.js";

const BASE = 200;

for (const [name, extra] of [
  ["gap-2", 4],
  ["gap-5", 10],
  ["gap-15", 30],
] as const) {
  const base = inputOf(BASE);
  const slow = inputOf(BASE + extra);
  bench(name, { fn: { base: () => sumRoots(base), slow: () => sumRoots(slow) } });
}
