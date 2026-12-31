import { describe, expect, it, vi } from "vitest";

import type { Lifecycle } from "../../src/measure/empty-run.js";
import { type Case, measure, observedBodyRun } from "../../src/measure/measure.js";
import { failure } from "./measure-failure.js";
import { KINDS, type RecordedWorld, recordedLifecycle } from "./recorded-lifecycle.js";
import { STEP_MS, steppedClock } from "./stepped-clock.js";

/** A body cost that makes one call a full sample and ends either warmup after 16 samples, in milliseconds. */
const LONG_MS = 200;

/** A body cost of 100 clock resolutions, half of what a kept timing attempt's median needs, in milliseconds. */
const SHORT_MS = 100 * STEP_MS;

interface Recorded {
  readonly benchmark: Case<RecordedWorld>;
  /** The scripted clock; each read logs `read`. */
  readonly now: () => number;
  /** Every callback call, clock read and collection, in order. */
  readonly log: string[];
}

/**
 * Builds a benchmark on a scripted clock that logs its callbacks and clock reads in one list.
 *
 * @param kind - The benchmark's lifecycle.
 * @param costMs - What a body call costs after `collections` full collections, {@link LONG_MS}
 *   unless given.
 * @returns The benchmark, its clock and the log.
 */
function recorded(
  kind: Lifecycle,
  costMs: (collections: number) => number = () => LONG_MS,
): Recorded {
  const clock = steppedClock();
  const { setup, fn, teardown, log } = recordedLifecycle({
    thrown: { setup: undefined, fn: undefined, teardown: undefined },
    onCall: () => {
      clock.advance(0);
    },
    afterFn: () => {
      clock.advance(costMs(log.filter((entry) => entry === "collect").length));
    },
  });
  return {
    benchmark: { kind, setup, fn, teardown },
    now: () => {
      log.push("read");
      return clock.now();
    },
    log,
  };
}

/**
 * Builds a collector that answers a turn of the event loop later, logging `collect` when a full
 * collection is asked for and `answered` right before it answers.
 *
 * @param log - The list to log into.
 * @param answer - Runs in place of a normal answer; what it throws, every collection rejects with.
 * @returns The collector.
 */
function answeringLater(
  log: string[],
  answer: () => void = () => undefined,
): (options?: NodeJS.GCOptions) => Promise<void> {
  return async (options) => {
    const full = options?.type !== "minor";
    if (full) log.push("collect");
    await new Promise((resolve) => setImmediate(resolve));
    if (full) log.push("answered");
    answer();
  };
}

/** Costs {@link SHORT_MS} a call in the first timing attempt, which a calibrated count then discards. */
function shortFirstAttempt(collections: number): number {
  return collections === 1 ? SHORT_MS : LONG_MS;
}

/** What was logged while each full collection of {@link answeringLater} had yet to answer. */
function loggedWhileCollecting(log: readonly string[]): string[][] {
  return log.flatMap((entry, index) =>
    entry === "collect" ? [log.slice(index + 1, log.indexOf("answered", index))] : [],
  );
}

/**
 * Runs a recorded body alone, with no loop warmup, for the fewest samples that make a timing
 * attempt of two.
 *
 * @param fake - The benchmark and its clock.
 * @param collect - The forced collection.
 * @returns What `observedBodyRun` returned.
 * @throws MeasureError from `observedBodyRun`.
 */
function runBody(
  fake: Recorded,
  collect: () => void | Promise<void>,
): ReturnType<typeof observedBodyRun> {
  const sampling = {
    now: fake.now,
    resolutionMs: STEP_MS,
    collect,
    minTime: 0,
    minSamples: 2,
    loopWarmupMs: 0,
  };
  return observedBodyRun(fake.benchmark, sampling, { startMs: 0, endMs: 0 });
}

/** Measures a recorded benchmark on its scripted clock at a fixed count of one call per sample. */
function measureOneCall(fake: Recorded): ReturnType<typeof measure> {
  return measure(fake.benchmark, { now: fake.now, callsPerSample: 1 });
}

/** The entries of `samples` shared-state samples of `calls` body calls each. */
function sharedSamples(samples: number, calls = 1): string[] {
  const sample = ["read", ...Array.from({ length: calls }, () => "fn 0"), "read"];
  return Array.from({ length: samples }, () => sample).flat();
}

