import { property } from "../utils.js";

export const RUNTIMES = ["node", "bun", "chromium"] as const;

export type Runtime = (typeof RUNTIMES)[number];

/** The runtimes whose children run as processes, started from an executable on `PATH`. */
export const PROCESS_RUNTIMES = ["node", "bun"] as const satisfies readonly Runtime[];

export type ProcessRuntime = (typeof PROCESS_RUNTIMES)[number];

/** Whether `value` names a runtime whose children run as processes. */
export function isProcessRuntime(value: unknown): value is ProcessRuntime {
  return PROCESS_RUNTIMES.some((runtime) => runtime === value);
}

/** How each runtime's name reads in a message. */
export const RUNTIME_NAMES: Readonly<Record<Runtime, string>> = {
  node: "Node",
  bun: "Bun",
  chromium: "Chromium",
};

/** The runtimes whose measuring child reads the heap; any other returns `memory: null`. */
export const HEAP_READING_RUNTIMES: readonly Runtime[] = ["node", "chromium"];

/** Whether a measuring child on `runtime` reads the heap. */
export function hasHeapReading(runtime: Runtime): boolean {
  return HEAP_READING_RUNTIMES.includes(runtime);
}

/**
 * Names the runtime running this code from the globals each runtime defines, so `measure`, which
 * loads in a browser page, needs no Node builtin to tell. A benchmark file may define `window` or
 * `document` on Node, so neither is read.
 *
 * @returns `"bun"` where the `Bun` global exists, `"node"` where `process.versions.node` is a
 *   string, `"chromium"` otherwise.
 */
export function runningRuntime(): Runtime {
  if ("Bun" in globalThis) return "bun";
  const versions = property(property(globalThis, "process"), "versions");
  return typeof property(versions, "node") === "string" ? "node" : "chromium";
}
