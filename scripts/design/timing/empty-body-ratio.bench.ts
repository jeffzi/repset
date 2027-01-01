// The bodies the empty-body ratio probe times, each a plain case. `measure-empty-body-ratio.ts`
// lists these names in this order, and `empty_body_ratio.py` places the rule from `nothing`,
// `object-2`, `roots-4`, `roots-4-unused`, `per-call-nothing`, `per-call-sort` and the `per-call-`
// prefix: a body renamed here must be renamed in both. The probe alone names `microsecond`, which it
// times only at a fixed number of calls per sample.
//
// Their roles in the placement: the object bodies, `roots-1` to `roots-4` and `counter` are
// shared-state bodies no engine can remove, and `object-2` is the one that places the threshold.
// `nothing` and `roots-4-unused` are the ones an engine may remove; `roots-4-unused` is `roots-4`'s
// work with its result unused, so the two tell a removed body from a real one of the same cost.
// `per-call-sort` places the per-call threshold, against `per-call-nothing` on the same `setup`.
// `microsecond` is a shared-state body no engine can remove, long enough to time at one call per
// sample.
//
// `bench` comes from the built entry, so the measuring child loads one copy of repset, the built
// one, as a user's child does. A Chromium page loads this file too, from a server that maps no
// `.js` name to a `.ts` file, so a repository TypeScript module is imported by its `.ts` name.
import { bench } from "../../../dist/index.js";
import { scatteredValues, sortValues } from "../../timing-checks/memory-bodies.ts";
import { inputOf, sumRoots, VALUES_1US } from "../contests/square-roots.ts";

/** The state an object body keeps its newest object on. */
interface Kept {
  kept: object | undefined;
}

/** Four values in [1, 2) to take square roots of, and the accumulator the sums go to. */
interface Roots {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  sum: number;
}

function keptState(): Kept {
  return { kept: undefined };
}

function rootsState(): Roots {
  return { a: 1.25, b: 1.5, c: 1.75, d: 1.875, sum: 0 };
}

bench("object-1", {
  setup: keptState,
  fn: (state) => {
    state.kept = { a: 1 };
  },
});

bench("object-2", {
  setup: keptState,
  fn: (state) => {
    state.kept = { a: 1, b: 2 };
  },
});

bench("object-4", {
  setup: keptState,
  fn: (state) => {
    state.kept = { a: 1, b: 2, c: 3, d: 4 };
  },
});

bench("object-8", {
  setup: keptState,
  fn: (state) => {
    state.kept = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 };
  },
});

bench("roots-1", {
  setup: rootsState,
  fn: (state) => {
    state.sum += Math.sqrt(state.a);
  },
});

bench("roots-2", {
  setup: rootsState,
  fn: (state) => {
    state.sum += Math.sqrt(state.a) + Math.sqrt(state.b);
  },
});

bench("roots-4", {
  setup: rootsState,
  fn: (state) => {
    state.sum += Math.sqrt(state.a) + Math.sqrt(state.b) + Math.sqrt(state.c) + Math.sqrt(state.d);
  },
});

bench("counter", {
  setup: () => ({ count: 0 }),
  fn: (state) => {
    state.count += 1;
  },
});

bench("nothing", {
  setup: () => ({ count: 0 }),
  fn: () => undefined,
});

bench("roots-4-unused", {
  setup: rootsState,
  fn: (state) => {
    // The sum is dropped, not returned: the sampler keeps a body's return value.
    // oxlint-disable-next-line typescript/no-meaningless-void-operator -- the void is the body under test: it computes the sum and drops it, which the design report measured
    void (Math.sqrt(state.a) + Math.sqrt(state.b) + Math.sqrt(state.c) + Math.sqrt(state.d));
  },
});

bench("per-call-sort", {
  setupPerCall: true,
  setup: scatteredValues,
  fn: sortValues,
});

bench("per-call-nothing", {
  setupPerCall: true,
  setup: scatteredValues,
  fn: () => undefined,
});

bench("microsecond", {
  setup: () => ({ values: inputOf(VALUES_1US), sum: 0 }),
  fn: (state) => {
    state.sum += sumRoots(state.values);
  },
});
