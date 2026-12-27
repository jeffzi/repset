import { bench } from "../../../src/bench.js";

/** Compares the state, so the engine must read it, and allocates nothing. */
function compare(state: number): void {
  if (state <= 0) throw new Error("lemon");
}

/** The last state the `compared-fraction` setup returned. */
let fraction = 0.5;

bench("compared-fraction", {
  setupPerCall: true,
  setup: () => {
    fraction++;
    return fraction;
  },
  fn: compare,
});
