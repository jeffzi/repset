import { bench } from "../../../src/bench.js";

bench("timer", () => {
  setTimeout(() => {
    throw new Error("melon");
  }, 0);
});
