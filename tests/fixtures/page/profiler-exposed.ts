import { bench } from "repset";

const SIZE = 200;
// Prime, so the stride visits every value once.
const STRIDE = 7919;
const numbers = Array.from({ length: SIZE }, (_, index) => (index * STRIDE) % SIZE);

/** Prints `step` and the type of the heap profiler the parent exposes to the page. */
function printProfiler(step: string): void {
  // oxlint-disable-next-line no-console -- printing is what the test checks
  console.log(`${step} ${typeof Reflect.get(globalThis, "repsetHeapProfiler")}`);
}

bench("apple", {
  setup: () => {
    printProfiler("setup");
    return numbers;
  },
  fn: (values) => values.toSorted((left, right) => left - right),
  teardown: () => {
    printProfiler("teardown");
  },
});
