import { describe, expect, it } from "vitest";

import { type InFlight, samplePerCall } from "../../src/measure/per-call-sampler.js";
import type { SamplerResult } from "../../src/measure/sampler.js";
import { errorOf } from "../error-of.js";
import {
  type RecordedLifecycle,
  type RecordedWorld,
  recordedLifecycle,
} from "./recorded-lifecycle.js";
import {
  COARSE_RESOLUTION,
  FINE_RESOLUTION,
  finished,
  type RunOptions,
  samplingOptions,
} from "./sampler-run.js";

interface PerCallCosts {
  readonly bodyMs: (sample: number, timed: boolean) => number;
  readonly buildMs?: number;
  readonly teardownMs?: number;
  readonly throwAt?: number;
  readonly teardownThrowAt?: number;
  readonly setupThrowAt?: number;
}

interface PerCallHarness extends RecordedLifecycle {
  readonly now: () => number;
  readonly collect: () => void;
  readonly failure: Error;
  readonly sampleCalls: number[];
  readonly collectsAt: number[];
}

/**
 * Builds a virtual clock that only setup, fn and teardown advance, recording body calls between
 * clock reads taken with no state alive.
 *
 * @param costs - What each callback charges the clock and the calls at which each one throws.
 * @returns The clock, the lifecycle, and the logs the tests read.
 */
function perCallHarness(costs: PerCallCosts): PerCallHarness {
  let time = 1000;
  let pending = 0;
  const failure = new Error("banana");
  const sampleCalls: number[] = [];
  const collectsAt: number[] = [];
  const lifecycle = recordedLifecycle({
    failAt: { setup: costs.setupThrowAt, fn: costs.throwAt, teardown: costs.teardownThrowAt },
    thrown: { setup: failure, fn: failure, teardown: failure },
    afterSetup: () => {
      time += costs.buildMs ?? 0;
    },
    afterFn: () => {
      time += costs.bodyMs(sampleCalls.length, collectsAt.length > 0);
      pending += 1;
    },
    afterTeardown: () => {
      time += costs.teardownMs ?? 0;
    },
  });
  return {
    ...lifecycle,
    now: () => {
      if (lifecycle.live.size === 0 && pending > 0) {
        sampleCalls.push(pending);
        pending = 0;
      }
      return time;
    },
    collect: () => {
      collectsAt.push(sampleCalls.length);
      pending = 0;
    },
    failure,
    sampleCalls,
    collectsAt,
  };
}

interface PerCallRunOptions extends RunOptions {
  readonly resolutionMs: number;
  readonly inFlight?: InFlight<RecordedWorld>;
  readonly warmupFloorMs?: number;
}

/**
 * Runs the sampler on a harness.
 *
 * @param fake - The harness whose clock and lifecycle the sampler runs.
 * @param options - The timer resolution; `minTime` and `minSamples`, 1000 ms and 64 unless given;
 *   `callsPerSample`, forwarded only when set; `warmupFloorMs`, the sampler's default unless given;
 *   and `inFlight`, a fresh holder unless given.
 * @returns What the sampler returned.
 * @throws Whatever the sampler throws.
 */
function runPerCall(fake: PerCallHarness, options: PerCallRunOptions): SamplerResult {
  return finished(
    samplePerCall({
      now: fake.now,
      resolutionMs: options.resolutionMs,
      setup: fake.setup,
      fn: fake.fn,
      teardown: fake.teardown,
      collect: fake.collect,
      ...samplingOptions(options),
      warmupFloorMs: options.warmupFloorMs,
      inFlight: options.inFlight ?? { held: false, state: undefined },
    }),
  );
}

