import { bench } from "repset";

/** The `setup` call of `setup-third` that throws. */
const FAILING_SETUP = 3;

/** How many times `setup-third` has called its setup. */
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

bench("shared", {
  setup: loggedSetup,
  fn: () => {
    throw new Error("kiwi");
  },
  teardown: loggedTeardown,
});

bench("per-call", {
  setup: loggedSetup,
  fn: () => {
    throw new Error("kiwi");
  },
  teardown: loggedTeardown,
  setupPerCall: true,
});

bench("setup-third", {
  setup: () => {
    setups++;
    if (setups === FAILING_SETUP) throw new Error("plum");
    return loggedSetup();
  },
  fn: () => 1,
  teardown: loggedTeardown,
  setupPerCall: true,
});
