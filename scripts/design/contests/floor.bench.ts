// The timer floor's factor: five contests, in each of which `slow` sums the same values as `base`
// plus a few more, so that each gap sits at its own place among the timer floors at the factors 1,
// 1.25, 1.5 and 2 that `analyze-gaps.ts` reads: one under the floor at 1, one between the floors of
// each two neighboring factors, and one over the floor at 2.
//
// Sized for Node on the M2 Max, whose clock step is about 41 ns. A pair's floor at factor f is f
// times the larger resolution per call over the smaller median. Warmup calibrates each sample to
// span at least 200 clock steps, 8200 ns, so a body of T ns per call runs ceil(8200 / T) calls per
// sample, and its resolution per call is 41 ns over those calls' time. The indexed sum costs about
// 0.88 ns per value there, the latency of one floating-point add, so `base`'s 2000 values take
// about 1760 ns: 5 calls per sample, 8800 ns, a resolution per call of 41 / 8800 ≈ 0.47 % of the
// median. The floors at 1, 1.25, 1.5 and 2 are then 0.47, 0.58, 0.70 and 0.93 %, the time of 9.3,
// 11.6, 14.0 and 18.6 of the 2000 values, and 5, 11, 13, 17 and 24 extra values make gaps of
// 0.25, 0.55, 0.65, 0.85 and 1.2 %, one in each place. The gaps keep their places while 5 calls of
// `base` take from 8200 to 9300 ns, a resolution from 0.44 to 0.50 %: from 0.82 to 0.93 ns per
// value. A `for … of` loop over the values costs about 5 ns per value: its 2000 values would run 1
// call per sample, a resolution of 0.41 %, and the gap of 0.55 % would sit over the floor at 1.25.
//
// The two sums differ, and a contest whose contenders return different results gets no verdict, so
// each contender returns whether its sum is positive.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { inputOf } from "./square-roots.js";

const BASE_VALUES = 2000;

/** Each contest's name, by the floors its gap sits between, and the values `slow` adds. */
const GAPS = [
  { name: "floor-under-1", extra: 5 },
  { name: "floor-1-to-1.25", extra: 11 },
  { name: "floor-1.25-to-1.5", extra: 13 },
  { name: "floor-1.5-to-2", extra: 17 },
  { name: "floor-over-2", extra: 24 },
] as const;

/**
 * Sums `values` with an indexed loop, whose cost per value is one dependent add.
 *
 * @param values - The values to sum.
 * @returns The sum.
 */
function sumValues(values: Float64Array): number {
  let sum = 0;
  for (let index = 0; index < values.length; index++) sum += values[index] ?? 0;
  return sum;
}

for (const { name, extra } of GAPS) {
  const base = inputOf(BASE_VALUES);
  const slow = inputOf(BASE_VALUES + extra);
  bench(name, { fn: { base: () => sumValues(base) > 0, slow: () => sumValues(slow) > 0 } });
}
