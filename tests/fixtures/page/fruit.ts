import { bench, defineConfig } from "repset";

export const config = defineConfig({ minTime: 10 });

const numbers = Array.from({ length: 200 }, (_, index) => (index * 7919) % 200);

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
