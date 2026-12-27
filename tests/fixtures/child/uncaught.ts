import { bench } from "../../../src/bench.js";

/** Throws an Error with `message` from a timer nothing catches. */
function throwLater(message: string): void {
  setTimeout(() => {
    throw new Error(message);
  }, 0);
}

bench("timer", () => {
  throwLater("melon");
});

bench("fn", () => {
  throwLater("lime");
  throw new Error("kiwi");
});
