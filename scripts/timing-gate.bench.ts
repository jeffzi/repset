// The timing gate's bench file: the bodies whose timings the gate compares between two revisions.
//
// `each` and `inlined` register once per count mode, `inlined8` on the calibrated count alone. Each
// case id ends with its count mode, which `timing-gate-run.ts` filters on, so each count mode's run
// picks its own cases and every scenario lands as its own metric. It times `inlined8` on Node and
// in the browsers only: on Bun, repset's optimized-away check cannot tell it from the empty body.
// The browsers time the calibrated cases alone: a one-call sample of a 1 µs body is shorter than a
// step of their clocks, 5 µs in Chromium and 20 µs in WebKit.
//
// `timing-gate-run.ts` copies this file and `timing-checks/accuracy-bodies.ts` into the revision it
// measures, so they must import nothing else: `bench` comes from `repset` by name, which resolves
// to that revision's own build. The calibrated cases also run in a browser page, which loads a
// module only by its real name, so the bodies are imported as `.ts`, never under a `.js` name.
import { bench } from "repset";

import { BODIES, buildState, COUNT_MODES, type State } from "./timing-checks/accuracy-bodies.ts";

/** How many points `inlined8` moves per call. */
const SHORT_SIZE = 8;

/**
 * `inlined` over the first 8 points only, about 10 ns per call, short enough that the code around
 * the body call is a visible share of its reading.
 *
 * @param state - The points the body moves.
 */
function inlined8({ points }: State): void {
  for (let index = 0; index < SHORT_SIZE; index++) {
    const point = points[index];
    if (point !== undefined) point.x += point.vx;
  }
}

for (const countMode of COUNT_MODES) {
  bench(`each/${countMode}`, { setup: buildState, fn: BODIES.each });
  bench(`inlined/${countMode}`, { setup: buildState, fn: BODIES.inlined });
}
bench("inlined8/calibrated", { setup: buildState, fn: inlined8 });
