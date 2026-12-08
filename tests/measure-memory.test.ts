import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { measureMemory, type MemoryProbe } from "../src/child.js";
import { collectGarbage, type Case } from "../src/measure/measure.js";
import {
  CALLS,
  calls,
  fakeDetector,
  fakeHeap,
  fakeReading,
  PAIRS,
  samples,
  START_CALLS,
} from "./helpers/fake-memory-probe.js";
import { enabledGc } from "./measure/fixtures.js";

/** How long a short measurement may take on a slow CI runner. */
const MEASURE_TIMEOUT_MS = 15_000;

beforeEach(() => {
  Reflect.set(globalThis, CALLS, []);
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, CALLS);
});

/** The bytes of one `new Array(1024)` on Node's 64-bit heap: its header and its 1024-slot store. */
const ARRAY_BYTES = 8240;

/** Memory record 12's band for a body of `bytes` per call: 8 bytes, or 0.2 % of the size if larger. */
function band(bytes: number): number {
  return Math.max(8, bytes * 0.002);
}

/** Where the array body and the filler keep what they built, so the engine cannot drop it. */
const held: { value: unknown } = { value: undefined };

const ARRAY_LENGTH = { length: 1024 };

/** A shared-state body allocating one 1024-slot array per call. */
const ARRAY_BODY: Case<undefined> = {
  kind: "sharedState",
  setup: () => undefined,
  fn: () => {
    held.value = Array.from(ARRAY_LENGTH);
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
  describe(
    "when the step before each sample leaves young allocations",
    { timeout: MEASURE_TIMEOUT_MS },
    () => {
      beforeEach(() => {
        vi.stubGlobal("gc", enabledGc());
      });

      it.each(FILLER_KIB)(
        "reads a 1024-slot array body within its band after a $kib KiB filler",
        async ({ kib }) => {
          const collect = (gc: NonNullable<typeof globalThis.gc>): void => {
            collectGarbage(gc);
            held.value = Array.from({ length: kib * 128 });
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
    beforeEach(() => {
      vi.stubGlobal("gc", enabledGc());
    });

    it.each([
      { sampleBytes: 1_000_000, callsPerSample: 2 },
      { sampleBytes: 32_000_000, callsPerSample: START_CALLS },
    ])(
      "starts at $callsPerSample calls, the most whose bytes stay under $sampleBytes",
      async ({ sampleBytes, callsPerSample }) => {
        const probe: MemoryProbe = {
          reading: fakeReading(fakeHeap(400_000)),
          detector: fakeDetector(),
          sampleBytes,
        };

        const memory = await measureMemory(RECORDED_BODY, probe, collectGarbage, START_CALLS);

        expect(memory.sampling.callsPerSample).toBe(callsPerSample);
      },
    );

    it("takes no doubling sample under an infinite budget, starting at the most calls given", async () => {
      const probe: MemoryProbe = {
        reading: fakeReading(fakeHeap(40)),
        detector: fakeDetector(),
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
