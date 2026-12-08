// fallow-ignore-file code-duplication -- the two bench files are the same but for the awaited timer, which is what top-level-await.ts compares
// One of the two bench files `top-level-await.ts` compares: `with-top-level-await.bench.ts` is
// `without-top-level-await.bench.ts` with one line more, which awaits a timer at top level before
// the cases register. Keep the two files the same in every other line, or the comparison measures
// that difference too.
//
// The bodies are the timing gate's `each` and `inlined`, and the contest bench files' square-root
// loop over enough values to take about 100 µs per call. `top-level-await.ts` names them by these
// names: a body renamed here must be renamed there.
import { bench } from "../../../dist/index.js";
import { BODIES, buildState } from "../../check-timing-accuracy/bodies.js";
import { inputOf, sumRoots } from "../contests/square-roots.js";

/** The square-root loop's values that take about 100 µs per call. */
const HUNDRED_MICROSECOND_VALUES = 20_000;

await new Promise((resolve) => setTimeout(resolve, 1));
bench("each", { setup: buildState, fn: BODIES.each });
bench("inlined", { setup: buildState, fn: BODIES.inlined });
bench("square-roots", { setup: () => inputOf(HUNDRED_MICROSECOND_VALUES), fn: sumRoots });
