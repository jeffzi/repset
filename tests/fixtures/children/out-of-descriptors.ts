import { openSync, writeSync } from "node:fs";
import { devNull } from "node:os";

import { startChild } from "../../../dist/children.js";
import { property } from "../../../dist/utils.js";

/** Opens files until the process may open no more. */
function useEveryDescriptor(): void {
  try {
    for (;;) openSync(devNull, "r");
  } catch (error) {
    if (property(error, "code") !== "EMFILE") throw error;
  }
}

useEveryDescriptor();
const ended = await startChild(
  {
    entry: "node",
    runtime: "node",
    executable: process.execPath,
    version: process.versions.node,
  },
  { mode: "once", file: "apple.ts", id: "apple" },
  { timeout: 30_000, nodeImport: undefined },
);
// `process.stdout` opens on first use, which needs a free descriptor.
writeSync(1, `${JSON.stringify(ended)}\n`);
