import { bench } from "repset";

const PADDING = "kiwi".repeat(50);

// The ids take over 200 KB to list, more than a pipe holds.
for (let index = 0; index < 1000; index += 1) bench(`${index}-${PADDING}`, () => index);
