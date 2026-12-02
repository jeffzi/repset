// The calls-per-sample measurement's one case: the memory timing check's `setup-per-call` body,
// which sorts a fresh array that `setup` builds before each call, registered alone so a run at a
// fixed count times nothing else.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { scatteredValues, sortValues } from "../../check-memory-timing-bodies.js";

bench("setup-per-call", {
  setupPerCall: true,
  setup: scatteredValues,
  fn: sortValues,
});
