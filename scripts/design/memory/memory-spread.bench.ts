// The memory spread contests: each body of the memory pass, as a contest of two contenders, `a` and
// `b`, that run that body, so any gap between their bytes per call is process-to-process noise.
// `memory_spread.py` reads the reports of this file's runs.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { BODIES } from "./memory-pass-bodies.js";

for (const { name, benchmark } of BODIES) {
  const { kind, setup, fn, teardown } = benchmark;
  bench(name, {
    setup,
    fn: {
      a: (state) => fn(state),
      b: (state) => fn(state),
    },
    teardown,
    setupPerCall: kind === "perCall",
  });
}
