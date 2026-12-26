import { bench } from "repset";

/** The call of `setup-third`'s setup, and of `fn-third`'s body, that throws: one inside the memory pass. */
const FAILING_CALL = 3;

/** How many times `setup-third` has called its setup. */
let setups = 0;

/** How many times `fn-third` has called its body. */
let bodies = 0;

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

bench("setup-third", {
  setup: () => {
    setups++;
    if (setups === FAILING_CALL) throw new Error("plum");
    return loggedSetup();
  },
  fn: () => 1,
  teardown: loggedTeardown,
  setupPerCall: true,
});

bench("fn-third", {
  setup: loggedSetup,
  fn: () => {
    bodies++;
    if (bodies === FAILING_CALL) throw new Error("plum");
  },
  teardown: loggedTeardown,
  setupPerCall: true,
});
