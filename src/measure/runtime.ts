import { property } from "../utils.js";

export const RUNTIMES = ["node", "bun", "chromium", "webkit"] as const;

export type Runtime = (typeof RUNTIMES)[number];

/** A runtime as `runtimes` names it: a runtime, or `chromium@<milestone>` for one Chromium milestone. */
export type RuntimeEntry = Runtime | `chromium@${number}`;

/** The runtime a runtime entry runs on. */
export function entryRuntime(entry: RuntimeEntry): Runtime {
  return RUNTIMES.find((runtime) => runtime === entry) ?? "chromium";
}

/**
 * The Chromium milestone a runtime entry names.
 *
 * @param entry - The runtime entry.
 * @returns The milestone of a `chromium@<milestone>` entry, or `undefined` for a plain runtime.
 */
export function entryMilestone(entry: RuntimeEntry): number | undefined {
  const at = entry.indexOf("@");
  return at === -1 ? undefined : Number(entry.slice(at + 1));
}

/** The runtimes whose children run as processes, started from an executable on `PATH`. */
export const PROCESS_RUNTIMES = ["node", "bun"] as const satisfies readonly Runtime[];

export type ProcessRuntime = (typeof PROCESS_RUNTIMES)[number];

/** The runtimes whose children run as browser pages. */
export type BrowserRuntime = Exclude<Runtime, ProcessRuntime>;

/** Whether `value` names a runtime whose children run as processes. */
export function isProcessRuntime(value: unknown): value is ProcessRuntime {
  return PROCESS_RUNTIMES.some((runtime) => runtime === value);
}

/** How each runtime's name reads in a message. */
export const RUNTIME_NAMES: Readonly<Record<Runtime, string>> = {
  node: "Node",
  bun: "Bun",
  chromium: "Chromium",
  webkit: "WebKit",
};

/** The runtimes whose measuring child reads the heap; any other returns `memory: null`. */
export const HEAP_READING_RUNTIMES = ["node", "chromium"] as const satisfies readonly Runtime[];

export type HeapReadingRuntime = (typeof HEAP_READING_RUNTIMES)[number];

/** Whether a measuring child on `runtime` reads the heap. */
export function hasHeapReading(runtime: Runtime): boolean {
  return HEAP_READING_RUNTIMES.some((heapRuntime) => heapRuntime === runtime);
}

/** What `navigator.vendor` holds in a WebKit page. */
const WEBKIT_VENDOR = "Apple Computer, Inc.";

/**
 * Names the runtime running this code from the globals each runtime defines, so `measure`, which
 * loads in a browser page, needs no Node builtin to tell. A benchmark file may define `window`,
 * `document` or `navigator` on Node or Bun, so `navigator` is read only once both are ruled out,
 * and the other two never.
 *
 * @returns `"bun"` where the `Bun` global exists, `"node"` where `process.versions.node` is a
 *   string, `"webkit"` where `navigator.vendor` is WebKit's, `"chromium"` otherwise.
 */
export function runningRuntime(): Runtime {
  if ("Bun" in globalThis) return "bun";
  const versions = property(property(globalThis, "process"), "versions");
  if (typeof property(versions, "node") === "string") return "node";
  const vendor = property(property(globalThis, "navigator"), "vendor");
  return vendor === WEBKIT_VENDOR ? "webkit" : "chromium";
}

/**
 * Keeps the engine from inlining functions into their callers, on the one runtime that offers a way
 * to: `bun:jsc` is imported only under Bun, so this module still loads elsewhere.
 *
 * @param functions - The functions to keep as calls of their own; left as they are off Bun.
 * @returns A promise that resolves once the engine was told.
 * @throws The loader's value when Bun is running but `bun:jsc` cannot be loaded.
 */
export async function keepFromInlining(
  ...functions: readonly ((...args: never[]) => unknown)[]
): Promise<void> {
  if (runningRuntime() !== "bun") return;
  const { noInline } = await import("bun:jsc");
  for (const each of functions) noInline(each);
}
