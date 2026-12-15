import { bench } from "repset";

bench("kiwi", () => {
  throw new Error("kiwi");
});

bench("plum", {
  setup: () => {
    throw new Error("plum");
  },
  fn: () => 1,
});

bench("fig", {
  fn: () => 1,
  teardown: () => {
    throw new Error("fig");
  },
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
