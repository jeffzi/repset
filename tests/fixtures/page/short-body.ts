import { bench } from "repset";

/** Few enough numbers that a call takes nanoseconds, and enough to cost well above an empty body. */
const VALUES: readonly number[] = Array.from({ length: 16 }, (_, index) => index);

bench("apple", () => {
  let total = 0;
  for (const value of VALUES) total += value;
  return total;
});
