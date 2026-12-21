import { sep } from "node:path";

import { bench } from "repset";

bench("apple", () => sep);
