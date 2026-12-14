import { bench } from "../../../src/bench.js";

/** Ignores the state and allocates nothing. */
const ignore = (): void => undefined;

/** Compares the state, so the engine must read it, and allocates nothing. */
function compare(state: number): void {
  if (state <= 0) throw new Error("lemon");
}

/** The last state the `compared-fraction` setup returned. */
let fraction = 0.5;

bench("ignored-fraction", { setupPerCall: true, setup: () => 0.5, fn: ignore });

bench("compared-fraction", {
  setupPerCall: true,
  setup: () => {
    fraction++;
    return fraction;
  },
  fn: compare,
});

bench("compared-whole-number", { setupPerCall: true, setup: () => 3, fn: compare });

bench("object", { setupPerCall: true, setup: () => ({ plum: 0.5 }), fn: ignore });

bench("string", { setupPerCall: true, setup: () => "plum", fn: ignore });

bench("undefined", { setupPerCall: true, setup: () => undefined, fn: ignore });
