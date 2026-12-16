import { bench } from "repset";

let spins = 0;

const SIZE = 200;
// Prime, so the stride visits every value once.
const STRIDE = 7919;
const numbers = Array.from({ length: SIZE }, (_, index) => (index * STRIDE) % SIZE);

bench("apple", () => numbers.toSorted((left, right) => left - right));

bench("loop", () => {
  for (;;) spins += 1;
});

bench("pear", () => numbers.toSorted((left, right) => right - left));
