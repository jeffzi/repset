import { bench } from "repset";

let spins = 0;

const numbers = Array.from({ length: 200 }, (_, index) => (index * 7919) % 200);

bench("apple", () => numbers.toSorted((left, right) => left - right));

bench("loop", () => {
  for (;;) spins += 1;
});

bench("pear", () => numbers.toSorted((left, right) => right - left));
