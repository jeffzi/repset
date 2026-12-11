import { beforeEach, describe, expect, it, vi } from "vitest";

import { measureMemory, type MemoryProbe } from "../src/child.js";
import { collectGarbage, type Case } from "../src/measure/measure.js";
import {
  calls,
  cleanProbe,
  PAIRS,
  samples,
  START_CALLS,
  useCallList,
} from "./fake-memory-probe.js";
import { enabledGc } from "./garbage-collector.js";
import { MEASURE_TIMEOUT_MS } from "./spawn-limits.js";

useCallList();

/**
 * The bytes of one 1024-slot array of `null` on Node's 64-bit heap: its header and its store. The
 * body and the filler fill their arrays with `null`: `Array.from` on an array-like stores
 * `undefined`, which on Node 26.14 and later moves a new array to a double store, a second
 * allocation.
 */
const ARRAY_BYTES = 8240;

/** Memory record 12's band for a body of `bytes` per call: 8 bytes, or 0.2 % of the size if larger. */
function band(bytes: number): number {
  return Math.max(8, bytes * 0.002);
}

/** Where the array body and the filler keep what they built, so the engine cannot drop it. */
const held: { value: unknown } = { value: undefined };

/** A shared-state body allocating one 1024-slot array per call. */
const ARRAY_BODY: Case<undefined> = {
  kind: "sharedState",
  setup: () => undefined,
  fn: () => {
    held.value = Array<null>(1024).fill(null);
  },
};

/** A shared-state body recording each call in the call list, so the fake heap and detector count it. */
const RECORDED_BODY: Case<undefined> = {
  kind: "sharedState",
  setup: () => undefined,
  fn: () => {
    calls().push("recorded fn");
  },
};

/** The filler sizes in KiB the sweep allocates before each sample: 0 to 64 in 1 KiB steps. */
const FILLER_KIB = Array.from({ length: 65 }, (_, kib) => ({ kib }));

describe("measureMemory", () => {
  beforeEach(() => {
    vi.stubGlobal("gc", enabledGc());
  });

  describe(
    "when the step before each sample leaves young allocations",
    { timeout: MEASURE_TIMEOUT_MS },
    () => {
      it.each(FILLER_KIB)(
        "reads a 1024-slot array body within its band after a $kib KiB filler",
        async ({ kib }) => {
          const collect = (gc: NonNullable<typeof globalThis.gc>): void => {
            collectGarbage(gc);
            held.value = Array<null>(kib * 128).fill(null);
          };

          const memory = await measureMemory(ARRAY_BODY, {}, collect, START_CALLS);

          expect(Math.abs((memory.stats?.median ?? Number.NaN) - ARRAY_BYTES)).toBeLessThanOrEqual(
            band(ARRAY_BYTES),
          );
        },
      );
    },
  );

  describe("when handed a sample byte budget", () => {
    it("starts at 2 calls, the most whose bytes stay under a 1,000,000 byte budget", async () => {
      const probe: MemoryProbe = { ...cleanProbe(400_000), sampleBytes: 1_000_000 };

      const memory = await measureMemory(RECORDED_BODY, probe, collectGarbage, START_CALLS);

      expect(memory.sampling.callsPerSample).toBe(2);
    });

    it("takes no doubling sample under an infinite budget, starting at the most calls given", async () => {
      const probe: MemoryProbe = {
        ...cleanProbe(40),
        sampleBytes: Number.POSITIVE_INFINITY,
      };

      const memory = await measureMemory(RECORDED_BODY, probe, collectGarbage, START_CALLS);

      expect({
        callsPerSample: memory.sampling.callsPerSample,
        samples: samples(calls()).length,
      }).toStrictEqual({ callsPerSample: START_CALLS, samples: 2 * PAIRS });
    });
  });
});
