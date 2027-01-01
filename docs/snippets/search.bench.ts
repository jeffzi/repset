import { bench } from "repset";

bench("search/includes", {
  setup: () => Array.from({ length: 10_000 }, (_, index) => index * 2),
  fn: (values) => values.includes(4242),
});
