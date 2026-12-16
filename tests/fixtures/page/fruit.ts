import { bench, defineConfig } from "repset";

export const config = defineConfig({ minTime: 10 });

const SIZE = 200;
// Prime, so the stride visits every value once.
const STRIDE = 7919;
const numbers = Array.from({ length: SIZE }, (_, index) => (index * STRIDE) % SIZE);

bench("apple", () => numbers.toSorted((left, right) => left - right));
bench("pear", {
  setup: () => numbers.slice(),
  // oxlint-disable-next-line unicorn/no-array-sort -- the in-place sort is what this case times
  fn: (values) => values.sort((left, right) => left - right),
  setupPerCall: true,
});
bench("sort", {
  fn: {
    quick: () => numbers.toSorted((left, right) => left - right),
    slow: () => numbers.toSorted((left, right) => right - left),
  },
});
