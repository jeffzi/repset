import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { property } from "../src/utils.js";

/**
 * Exposes V8's garbage collector by enabling the `--expose-gc` flag for the whole process.
 *
 * @returns A function that runs a major garbage collection when called.
 * @throws {Error} When V8 exposes no `gc` function after the flag is set.
 */
export function enabledGc(): () => void {
  setFlagsFromString("--expose-gc");
  const gc: unknown = runInNewContext("gc");
  if (typeof gc !== "function") throw new Error("V8 exposed no gc function");
  return () => {
    Reflect.apply(gc, undefined, []);
  };
}

/** A collector that logs into `collections` each call as `minor` or `full`. */
export function loggingCollector(collections: string[]): NodeJS.GCFunction {
  return (options?: NodeJS.GCOptions | boolean) => {
    collections.push(property(options, "type") === "minor" ? "minor" : "full");
    return Promise.resolve();
  };
}
