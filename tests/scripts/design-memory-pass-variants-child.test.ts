import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type CollectionDetector, sampledHeapReading } from "../../dist/child.js";
import { type Case, DEFAULT_MIN_SAMPLES } from "../../dist/measure/measure.js";
import {
  countingFlaggedPairs,
  passReadingOf,
  readingPassOf,
  readingSettingsOf,
  settingsOf,
} from "../../scripts/design/memory/memory-pass-variants-child.js";
import { property } from "../../src/utils.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { enabledGc } from "../measure/fixtures.js";

const REPSET = "repset";

const NO_COLLECTION = "no-collection";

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
      detector.start();
      if (index % 2 === 0) bodyCalls += 1;
      return detector.stop();
    });

    expect({ returned, flagged: counting.flaggedPairs() }).toStrictEqual({
      returned: counts,
      flagged: 3,
    });
  });
});

/** A collector that logs into `collections` each call as `minor` or `full`. */
function loggingCollector(collections: string[]): NodeJS.GCFunction {
  return (options?: NodeJS.GCOptions | boolean) => {
    collections.push(property(options, "type") === "minor" ? "minor" : "full");
    return Promise.resolve();
  };
}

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
});

describe("readingSettingsOf", () => {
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
});

/** A shared-state body allocating 10 000 two-field objects per call, past the default budget at 64 calls. */
function objectsBody(): Case<unknown> {
  return {
    kind: "sharedState",
    setup: () => undefined,
    fn: () => Array.from({ length: 10_000 }, (_, index) => ({ index, next: index + 1 })),
  };
}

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
    vi.stubGlobal("gc", () => {
      fullGc();
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it(
    "starts heap-used at 64 calls on a body past the byte budget",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const written = await readingPassOf(
        objectsBody(),
        "alone",
        readingSettingsOf("heap-used", "0"),
      );

      expect(written.startCalls).toBe(64);
    },
  );

  it(
    "reports the calls the pairs started at, not those of a doubling sample a collection ended",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const written = await readingPassOf(
        collectingOnCalls(fullGc, [DOUBLING_CALL]),
        "alone",
        readingSettingsOf(REPSET, "0"),
      );

      expect(written.startCalls).toBe(4);
    },
  );

  it.each([
    { collected: "only a doubling sample", collectAt: [DOUBLING_CALL], flaggedPairs: 0 },
    {
      collected: "a doubling sample and the first pair's body sample",
      collectAt: [DOUBLING_CALL, FIRST_PAIR_CALL],
      flaggedPairs: 1,
    },
  ])(
    "counts $flaggedPairs flagged pairs when a collection lands in $collected",
    { timeout: SPAWN_TIMEOUT_MS },
    async ({ collectAt, flaggedPairs }) => {
      const written = await readingPassOf(
        collectingOnCalls(fullGc, collectAt),
        "alone",
        readingSettingsOf(REPSET, "0"),
      );

      expect(written.flaggedPairs).toBe(flaggedPairs);
    },
  );
});
