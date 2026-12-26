import { bench } from "../../../src/bench.js";

// As a fake clock that nobody advances leaves it.
Object.assign(globalThis, { setTimeout: () => 0 });

const VALUES: readonly number[] = Array.from({ length: 512 }, (_, index) => index);

bench("apple", () => {
  let total = 0;
  for (const value of VALUES) total += value;
  return total;
});
