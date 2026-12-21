/**
 * V8's sampling heap profiler as the memory pass uses it: the options each reading samples with, and
 * the bytes a profile holds. A Node child reaches the profiler through `node:inspector` and a browser
 * page through the DevTools protocol, so this module reads no Node builtin.
 */
import { property } from "./utils.js";

/**
 * The function the parent exposes to a browser page to start and stop the sampling heap profiler
 * over the DevTools protocol. Called with `allocated` or `retained`, it starts sampling with
 * {@link SAMPLING} or {@link RETAINED_SAMPLING}; called with `stop`, it stops sampling and resolves
 * to the bytes recorded under the pass's sample loop.
 */
export const PAGE_PROFILER = "repsetHeapProfiler";

export type PageProfilerAction = "allocated" | "retained" | "stop";

const PAGE_PROFILER_ACTIONS: ReadonlySet<unknown> = new Set<PageProfilerAction>([
  "allocated",
  "retained",
  "stop",
]);

/** Whether `value` is an action {@link PAGE_PROFILER} takes. */
export function isPageProfilerAction(value: unknown): value is PageProfilerAction {
  return PAGE_PROFILER_ACTIONS.has(value);
}

/** The options `HeapProfiler.startSampling` takes. */
export interface HeapSampling {
  readonly samplingInterval: number;
  readonly includeObjectsCollectedByMajorGC: boolean;
  readonly includeObjectsCollectedByMinorGC: boolean;
}

/**
 * What the sampling heap profiler records: every allocation, each at its own size since the
 * interval is one byte, including the objects a collection inside the sample frees, which it would
 * otherwise drop.
 */
export const SAMPLING: HeapSampling = {
  samplingInterval: 1,
  includeObjectsCollectedByMajorGC: true,
  includeObjectsCollectedByMinorGC: true,
};

/**
 * What the sampling heap profiler records for a retained reading: every allocation still alive when
 * sampling stops, which forces a full collection first.
 */
export const RETAINED_SAMPLING: HeapSampling = {
  ...SAMPLING,
  includeObjectsCollectedByMajorGC: false,
  includeObjectsCollectedByMinorGC: false,
};

/**
 * The bytes a sampling heap profile records.
 *
 * @param profile - The profile `HeapProfiler.stopSampling` answered.
 * @returns Every node's own bytes, summed.
 * @throws TypeError when the profile holds no tree of nodes with a numeric `selfSize` and a
 *   `children` list.
 */
export function profileBytes(profile: unknown): number {
  return treeBytes(property(profile, "head"));
}

/**
 * The bytes a sampling heap profile records under one function: what that function and everything
 * it called allocated, and nothing a caller around it did.
 *
 * @param profile - The profile `HeapProfiler.stopSampling` answered.
 * @param functionName - The function, as each node's `callFrame.functionName` names it.
 * @returns The bytes of every node of the function and every node under one, each node counted once
 *   when the function calls itself.
 * @throws TypeError when the profile holds no tree of nodes with a numeric `selfSize`, a `children`
 *   list and a `callFrame` naming its function.
 */
export function functionBytes(profile: unknown, functionName: string): number {
  return bytesUnder(property(profile, "head"), functionName);
}

/** The bytes under each node of the function `functionName` at or under `node`. */
function bytesUnder(node: unknown, functionName: string): number {
  const name = property(property(node, "callFrame"), "functionName");
  const children = property(node, "children");
  if (typeof name !== "string" || !Array.isArray(children)) {
    throw new TypeError("the heap profile holds no tree of nodes naming their function");
  }
  if (name === functionName) return treeBytes(node);
  let bytes = 0;
  for (const child of children) bytes += bytesUnder(child, functionName);
  return bytes;
}

/**
 * The bytes of a profile's node and of every node under it, summed.
 *
 * @param node - The node.
 * @returns The bytes.
 * @throws TypeError when `node` or a node under it lacks a numeric `selfSize` or a `children` list.
 */
function treeBytes(node: unknown): number {
  const selfSize = property(node, "selfSize");
  const children = property(node, "children");
  if (typeof selfSize !== "number" || !Array.isArray(children)) {
    throw new TypeError("the heap profile holds no tree of nodes");
  }
  let bytes = selfSize;
  for (const child of children) bytes += treeBytes(child);
  return bytes;
}
