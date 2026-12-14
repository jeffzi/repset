import { bench } from "../../../src/bench.js";

const VALUES: readonly number[] = Array.from({ length: 512 }, (_, index) => index);

// 2^20 bytes, far more than a pipe holds, before the line that ends the output.
const MEGABYTE = "o".repeat(1024 * 1024);

// A handle left open that would keep the process alive on its own.
setInterval(() => 0, 1000);

/** A case that runs `act` once, off the clock, before its body is timed. */
function benchAfter(name: string, act: () => void): void {
  bench(name, {
    setup: () => {
      act();
      return VALUES;
    },
    fn: (values) => {
      let total = 0;
      for (const value of values) total += value;
      return total;
    },
  });
}

benchAfter("replaces-write", () => {
  process.stdout.write = () => true;
});

benchAfter("replaces-end", () => {
  process.stdout.end = () => process.stdout;
});

benchAfter("ends-stdout", () => {
  process.stdout.end();
});

benchAfter("prints-a-megabyte", () => {
  process.stdout.write(`${MEGABYTE}last\n`);
  process.stderr.write(`${MEGABYTE}last\n`);
});

benchAfter("ends-with-a-megabyte", () => {
  process.stdout.end(`${MEGABYTE}last\n`);
  // Short, so that waiting for stderr gives stdout no time to empty.
  process.stderr.write("last\n");
});
