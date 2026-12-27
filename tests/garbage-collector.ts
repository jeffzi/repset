import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { property } from "../src/utils.js";

/** Sets `--expose-gc` for the whole process and returns a function that runs a major collection. */
export function enabledGc(): () => void {
  setFlagsFromString("--expose-gc");
  const gc: unknown = runInNewContext("gc");
  if (typeof gc !== "function") throw new Error("V8 exposed no gc function");
  return () => {
    Reflect.apply(gc, undefined, []);
  };
}

/** A collector that logs into `collections` each call as `minor` or `full`. */
export function loggingCollector(collections: unknown[]): NodeJS.GCFunction {
  return (options?: NodeJS.GCOptions | boolean) => {
    collections.push(property(options, "type") === "minor" ? "minor" : "full");
    return Promise.resolve();
  };
}
