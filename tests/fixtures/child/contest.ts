import { bench } from "../../../src/bench.js";

bench("plain", () => 1);

bench("sort", {
  fn: {
    quick: () => 1,
    merge: () => 2,
  },
});
