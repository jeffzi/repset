import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type CollectionDetector, PASS_CALLS, sampledHeapReading } from "../../dist/child.js";
import { type Case, DEFAULT_MIN_SAMPLES, MeasureError } from "../../dist/measure/measure.js";
import { CalibrationError } from "../../dist/measure/sampler.js";
import {
  countingFlaggedPairs,
  failureOf,
  passReadingOf,
  readingPassOf,
  readingSettingsOf,
  settingsOf,
} from "../../scripts/design/memory/memory-pass-variants-child.js";
import { loggingCollector, enabledGc } from "../garbage-collector.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";

const REPSET = "repset";

const NO_COLLECTION = "no-collection";

/** The fill that allocates no filler bytes before each sample. */
const NO_FILL = "0";

/** A detector builder whose detectors' `stop` returns `counts` in turn, across all it builds. */
function detectorCounting(counts: readonly number[]): () => Promise<CollectionDetector> {
  let next = 0;
  return () =>
    Promise.resolve({
      start: () => undefined,
      stop: () => counts[next++] ?? 0,
    });
}

describe("countingFlaggedPairs", () => {
  it("counts a pair flagged when its body sample or its empty sample counted a collection, passing each count on", async () => {
    const counts = [0, 0, 2, 0, 0, 1, 1, 1, 0, 0];
    let bodyCalls = 0;
    const counting = countingFlaggedPairs(detectorCounting(counts), () => bodyCalls);
    const detector = await counting.detector();

    const returned = counts.map((_, index) => {
      const bodySample = index % 2 === 0;
      detector.start();
      if (bodySample) bodyCalls += 1;
      return detector.stop();
    });

    expect({ returned, flagged: counting.flaggedPairs() }).toStrictEqual({
      returned: counts,
      flagged: 3,
    });
  });
});

describe("settingsOf", () => {
  it.each([
    { variant: REPSET, collected: ["minor", "full"] },
    { variant: NO_COLLECTION, collected: [] },
  ])(
    "collects before a sample of the collection pass as $collected for $variant",
    ({ variant, collected }) => {
      const collections: string[] = [];

      settingsOf("collection", variant).collect(loggingCollector(collections));

      expect(collections).toStrictEqual(collected);
    },
  );

  it("starts the start pass at the variant's calls, collecting before each sample", () => {
    const collections: string[] = [];
    const settings = settingsOf("start", "8");

    settings.collect(loggingCollector(collections));

    expect({ startCalls: settings.startCalls, collections }).toStrictEqual({
      startCalls: 8,
      collections: ["minor", "full"],
    });
  });

  it.each([
    { measureName: "collection", variant: "banana" },
    { measureName: "start", variant: "banana" },
    { measureName: "banana", variant: "8" },
  ])(
    "throws naming $measureName and $variant when either is not known",
    ({ measureName, variant }) => {
      expect(() => settingsOf(measureName, variant)).toThrow(
        new Error(`no variant ${variant} of measure ${measureName}`),
      );
    },
  );
});

describe("readingSettingsOf", () => {
  it.each(["", "-1", "1.5", "banana"])("throws naming a fill of %j", (fill) => {
    expect(() => readingSettingsOf(REPSET, fill)).toThrow(new Error(`no fill ${fill}`));
  });

  it("throws naming a variant that is not known", () => {
    expect(() => readingSettingsOf("banana", NO_FILL)).toThrow(/\bbanana\b/u);
  });

  it("allocates before each sample a young filler of the fill's bytes", async () => {
    const reading = await sampledHeapReading();
    const fullGc = enabledGc();
    const gc = (): Promise<void> => {
      fullGc();
      return Promise.resolve();
    };
    const allocatedBy = (fill: number): number => {
      const { collect } = readingSettingsOf(REPSET, String(fill));
      reading.start();
      collect(gc);
      return reading.stop();
    };
    allocatedBy(200_000);

    const filled = allocatedBy(200_000) - allocatedBy(0);
    reading.end?.();

    expect(Math.abs(filled - 200_000)).toBeLessThanOrEqual(2000);
  });
});