/** The entries of a collection and the shared-state timing attempt of two samples after it. */
function sharedAttempt(calls: number): string[] {
  return ["collect", "read", ...sharedSamples(2, calls), "read", "read"];
}

/** The entries of the per-call samples of one call each on states `first` to `last`. */
function perCallSamples(first: number, last: number): string[] {
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const id = first + index;
    return [`setup ${id}`, "read", `fn ${id}`, "read", `teardown ${id}`, "read"];
  }).flat();
}

describe("measure", () => {
  describe("when the collection answers later", () => {
    it("runs nothing of a run or of its empty body until the collection has answered", async () => {
      const fake = recorded("sharedState");
      vi.stubGlobal("gc", answeringLater(fake.log));

      await measureOneCall(fake);

      expect(loggedWhileCollecting(fake.log)).toStrictEqual([[], []]);
    });

    it("runs nothing until the collection before a second timing attempt has answered", async () => {
      const fake = recorded("sharedState", shortFirstAttempt);

      await runBody(fake, answeringLater(fake.log));

      expect(loggedWhileCollecting(fake.log)).toStrictEqual([[], []]);
    });

    it("collects on one per-call state, torn down before the first timed sample", async () => {
      const fake = recorded("perCall");
      vi.stubGlobal("gc", answeringLater(fake.log));

      await measureOneCall(fake);

      // State 0 is the synchronous check's and warmup's 16 samples take one each.
      const calls = fake.log.filter((entry) => entry !== "read");
      const collectedAt = calls.indexOf("collect");
      expect(calls.slice(collectedAt - 2, collectedAt + 4)).toStrictEqual([
        "setup 17",
        "fn 17",
        "collect",
        "answered",
        "teardown 17",
        "setup 18",
      ]);
    });
  });

  describe("when a collection that answers later fails", () => {
    it.each(KINDS)(
      "rejects a %s run in phase child, the collection's error as cause, with every state torn down once",
      async (kind) => {
        const fake = recorded(kind);
        const collectorError = new Error("durian");
        const reject = (): void => {
          throw collectorError;
        };
        vi.stubGlobal("gc", answeringLater(fake.log, reject));

        const error = await failure(measureOneCall(fake));

        expect(error.phase).toBe("child");
        expect(error.cause).toBe(collectorError);
        const callsOf = (callback: string): string[] =>
          fake.log
            .filter((entry) => entry.startsWith(callback))
            .map((entry) => entry.slice(callback.length + 1));
        expect(callsOf("teardown")).toStrictEqual(callsOf("setup"));
      },
    );
  });

  describe("when the collection answers at once", () => {
    it("starts timing a run and its empty body before a promise callback queued at the collection runs", async () => {
      const fake = recorded("sharedState");
      vi.stubGlobal("gc", (options?: NodeJS.GCOptions) => {
        if (options?.type === "minor") return;
        fake.log.push("collect");
        void Promise.resolve().then(() => fake.log.push("turn"));
      });

      await measureOneCall(fake);

      // The six entries after a collection reach past the first timed sample's start.
      const following = fake.log.flatMap((entry, index) =>
        entry === "collect" ? [fake.log.slice(index + 1, index + 7)] : [],
      );
      expect(following).toHaveLength(2);
      expect(following.flat()).not.toContain("turn");
    });
  });
});

describe("observedBodyRun", () => {
  describe("when the collection answers at once", () => {
    const SHARED_WARMUP = ["setup 0", "fn 0", "read", ...sharedSamples(16), "read"];
    const PER_CALL_WARMUP = ["setup 0", "fn 0", "teardown 0", "read", ...perCallSamples(1, 16)];
    const PER_CALL_COLLECTION = ["setup 17", "fn 17", "collect", "teardown 17"];

    it.each([
      {
        kind: "sharedState",
        expected: [...SHARED_WARMUP, ...sharedAttempt(1), ...sharedAttempt(2), "teardown 0"],
      },
      {
        kind: "perCall",
        expected: [...PER_CALL_WARMUP, ...PER_CALL_COLLECTION, "read", ...perCallSamples(18, 19)],
      },
    ] as const)(
      "keeps the order of callbacks, clock reads and collections of a $kind run",
      async ({ kind, expected }) => {
        const fake = recorded(kind, shortFirstAttempt);
        const collect = (): void => {
          fake.log.push("collect");
        };

        await runBody(fake, collect);

        expect(fake.log).toStrictEqual(expected);
      },
    );
  });
});