describe("samplePerCall", () => {
  describe("when timing each call", () => {
    it("spans each sample as the sum of its body calls, excluding every setup and teardown", () => {
      const fake = perCallHarness({ bodyMs: () => 100, buildMs: 50, teardownMs: 50 });

      const result = runPerCall(fake, { resolutionMs: FINE_RESOLUTION, callsPerSample: 3 });

      expect(Array.from(result.spans)).toStrictEqual(Array.from({ length: 64 }, () => 300));
    });

    it("runs each body call on a fresh state, built before it and torn down after it", () => {
      const fake = perCallHarness({ bodyMs: () => 100, buildMs: 50, teardownMs: 50 });

      runPerCall(fake, { resolutionMs: FINE_RESOLUTION, callsPerSample: 3 });

      expect(fake.built.length).toBeGreaterThan(1);
      expect(fake.log).toStrictEqual(
        fake.built.flatMap(({ id }) => [`setup ${id}`, `fn ${id}`, `teardown ${id}`]),
      );
    });

    it("reports the run's length, every setup and teardown in it included", () => {
      const fake = perCallHarness({ bodyMs: () => 100, buildMs: 50, teardownMs: 50 });

      const result = runPerCall(fake, { resolutionMs: FINE_RESOLUTION, callsPerSample: 3 });

      expect(result.timingMs).toBe(38_400);
    });
  });

  describe("when deciding when to stop sampling", () => {
    describe("when samples are long", () => {
      it("runs 16 warmup samples", () => {
        const fake = perCallHarness({ bodyMs: () => 200 });

        runPerCall(fake, { resolutionMs: FINE_RESOLUTION });

        expect(fake.collectsAt).toStrictEqual([16]);
      });

      it("reports warmup's samples, leaving out the forced GC's call", () => {
        const fake = perCallHarness({ bodyMs: () => 200 });

        const result = runPerCall(fake, { resolutionMs: FINE_RESOLUTION });

        expect(result.warmupSampleCount).toBe(16);
      });
    });

    describe("when setup and teardown time dominates each sample's wall time", () => {
      it("runs warmup samples until 3000 ms of wall time have passed", () => {
        const fake = perCallHarness({ bodyMs: () => 1, buildMs: 6, teardownMs: 4 });

        runPerCall(fake, { resolutionMs: FINE_RESOLUTION });

        expect(fake.collectsAt).toStrictEqual([273]);
      });

      it("runs timed samples until 1000 ms of wall time have passed", () => {
        const fake = perCallHarness({ bodyMs: () => 1, buildMs: 6, teardownMs: 4 });

        const result = runPerCall(fake, { resolutionMs: FINE_RESOLUTION });

        expect(result.spans).toHaveLength(91);
      });
    });

    describe("when samples are short", () => {
      it("runs warmup samples past 1000 until 500 ms of wall time have passed", () => {
        const fake = perCallHarness({ bodyMs: () => 0.25, buildMs: 0.0625, teardownMs: 0.0625 });

        runPerCall(fake, { resolutionMs: FINE_RESOLUTION });

        expect(fake.collectsAt).toStrictEqual([1334]);
      });

      it("stops warmup at 1000 samples before 500 ms when given a floor of 0", () => {
        const fake = perCallHarness({ bodyMs: () => 0.25 });

        runPerCall(fake, { resolutionMs: FINE_RESOLUTION, warmupFloorMs: 0 });

        expect(fake.collectsAt).toStrictEqual([1000]);
      });

      it("stops timing a calibrated count at the store's size, `minTime` in samples of 200 times the resolution, rounded up, plus `minSamples`", () => {
        const fake = perCallHarness({ bodyMs: (_sample, timed) => (timed ? 0.125 : 1) });

        const result = runPerCall(fake, {
          resolutionMs: FINE_RESOLUTION,
          minTime: 100.1,
          minSamples: 10,
        });

        expect(result.spans).toHaveLength(523);
      });
    });
  });

  describe("when choosing the calls per sample", () => {
    it("runs every timed sample at the count warmup ended on", () => {
      const fake = perCallHarness({
        bodyMs: (_sample, timed) => (timed ? 0 : 3 * COARSE_RESOLUTION),
        buildMs: 0.25,
      });

      const result = runPerCall(fake, { resolutionMs: COARSE_RESOLUTION });

      const timedCalls = fake.sampleCalls.slice(fake.collectsAt[0]);
      expect(timedCalls).toHaveLength(result.spans.length);
      expect(new Set(timedCalls)).toStrictEqual(new Set([67]));
      expect(result.callsPerSample).toBe(67);
    });
  });

  describe("when a callback throws mid-run", () => {
    it.each([
      { when: "the body throws mid-sample", throwAt: 4, samplesBefore: 1, liveCount: 1 },
      {
        when: "the body throws during the forced GC's run",
        throwAt: 48,
        samplesBefore: 16,
        liveCount: 1,
      },
      { when: "a teardown throws mid-sample", teardownThrowAt: 4, samplesBefore: 1, liveCount: 1 },
      {
        when: "the forced GC's teardown throws",
        teardownThrowAt: 48,
        samplesBefore: 16,
        liveCount: 1,
      },
      { when: "a setup throws mid-sample", setupThrowAt: 4, samplesBefore: 1, liveCount: 0 },
    ])(
      "leaves the caller exactly the states built and not torn down when $when",
      ({ samplesBefore, liveCount, ...throws }) => {
        const fake = perCallHarness({ bodyMs: () => 200, ...throws });
        const inFlight: InFlight<RecordedWorld> = { held: false, state: undefined };

        const error = errorOf(() =>
          runPerCall(fake, { resolutionMs: FINE_RESOLUTION, callsPerSample: 3, inFlight }),
        );

        expect(error).toBe(fake.failure);
        expect(fake.sampleCalls).toHaveLength(samplesBefore);
        expect(inFlight.held).toBe(liveCount === 1);
        expect(fake.live).toStrictEqual(new Set(inFlight.held ? [inFlight.state] : []));
      },
    );
  });
});
