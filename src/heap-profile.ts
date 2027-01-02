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
 * to the bytes {@link functionBytes} counts for the pass's sample loop.
 */
export const PAGE_PROFILER = "repsetHeapProfiler";

/**
 * What a page answers in place of a result when it is ready for the memory pass and the parent has
 * yet to expose {@link PAGE_PROFILER}. The parent exposes it only then, since a DevTools session
 * opened before timing can move the timings.
 */
export const PROFILER_WANTED = "profiler-wanted";

export type PageProfilerAction = "allocated" | "retained" | "stop";

/**
 * How many frames of each allocation's stack the profiler keeps, the innermost ones. Each level of a
 * profile's tree below its root holds one frame, so a node this deep may have lost callers.
 *
 * Do not raise it: from 1000, `HeapProfiler.stopSampling` fails every body of 200 or more levels in
 * Chromium with "stack limit exceeded".
 */
const STACK_DEPTH = 128;

/** The options `HeapProfiler.startSampling` takes. */
export interface HeapSampling {
  readonly samplingInterval: number;
  readonly stackDepth: number;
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
  stackDepth: STACK_DEPTH,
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
 * it called allocated, and every allocation too deep to tell.
 *
 * An allocation made {@link STACK_DEPTH} or more frames deep can have lost the function's frame from
 * its stack, so its bytes count for the function when no frame left names it. A caller around the
 * function that allocates that deep is counted too, since its stack reads the same.
 *
 * @param profile - The profile `HeapProfiler.stopSampling` answered.
 * @param functionName - The function, as each node's `callFrame.functionName` names it.
 * @returns The bytes of every node of the function, of every node {@link STACK_DEPTH} levels below the
 *   root, and of every node under one of these, each node counted once.
 * @throws TypeError when a node read to find the function lacks a `callFrame` naming its function or
 *   a `children` list, or a node counted lacks a numeric `selfSize` or a `children` list.
 */
export function functionBytes(profile: unknown, functionName: string): number {
  return bytesUnder(property(profile, "head"), functionName, 0);
}

/**
 * The bytes {@link functionBytes} counts at or under one node.
 *
 * @param node - The node, with no node of the function above it.
 * @param functionName - The function, as each node's `callFrame.functionName` names it.
 * @param level - How many levels below the profile's root `node` is.
 * @returns The bytes.
 * @throws TypeError when `node` or a node under it lacks a field read from it.
 */
function bytesUnder(node: unknown, functionName: string, level: number): number {
  const name = property(property(node, "callFrame"), "functionName");
  const children = property(node, "children");
  if (typeof name !== "string" || !Array.isArray(children)) {
    throw new TypeError("the heap profile holds no tree of nodes naming their function");
  }
  if (name === functionName || level === STACK_DEPTH) return treeBytes(node);
  let bytes = 0;
  for (const child of children) bytes += bytesUnder(child, functionName, level + 1);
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
