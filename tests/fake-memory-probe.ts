import { afterEach, beforeEach } from "vitest";

import type { MemoryProbe } from "../src/child.js";
import type { CollectionDetector, SampleReading } from "../src/measure/memory-pairs.js";

/** Memory record 12's band for a body of `bytes` per call: 8 bytes, or 0.2 % of the size if larger. */
export function band(bytes: number): number {
  return Math.max(8, bytes * 0.002);
}

/** The slot where the `lifecycle.ts` and `contest.ts` child fixtures record each callback they run. */
export const CALLS = Symbol.for("repset.child-calls");

/** Installs an empty call list before each test of the calling file and removes it after. */
export function useCallList(): void {
  beforeEach(() => {
    Reflect.set(globalThis, CALLS, []);
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, CALLS);
  });
}

/** The live list of the callbacks the fixtures recorded since the test began; throws when `useCallList` installed none. */
export function calls(): unknown[] {
  const recorded: unknown = Reflect.get(globalThis, CALLS);
  if (!Array.isArray(recorded)) throw new Error("no call list installed");
  return recorded;
}

/**
 * Mirrors `PASS_PAIRS` in `src/measure/memory-pairs.ts`: the pairs a clean pass takes, and the
 * retained readings it takes.
 */
export const PAIRS = 21;

/** Mirrors `PASS_CALLS` in `src/measure/memory-pairs.ts`, the calls per sample before any halving. */
export const START_CALLS = 64;

/** What the fake heap records in the call list at each reading. */
export const READ = "read";

/** The suffix a child fixture records after each body call it runs. */
const BODY_CALL = " fn";

/** The suffix a child fixture records after each setup it runs. */
const SETUP = " setup";

/** The suffix a child fixture records after each teardown it runs. */
const TEARDOWN = " teardown";

/** How many entries of `entries` are fixture records ending in `suffix`. */
export function count(entries: readonly unknown[], suffix: string): number {
  return entries.filter((entry) => typeof entry === "string" && entry.endsWith(suffix)).length;
}
/** The index of every reading recorded as `marker` in `log`, in order. */
function readIndices(log: readonly unknown[], marker = READ): number[] {
  return log.flatMap((entry, index) => (entry === marker ? [index] : []));
}

/** The body calls `log` records since its last reading recorded as `marker`. */
export function bodyCallsSinceRead(log: readonly unknown[], marker = READ): number {
  return count(log.slice(log.lastIndexOf(marker)), BODY_CALL);
}

/** The entries between each sample's two readings recorded as `marker`, one list per sample, in order. */
export function samples(log: readonly unknown[], marker = READ): unknown[][] {
  const reads = readIndices(log, marker);
  return reads.flatMap((read, index) =>
    index % 2 === 0 ? [log.slice(read + 1, reads[index + 1])] : [],
  );
}

/** The states alive at each heap reading: setups so far minus the states torn down. */
export function liveAtReads(log: readonly unknown[]): number[] {
  return readIndices(log).map((read) => {
    const before = log.slice(0, read);
    return count(before, SETUP) - count(before, TEARDOWN);
  });
}

/** A fake heap size that records each read as `READ` and grows `bytesPerCall` per recorded body call, and `emptyExtra(n)` at the second reading of the `n`-th empty sample, counted from zero. */
export function fakeHeap(
  bytesPerCall: number,
  emptyExtra: (emptyIndex: number) => number = () => 0,
): () => number {
  let extra = 0;
  let emptyCount = 0;
  return () => {
    const log = calls();
    const ending = readIndices(log).length % 2 === 1;
    if (ending && bodyCallsSinceRead(log) === 0) {
      extra += emptyExtra(emptyCount);
      emptyCount++;
    }
    log.push(READ);
    return count(log, BODY_CALL) * bytesPerCall + extra;
  };
}

/** A fake detector that flags a body sample of `calls` calls when `flags(calls, nth)` is true, `nth` counting the earlier body samples at that count, and the `nth` empty sample when `flagsEmpty(nth)` is. */
export function fakeDetector(
  flags: (calls: number, nth: number) => boolean = () => false,
  flagsEmpty: (nth: number) => boolean = () => false,
): () => Promise<CollectionDetector> {
  const seen = new Map<number, number>();
  let empties = 0;
  return async () => ({
    start: () => undefined,
    stop: () => {
      const log = calls();
      const bodyCalls = bodyCallsSinceRead(log);
      if (bodyCalls === 0) {
        empties++;
        return flagsEmpty(empties - 1) ? 1 : 0;
      }
      const nth = seen.get(bodyCalls) ?? 0;
      seen.set(bodyCalls, nth + 1);
      return flags(bodyCalls, nth) ? 1 : 0;
    },
  });
}

/** A fake reading of each sample: how far `heap` grew between the sample's start and stop. */
export function fakeReading(heap: () => number): () => Promise<SampleReading> {
  let started = 0;
  return async () => ({
    start: () => {
      started = heap();
    },
    stop: () => heap() - started,
  });
}

/** A fake reading that records `READ` at each sample's start and stop and reads `bytes(sampleCalls)` for its body calls. */
export function bytesByCalls(bytes: (sampleCalls: number) => number): () => Promise<SampleReading> {
  return async () => ({
    start: () => {
      calls().push(READ);
    },
    stop: () => {
      const log = calls();
      const bodyCalls = bodyCallsSinceRead(log);
      log.push(READ);
      return bytes(bodyCalls);
    },
  });
}

/** Throws `apricot`, the failure a fake reading or detector raises. */
export function apricot(): never {
  throw new Error("apricot");
}

/** A probe whose heap grows `bytesPerCall` per body call and whose detector flags nothing. */
export function cleanProbe(bytesPerCall = 0): MemoryProbe {
  return { reading: fakeReading(fakeHeap(bytesPerCall)), detector: fakeDetector() };
}
