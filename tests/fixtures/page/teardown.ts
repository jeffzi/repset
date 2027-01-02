import { bench } from "repset";

/** The call of `fn-third`'s body that throws: one inside the memory pass. */
const FAILING_CALL = 3;

/** How many times `fn-third` has called its body. */
let bodies = 0;

bench("fn-third", {
  setup: () => {
    // oxlint-disable-next-line no-console -- printing is what the test checks
    console.log("setup");
    return 1;
  },
  fn: () => {
    bodies++;
    if (bodies === FAILING_CALL) throw new Error("plum");
  },
  teardown: () => {
    // oxlint-disable-next-line no-console -- printing is what the test checks
    console.log("teardown");
  },
  setupPerCall: true,
});
