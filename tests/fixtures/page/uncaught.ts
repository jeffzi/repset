import { bench } from "repset";

/** Throws an Error with `message` from a timer nothing catches. */
function throwLater(message: string): void {
  setTimeout(() => {
    throw new Error(message);
  }, 0);
}

bench("timer", () => {
  throwLater("melon");
});

bench("rejection", () => {
  void Promise.reject(new Error("fig"));
});

bench("setup", {
  setup: () => {
    throwLater("lime");
    throw new Error("plum");
  },
  fn: () => 1,
});

bench("fn", () => {
  throwLater("lime");
  throw new Error("kiwi");
});
