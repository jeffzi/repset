// Holds the entry back until stdin ends, so a test can close the reader of a stream first.

import { once } from "node:events";

const ended = once(process.stdin, "end");
process.stdin.resume();
await ended;
