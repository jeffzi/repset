import { bench } from "repset";

/** Characters of three bytes each. */
const LARGE = "€".repeat(4_000_000);

bench("list", () => [1, 0.5, "kiwi"]);

bench("nothing", () => undefined);

bench("function", () => () => 1);

bench("large", () => LARGE);
