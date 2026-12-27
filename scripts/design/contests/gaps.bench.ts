// Known gaps: in each contest, `slow` runs the same loop as `base` over 2, 5 or 15 % more values,
// about 1 µs per call, so a contest should call `base` faster at the rate the simulated power
// gives.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { inputOf, sumRoots, VALUES_1US } from "./square-roots.js";

for (const percent of [2, 5, 15]) {
  const base = inputOf(VALUES_1US);
  const slow = inputOf(VALUES_1US + (VALUES_1US * percent) / 100);
  bench(`gap-${percent}`, { fn: { base: () => sumRoots(base), slow: () => sumRoots(slow) } });
}
