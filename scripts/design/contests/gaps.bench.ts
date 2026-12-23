// Known gaps: in each contest, `slow` runs the same loop as `base` over 2, 5 or 15 % more values,
// about 1 µs per call, so a contest should call `base` faster at the rate the simulated power
// gives.
//
// The two sums differ, and a contest whose contenders return different results gets no verdict, so
// each contender returns whether its sum is positive.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { inputOf, sumRoots } from "./square-roots.js";

const BASE = 200;

for (const percent of [2, 5, 15]) {
  const base = inputOf(BASE);
  const slow = inputOf(BASE + (BASE * percent) / 100);
  bench(`gap-${percent}`, {
    fn: { base: () => sumRoots(base) > 0, slow: () => sumRoots(slow) > 0 },
  });
}
