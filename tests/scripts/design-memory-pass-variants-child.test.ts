import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { sampledHeapReading } from "../../dist/child.js";
import { type Case, collectGarbage, DEFAULT_MIN_SAMPLES } from "../../dist/measure/measure.js";
import type { CollectionDetector } from "../../dist/measure/memory-pairs.js";
import {
  countingFlaggedPairs,
  passReadingOf,
  readingPassOf,
  readingSettingsOf,
  settingsOf,
} from "../../scripts/design/memory/memory-pass-variants-child.js";
import { loggingCollector, enabledGc } from "../garbage-collector.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { wordsInOrder } from "../words-in-order.js";

const REPSET = "repset";

const NO_COLLECTION = "no-collection";

/** The fill that allocates no filler bytes before each sample. */
const NO_FILL = "0";

/** The collections repset's forced collection makes, logged by running it on a logging collector. */
function repsetCollections(): string[] {
  const collections: string[] = [];
  collectGarbage(loggingCollector(collections));
  return collections;
}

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
  /** The collections each of five pairs' body and empty samples count: pairs 2, 3 and 4 hold one. */
  const COUNTS = [0, 0, 2, 0, 0, 1, 1, 1, 0, 0];

  it("counts a pair flagged when its body sample or its empty sample counted a collection", async () => {
    let bodyCalls = 0;
    const counting = countingFlaggedPairs(detectorCounting(COUNTS), () => bodyCalls);
    const detector = await counting.detector();

    for (const index of COUNTS.keys()) {
      detector.start();
      if (index % 2 === 0) bodyCalls += 1;
      detector.stop();
    }

    expect(counting.flaggedPairs()).toBe(3);
  });
});

describe("settingsOf", () => {
  it.each([
    { variant: REPSET, collected: repsetCollections() },
    { variant: NO_COLLECTION, collected: [] },
  ])(
    "collects before a sample of the collection pass as $collected for $variant",
    ({ variant, collected }) => {
      const collections: string[] = [];

      settingsOf("collection", variant).collect(loggingCollector(collections));

      expect(collections).toStrictEqual(collected);
    },
  );

  it("starts the start pass at the variant's calls", () => {
    const settings = settingsOf("start", "8");

    expect(settings.startCalls).toBe(8);
  });

  it("collects before each sample of the start pass as repset does", () => {
    const collections: string[] = [];

    settingsOf("start", "8").collect(loggingCollector(collections));

    expect(collections).toStrictEqual(repsetCollections());
  });

  it.each([
    { measureName: "collection", variant: "banana" },
    { measureName: "start", variant: "banana" },
    { measureName: "banana", variant: "8" },
  ])(
    "throws naming $measureName and $variant when either is not known",
    ({ measureName, variant }) => {
      expect(() => settingsOf(measureName, variant)).toThrow(wordsInOrder(variant, measureName));
    },
  );
});

describe("readingSettingsOf", () => {
  it.each(["-1", "1.5"])("throws naming a fill of %j", (fill) => {
    expect(() => readingSettingsOf(REPSET, fill)).toThrow(fill);
  });

  it("throws for an empty fill", () => {
    expect(() => readingSettingsOf(REPSET, "")).toThrow(Error);
  });

  it("reads a heap-used sample as the change in heapUsed between its start and stop", async () => {
    const usage = { rss: 0, heapTotal: 0, external: 0, arrayBuffers: 0 };
    vi.spyOn(process, "memoryUsage")
      .mockReturnValueOnce({ ...usage, heapUsed: 100 })
      .mockReturnValueOnce({ ...usage, heapUsed: 350 });
    const reading = await readingSettingsOf("heap-used", NO_FILL).reading();
    reading.start();

    const read = reading.stop();

    expect(read).toBe(250);
  });

  it("throws naming a variant that is not known", () => {
    expect(() => readingSettingsOf("banana", NO_FILL)).toThrow(/\bbanana\b/u);
  });

  it("allocates before each sample a young filler of the fill's bytes", async () => {
    const reading = await sampledHeapReading();
    onTestFinished(() => reading.end?.());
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
    ).rejects.toThrow(wordsInOrder("banana"));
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

  it(
    "for after-timing, runs repset's timing of the body before the pass's first collection",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const body = countingBody();
      let callsBeforePass = 0;

      await readingPassOf(body.benchmark, "after-timing", {
        ...readingSettingsOf(REPSET, NO_FILL),
        collect: () => {
          callsBeforePass ||= body.calls();
        },
      });

      expect(callsBeforePass).toBeGreaterThanOrEqual(DEFAULT_MIN_SAMPLES);
    },
  );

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
});
