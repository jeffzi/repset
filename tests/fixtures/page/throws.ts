import { bench } from "repset";

bench("kiwi", () => {
  throw new Error("kiwi");
});

bench("pear", {
  setup: () => 1,
  fn: () => {
    throw new Error("pear");
  },
  teardown: () => {
    throw new Error("date");
  },
});
