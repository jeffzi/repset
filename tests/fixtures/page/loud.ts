import { bench } from "repset";

// oxlint-disable-next-line no-console -- printing is what the test checks
console.log("plum");

bench("pear", () => {
  // oxlint-disable-next-line no-console -- printing is what the test checks
  console.log("pear");
});

bench("flood", () => {
  // oxlint-disable-next-line no-console -- printing is what the test checks
  console.log("z".repeat(20_000));
});