/** A shared-state body that counts its calls, each allocating a small array. */
function countingBody(): { benchmark: Case<unknown>; calls: () => number } {
  let calls = 0;
  return {
    benchmark: {
      kind: "sharedState",
      setup: () => undefined,
      fn: () => {
        calls += 1;
        return Array.from({ length: 8 }, () => calls);
      },
    },
    calls: () => calls,
  };
}

describe("passReadingOf", () => {
  beforeEach(() => {
    vi.stubGlobal("gc", () => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { timing: "alone", timedFirst: false },
    { timing: "after-timing", timedFirst: true },
  ])(
    "for $timing, runs repset's timing of the body before the pass: $timedFirst",
    { timeout: SPAWN_TIMEOUT_MS },
    async ({ timing, timedFirst }) => {
      const body = countingBody();
      let callsBeforePass: number | undefined;

      await passReadingOf(body.benchmark, timing, {
        collect: () => {
          callsBeforePass ??= body.calls();
        },
        startCalls: 1,
      });

      expect({
        passRan: callsBeforePass !== undefined,
        timedFirst: (callsBeforePass ?? 0) >= DEFAULT_MIN_SAMPLES,
      }).toStrictEqual({ passRan: true, timedFirst });
    },
  );

  it("rejects naming a timing that is not known", async () => {
    await expect(
      passReadingOf(countingBody().benchmark, "banana", settingsOf("collection", REPSET)),
    ).rejects.toThrow(new Error("no timing banana"));
  });
});

/** The body's call inside the doubling's 8-call sample, calls 8 to 15. */
const DOUBLING_CALL = 12;

/** The body's call inside the first pair's body sample, calls 16 to 19 when the pairs start at 4. */
const FIRST_PAIR_CALL = 18;

/** A shared-state body that runs `gc` on each of the `collectAt` calls. */
function collectingOnCalls(gc: () => void, collectAt: readonly number[]): Case<unknown> {
  let calls = 0;
  return {
    kind: "sharedState",
    setup: () => undefined,
    fn: () => {
      calls += 1;
      if (collectAt.includes(calls)) gc();
      return calls;
    },
  };
}

describe("readingPassOf", () => {
  const fullGc = enabledGc();

  beforeEach(() => {
    vi.stubGlobal("gc", fullGc);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it(
    "starts the pairs at half the calls of a doubling sample a collection lands in",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const written = await readingPassOf(
        collectingOnCalls(fullGc, [DOUBLING_CALL, FIRST_PAIR_CALL]),
        "alone",
        readingSettingsOf(REPSET, NO_FILL),
      );

      expect(written.startCalls).toBe(4);
    },
  );

  it(
    "flags the first pair's collection but not a doubling sample's",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const written = await readingPassOf(
        collectingOnCalls(fullGc, [DOUBLING_CALL, FIRST_PAIR_CALL]),
        "alone",
        readingSettingsOf(REPSET, NO_FILL),
      );

      expect(written.flaggedPairs).toBe(1);
    },
  );

  it(
    "starts the pairs of a heap-used pass at its 64 starting calls, taking no doubling sample",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const written = await readingPassOf(
        collectingOnCalls(fullGc, [DOUBLING_CALL]),
        "alone",
        readingSettingsOf("heap-used", NO_FILL),
      );

      expect(written.startCalls).toBe(PASS_CALLS);
    },
  );
});

describe("failureOf", () => {
  it.each<{ thrown: Error; expected: string }>([
    { thrown: new MeasureError("fn", new RangeError("banana")), expected: "fn: banana" },
    { thrown: new CalibrationError("banana"), expected: "calibration: banana" },
    { thrown: new RangeError("banana"), expected: "child: banana" },
  ])("files a $thrown.name under $expected", ({ thrown, expected }) => {
    const failure = failureOf(thrown);

    expect(failure).toBe(expected);
  });
});
