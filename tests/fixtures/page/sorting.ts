import { bench } from "../../../src/bench.js";

const SIZE = 200;
// Prime, so the stride visits every value once.
const STRIDE = 7919;
const numbers = Array.from({ length: SIZE }, (_, index) => (index * STRIDE) % SIZE);

bench("apple", () => numbers.toSorted((left, right) => left - right));
