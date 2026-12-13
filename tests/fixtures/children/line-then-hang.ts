import { writeSync } from "node:fs";

const LINGER_MS = 10_000;

writeSync(3, '{"status":"ok"}\n');

// Ignores the signals it can catch, and ends by itself so a failed test leaves no process behind.
process.on("SIGTERM", () => undefined);
process.on("SIGINT", () => undefined);
setTimeout(() => undefined, LINGER_MS);
