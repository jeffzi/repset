// fallow-ignore-file code-duplication -- each contest's contenders are byte-identical copies of one body, which is the measurement
// The A/A contests: each contest's two contenders, `a` and `b`, run one body, so any verdict between
// them is noise. Three `Math.sqrt` loops of about 50 ns, 1 µs and 100 µs per call are copied byte
// for byte into both source positions. The timing accuracy check's `each` and `inlined` and the
// memory timing check's `allocating` and `setup-per-call` are imported, and each contender is a
// closure of its own around the imported body.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does.
import { bench } from "../../../dist/index.js";
import { BODIES, buildState } from "../../timing-checks/accuracy-bodies.js";
import {
  allocate,
  newHolder,
  scatteredValues,
  sortValues,
} from "../../timing-checks/memory-bodies.js";
import { inputOf } from "./square-roots.js";

const TINY = 16;
const MEDIUM = 200;
const LARGE = 20_000;

bench("aa-50ns", {
  setup: () => inputOf(TINY),
  fn: {
    a: (values) => {
      let sum = 0;
      for (const value of values) sum += Math.sqrt(value);
      return sum;
    },
    b: (values) => {
      let sum = 0;
      for (const value of values) sum += Math.sqrt(value);
      return sum;
    },
  },
});

bench("aa-1us", {
  setup: () => inputOf(MEDIUM),
  fn: {
    a: (values) => {
      let sum = 0;
      for (const value of values) sum += Math.sqrt(value);
      return sum;
    },
    b: (values) => {
      let sum = 0;
      for (const value of values) sum += Math.sqrt(value);
      return sum;
    },
  },
});

bench("aa-100us", {
  setup: () => inputOf(LARGE),
  fn: {
    a: (values) => {
      let sum = 0;
      for (const value of values) sum += Math.sqrt(value);
      return sum;
    },
    b: (values) => {
      let sum = 0;
      for (const value of values) sum += Math.sqrt(value);
      return sum;
    },
  },
});

bench("aa-each", {
  setup: buildState,
  fn: {
    a: (state) => {
      BODIES.each(state);
    },
    b: (state) => {
      BODIES.each(state);
    },
  },
});

bench("aa-inlined", {
  setup: buildState,
  fn: {
    a: (state) => {
      BODIES.inlined(state);
    },
    b: (state) => {
      BODIES.inlined(state);
    },
  },
});

bench("aa-allocating", {
  setup: newHolder,
  fn: {
    a: (holder) => {
      allocate(holder);
    },
    b: (holder) => {
      allocate(holder);
    },
  },
});

bench("aa-setup-per-call", {
  setupPerCall: true,
  setup: scatteredValues,
  fn: {
    a: (values) => {
      sortValues(values);
    },
    b: (values) => {
      sortValues(values);
    },
  },
});
