import { bench } from "../../../src/bench.js";

const numbers = Array.from({ length: 200 }, (_, index) => (index * 7919) % 200);

bench("apple", () => numbers.toSorted((left, right) => left - right));
