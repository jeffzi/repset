import { bench } from "../../../src/bench.js";

/** Characters of three bytes each, so a write cut short can end inside one. */
const LARGE = "€".repeat(4_000_000);

let spins = 0;

bench("list", () => [1, 0.5, "kiwi"]);

bench("nothing", () => undefined);

bench("function", () => () => 1);

bench("large", () => LARGE);

bench("kiwi", () => {
  throw new Error("kiwi");
});

bench("exit", () => process.exit(3));

bench("loop", () => {
  for (;;) spins += 1;
});

// Prints what a result line looks like.
bench("loud", () => {
  process.stdout.write('{"status":"ok","returned":null}\n');
  process.stderr.write("plum\n");
  return [1, 0.5, "kiwi"];
});

// Throws in the second timer turn after the body returned.
bench("late", () => {
  setTimeout(() => {
    setTimeout(() => {
      throw new Error("melon");
    }, 0);
  }, 0);
});
