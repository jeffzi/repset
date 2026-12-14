import { bench } from "../../../src/bench.js";

bench("apple/green", () => 1);
bench("apple", { fn: { green: () => 2, red: () => 3 } });
