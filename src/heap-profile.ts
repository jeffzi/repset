/**
 * V8's sampling heap profiler as the memory pass uses it: the options each reading samples with, and
 * the bytes a profile holds. A Node child reaches the profiler through `node:inspector` and a browser
 * page through the DevTools protocol, so this module reads no Node builtin.
 */
import { property } from "./utils.js";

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
