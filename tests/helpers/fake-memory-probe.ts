import type { CollectionDetector, MemoryProbe, SampleReading } from "../../src/child.js";

/** The slot where the `lifecycle.ts` and `contest.ts` child fixtures record each callback they run. */
export const CALLS = Symbol.for("repset.child-calls");

/** The callbacks the fixtures recorded since the test began. */
export function calls(): unknown[] {
  const recorded: unknown = Reflect.get(globalThis, CALLS);
  if (!Array.isArray(recorded)) throw new Error("no call list installed");
  return recorded;
}

/** Mirrors `PASS_PAIRS` in `src/measure/memory-pairs.ts`: the pairs a clean pass takes. */
export const PAIRS = 21;

/** Mirrors `PASS_CALLS` in `src/child.ts`, the calls per sample before any halving. */
export const START_CALLS = 64;

/** What the fake heap records in the call list at each reading. */
export const READ = "read";

/** How many entries of `entries` are fixture records ending in `suffix`. */
export function count(entries: readonly unknown[], suffix: string): number {
  return entries.filter((entry) => typeof entry === "string" && entry.endsWith(suffix)).length;
}
/** The index of every reading recorded as `marker` in `log`, in order. */
function readIndices(log: readonly unknown[], marker = READ): number[] {
  return log.flatMap((entry, index) => (entry === marker ? [index] : []));
}

/** The entries between each sample's two readings recorded as `marker`, one list per sample, in order. */
export function samples(log: readonly unknown[], marker = READ): unknown[][] {
  const reads = readIndices(log, marker);
  return reads.flatMap((read, index) =>
    index % 2 === 0 ? [log.slice(read + 1, reads[index + 1])] : [],
  );
}

/** The states alive at each reading recorded as `marker`: setups so far minus the states torn down. */
export function liveAtReads(log: readonly unknown[], marker = READ): number[] {
  return readIndices(log, marker).map((read) => {
    const before = log.slice(0, read);
    return count(before, " setup") - count(before, " teardown");
  });
}

/**
 * A fake heap reading that records each read: `bytesPerCall` for every body call recorded so far,
 * plus `emptyExtra(n)` added at the second reading of the `n`-th empty sample, one with no body call.
 */
export function fakeHeap(
  bytesPerCall: number,
  emptyExtra: (emptyIndex: number) => number = () => 0,
): () => number {
  let extra = 0;
  let emptyCount = 0;
  return () => {
    const log = calls();
    const ending = readIndices(log).length % 2 === 1;
    if (ending && count(log.slice(log.lastIndexOf(READ)), " fn") === 0) {
      extra += emptyExtra(emptyCount);
      emptyCount++;
    }
    log.push(READ);
    return count(log, " fn") * bytesPerCall + extra;
  };
}

/**
 * A fake detector that flags a body sample when `flags(calls, nth)` holds, `calls` being the body
 * calls the sample ran and `nth` how many body samples ran at that count before it, the doubling
 * sample at that count included, and flags an empty sample, one with no body call, when
 * `flagsEmpty(nth)` holds, `nth` counting the empty samples before it.
 */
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
      const bodyCalls = count(log.slice(log.lastIndexOf(READ)), " fn");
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

/**
 * A fake reading that records each read as the fake heap does and reads `bytes(sampleCalls)` for a
 * sample of `sampleCalls` body calls.
 */
export function bytesByCalls(bytes: (sampleCalls: number) => number): () => Promise<SampleReading> {
  return async () => ({
    start: () => {
      calls().push(READ);
    },
    stop: () => {
      const log = calls();
      const bodyCalls = count(log.slice(log.lastIndexOf(READ)), " fn");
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
