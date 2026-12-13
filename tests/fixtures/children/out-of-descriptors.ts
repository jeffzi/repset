import { openSync, writeSync } from "node:fs";
import { devNull } from "node:os";

import { findRuntime, startChild } from "../../../dist/children.js";
import { ConfigError } from "../../../dist/options.js";
import { property } from "../../../dist/utils.js";

/** Opens files until the process may open no more. */
function useEveryDescriptor(): void {
  try {
    for (;;) openSync(devNull, "r");
  } catch (error) {
    if (property(error, "code") !== "EMFILE") throw error;
  }
}

/** The message of the `ConfigError` the lookup of Bun ends with; any other ending throws. */
async function lookupMessage(): Promise<string> {
  try {
    await findRuntime("bun", { timeout: 30_000 });
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
  throw new Error("the lookup found a runtime");
}

useEveryDescriptor();
const ended =
  process.argv[2] === "lookup"
    ? await lookupMessage()
    : await startChild(
        { runtime: "node", executable: process.execPath, version: process.versions.node },
        { mode: "once", file: "apple.ts", id: "apple" },
        { timeout: 30_000, nodeImport: undefined },
      );
// `process.stdout` opens on first use, which needs a free descriptor.
writeSync(1, `${JSON.stringify(ended)}\n`);
