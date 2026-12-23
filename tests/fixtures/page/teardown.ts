import { bench } from "repset";

/** The `fn` call of `fn-third` that throws: the first of the two-call sample, after the check and the one-call sample. */
const FAILING_CALL = 3;

/** How many times `fn-third` has called its fn. */
let calls = 0;

/** The `setup` call of `setup-fourth` that throws: the second of the two-call sample, while its first state is live. */
const FAILING_SETUP = 4;

/** How many times `setup-fourth` has called its setup. */
let setups = 0;

/** A state that logs `setup` once built. */
function loggedSetup(): number {
  // oxlint-disable-next-line no-console -- printing is what the test checks
  console.log("setup");
  return 1;
}

/** Logs `teardown`, once per state torn down. */
function loggedTeardown(): void {
  // oxlint-disable-next-line no-console -- printing is what the test checks
  console.log("teardown");
}

bench("fn-third", {
  setup: loggedSetup,
  fn: () => {
    calls++;
    if (calls === FAILING_CALL) throw new Error("kiwi");
  },
  teardown: loggedTeardown,
  setupPerCall: true,
});

bench("setup-fourth", {
  setup: () => {
    setups++;
    if (setups === FAILING_SETUP) throw new Error("plum");
    return loggedSetup();
  },
  fn: () => 1,
  teardown: loggedTeardown,
  setupPerCall: true,
});
