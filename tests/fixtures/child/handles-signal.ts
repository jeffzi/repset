import { bench } from "../../../src/bench.js";

// Without a handler the system drops this signal, so it would interrupt nothing.
process.on("SIGWINCH", () => 0);

const VALUES: readonly number[] = Array.from({ length: 512 }, (_, index) => index);

bench("apple", () => {
  let total = 0;
  for (const value of VALUES) total += value;
  return total;
});
