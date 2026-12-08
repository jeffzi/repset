import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type CollectionDetector, sampledHeapReading } from "../../dist/child.js";
import { type Case, DEFAULT_MIN_SAMPLES } from "../../dist/measure/measure.js";
import {
  countingFlaggedPairs,
  passReadingOf,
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
    const counting = countingFlaggedPairs(detectorCounting(counts));
    const detector = await counting.detector();

    const returned = counts.map(() => {
      detector.start();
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
