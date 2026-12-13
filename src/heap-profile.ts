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

/** The node of a sampling heap profile: the bytes allocated at one stack, and the stacks it calls. */
interface ProfileNode {
  readonly selfSize: number;
  readonly children: readonly ProfileNode[];
}

/**
 * The bytes a sampling heap profile records.
 *
 * @param profile - The profile `HeapProfiler.stopSampling` answered.
 * @returns Every node's own bytes, summed.
 * @throws TypeError when the profile holds no tree of nodes with a numeric `selfSize` and a
 *   `children` list.
 */
export function profileBytes(profile: unknown): number {
  const head = property(profile, "head");
  if (!isProfileNode(head)) throw new TypeError("the heap profile holds no tree of nodes");
  return treeBytes(head);
}

/** The bytes of `node` and of every node under it, summed. */
function treeBytes(node: ProfileNode): number {
  let bytes = node.selfSize;
  for (const child of node.children) bytes += treeBytes(child);
  return bytes;
}

/** Whether `value` and every node under it hold a numeric `selfSize` and a `children` list. */
function isProfileNode(value: unknown): value is ProfileNode {
  const children = property(value, "children");
  return (
    typeof property(value, "selfSize") === "number" &&
    Array.isArray(children) &&
    children.every(isProfileNode)
  );
}
