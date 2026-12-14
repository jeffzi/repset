import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { type MemoryProbe, readHeap } from "../src/child.js";
import { collectGarbage, type Case } from "../src/measure/measure.js";
import { measureRequest } from "./fake-children.js";
import {
  calls,
  cleanProbe,
  PAIRS,
  samples,
  START_CALLS,
  useCallList,
} from "./fake-memory-probe.js";
import { childFixture, ROOT } from "./fixture-path.js";
import { enabledGc } from "./garbage-collector.js";
import { runToEnd } from "./run-to-end.js";
import { MEASURE_TIMEOUT_MS, SPAWN_TIMEOUT_MS } from "./spawn-limits.js";

const CHILD = fileURLToPath(new URL("../src/child.ts", import.meta.url));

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

/** Records one body call; the ` fn` suffix makes the fakes count it as a body call. */
function recordCall(): void {
  calls().push("recorded fn");
}

/** Asks for the bytes allocated per call alone. */
const MEMORY_ONLY = { memory: true, retained: false };

/** A shared-state body recording each call in the call list, so the fake heap and detector count it. */
const RECORDED_BODY: Case<unknown> = {
  kind: "sharedState",
  setup: () => undefined,
  fn: recordCall,
};

describe("readHeap", () => {
  beforeEach(() => {
    vi.stubGlobal("gc", enabledGc());
  });

  describe(
    "when the step before each sample leaves young allocations",
    { timeout: MEASURE_TIMEOUT_MS },
    () => {
      it("reads a 1024-slot array body within its band after a 64 KiB filler", async () => {
        const collect = (gc: NonNullable<typeof globalThis.gc>): void => {
          collectGarbage(gc);
          held.value = Array<null>(64 * 128).fill(null);
        };

        const { memory } = await readHeap(
          ARRAY_BODY,
          MEMORY_ONLY,
          {},
          {
            collect,
            startCalls: START_CALLS,
          },
        );

        expect(Math.abs((memory?.stats?.median ?? Number.NaN) - ARRAY_BYTES)).toBeLessThanOrEqual(
          band(ARRAY_BYTES),
        );
      });
    },
  );

  describe("when a per-call body allocates nothing", { timeout: SPAWN_TIMEOUT_MS }, () => {
    // Each case runs alone in a new process. V8 keeps a slot's fraction unboxed only until a slot of
    // the same shape has held something else, as it has in this process, and reading an unboxed
    // fraction is what allocates.
    it.each([
      { id: "ignored-fraction" },
      { id: "compared-fraction" },
      { id: "compared-whole-number" },
      { id: "object" },
      { id: "string" },
      { id: "undefined" },
    ])("reads 0 bytes per call on $id states", ({ id }) => {
      const request = measureRequest(childFixture("per-call-states.ts"), id, {
        time: false,
        ...MEMORY_ONLY,
      });

      const run = runToEnd(
        process.execPath,
        ["--expose-gc", "--import", "tsx", CHILD, JSON.stringify(request)],
        { cwd: ROOT, stdio: ["ignore", "pipe", "pipe", "pipe"] },
      );

      expect(JSON.parse(run.output[3] ?? "")).toMatchObject({
        status: "ok",
        memory: { stats: { median: expect.closeTo(0, 0) } },
      });
    });

    it("tears each undefined state down once", async () => {
      const setup = vi.fn<() => undefined>();
      const teardown = vi.fn<(state: unknown) => void>();
      const benchmark: Case<unknown> = { kind: "perCall", setup, fn: () => undefined, teardown };

      await readHeap(benchmark, MEMORY_ONLY, cleanProbe());

      expect(setup).toHaveBeenCalled();
      expect(teardown).toHaveBeenCalledTimes(setup.mock.calls.length);
    });
  });

  describe("when handed a sample byte budget", () => {
    it("takes no doubling sample under an infinite budget, starting at the most calls given", async () => {
      const probe: MemoryProbe = {
        ...cleanProbe(40),
        sampleBytes: Number.POSITIVE_INFINITY,
      };

      const { memory } = await readHeap(RECORDED_BODY, MEMORY_ONLY, probe);

      expect({
        callsPerSample: memory?.sampling.callsPerSample,
        samples: samples(calls()).length,
      }).toStrictEqual({ callsPerSample: START_CALLS, samples: 2 * PAIRS });
    });
  });

  describe("when a shared-state case fails", () => {
    /**
     * Throws `lemon` from the third body call on, the first call of the two-call doubling sample.
     */
    function failingInSample(): () => void {
      let bodyCalls = 0;
      return () => {
        recordCall();
        bodyCalls++;
        if (bodyCalls >= 3) throw new Error("lemon");
      };
    }

    it.each([
      {
        why: "setup throws",
        failing: {
          setup: () => {
            throw new Error("plum");
          },
        },
        torn: 0,
        error: { phase: "setup", message: "plum" },
      },
      {
        why: "setup returns a promise",
        failing: { setup: () => Promise.resolve() },
        torn: 1,
        error: { phase: "setup" },
      },
      {
        why: "fn returns a promise",
        failing: { fn: () => Promise.resolve() },
        torn: 1,
        error: { phase: "fn" },
      },
    ])(
      "fails in phase $error.phase, the state torn down $torn times, when $why",
      async ({ failing, torn, error }) => {
        const teardown = vi.fn<() => void>();
        const benchmark: Case<unknown> = { ...RECORDED_BODY, ...failing, teardown };

        const pass = readHeap(benchmark, MEMORY_ONLY, cleanProbe());

        await expect(pass).rejects.toMatchObject(error);
        expect(teardown).toHaveBeenCalledTimes(torn);
      },
    );

    it.each([
      {
        why: "teardown alone throws",
        fn: RECORDED_BODY.fn,
        error: { phase: "teardown", message: "mango", teardownError: null },
      },
      {
        why: "fn throws inside a sample and teardown throws too",
        fn: failingInSample(),
        error: { phase: "fn", message: "lemon", teardownError: { message: "mango" } },
      },
    ])("fails with the first error when $why", async ({ fn, error }) => {
      const teardown = (): never => {
        throw new Error("mango");
      };

      const pass = readHeap({ ...RECORDED_BODY, fn, teardown }, MEMORY_ONLY, cleanProbe());

      await expect(pass).rejects.toMatchObject(error);
    });
  });
});
