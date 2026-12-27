// The calls-per-sample measurement's cases, each run alone through `--filter` so a run at a fixed
// count times nothing else. `setup-per-call` is the memory timing check's body, which sorts a fresh
// array that `setup` builds before each call. `shared-state-50ns` and `shared-state-1us` sum the
// square roots of one input every call shares, about 50 ns and 1 µs per call. `count.ts` lists
// these names: a case renamed here must be renamed there.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { scatteredValues, sortValues } from "../../timing-checks/memory-bodies.js";
import { inputOf, sumRoots, VALUES_1US, VALUES_50NS } from "./square-roots.js";

bench("setup-per-call", {
  setupPerCall: true,
  setup: scatteredValues,
  fn: sortValues,
});

bench("shared-state-50ns", { setup: () => inputOf(VALUES_50NS), fn: sumRoots });

bench("shared-state-1us", { setup: () => inputOf(VALUES_1US), fn: sumRoots });
