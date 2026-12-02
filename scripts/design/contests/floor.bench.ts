// The timer floor: one contest whose `slow` contender runs the same loop as `base` over 2 more
// values in 500, a gap of about 0.4 %, which the test can prove but which falls under the floor, so
// the pair is tied on the timer (`tie: "timer"`).
//
// Sized for Node on Apple silicon under macOS, whose clock step is about 41 ns. The floor ties a
// proven pair when max(ratio, 1 / ratio) − 1 ≤ 1.25 × the larger resolution per call over the
// smaller median. Warmup calibrates each sample to span at least 200 clock steps, so a body of about
// 2.4 µs per call runs ceil(200 × 41 / 2400) = 4 calls per sample: a resolution per call of about
// 10.25 ns, 0.43 % of the median, and a floor of 1.25 × 0.43 ≈ 0.53 %. The 0.4 % gap is about one
// clock step per call, under the floor's 1.25. A body whose sample needs one call, or a finer clock,
// lowers the floor below the gap: the contest then names `base` faster.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { inputOf, sumRoots } from "./square-roots.js";

const BASE = 500;

const EXTRA = 2;

const base = inputOf(BASE);
const slow = inputOf(BASE + EXTRA);

bench("floor", { fn: { base: () => sumRoots(base), slow: () => sumRoots(slow) } });
