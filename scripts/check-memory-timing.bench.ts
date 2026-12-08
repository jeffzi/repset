// The memory timing check's bodies, each timed with memory measured and without.
//
// `each` and `inlined` are the timing accuracy check's shared-state bodies. `allocating` allocates
// one object per call and keeps the latest on its shared state. `setup-per-call` sorts a fresh
// array that `setup` builds before each call, so its timing depends on per-call state as
// `setupPerCall` cases do. `bench` comes from the built entry, so the measuring child loads one
// copy of repset, the built one, as a user's child does.
import { bench } from "../dist/index.js";
import {
  allocate,
  memoryBenchName,
  newHolder,
  scatteredValues,
  sortValues,
} from "./check-memory-timing-bodies.js";
import { BODIES, BODY_NAMES, buildState } from "./check-timing-accuracy/bodies.js";

for (const name of BODY_NAMES) {
  bench(memoryBenchName(name), { setup: buildState, fn: BODIES[name] });
}

bench(memoryBenchName("allocating"), { setup: newHolder, fn: allocate });

bench(memoryBenchName("setup-per-call"), {
  setupPerCall: true,
  setup: scatteredValues,
  fn: sortValues,
});
