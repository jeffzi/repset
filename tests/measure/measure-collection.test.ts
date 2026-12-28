import { describe, expect, it, vi } from "vitest";

import { type Case, measure, observedBodyRun } from "../../src/measure/measure.js";
import { failure } from "./measure-failure.js";
import { type RecordedWorld, recordedLifecycle } from "./recorded-lifecycle.js";
import { STEP_MS, steppedClock } from "./stepped-clock.js";

const KINDS = ["sharedState", "perCall"] as const;
type Kind = (typeof KINDS)[number];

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
function recorded(kind: Kind, costMs: (collections: number) => number = () => LONG_MS): Recorded {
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
 * @param callsPerSample - The fixed count; calibrated when absent.
 * @returns What `observedBodyRun` returned.
 * @throws MeasureError from `observedBodyRun`.
 */
function runBody(
  fake: Recorded,
  collect: () => void | Promise<void>,
  callsPerSample?: number,
): ReturnType<typeof observedBodyRun> {
  const sampling = {
    now: fake.now,
    resolutionMs: STEP_MS,
    collect,
    callsPerSample,
    minTime: 0,
    minSamples: 2,
    loopWarmupMs: 0,
  };
  return observedBodyRun(fake.benchmark, sampling, { startMs: 0, endMs: 0 });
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
    it.each(KINDS)(
      "runs nothing of a %s run or of its empty body until the collection has answered",
      async (kind) => {
        const fake = recorded(kind);
        vi.stubGlobal("gc", answeringLater(fake.log));

        await measure(fake.benchmark, { now: fake.now, callsPerSample: 1 });

        expect(loggedWhileCollecting(fake.log)).toStrictEqual([[], []]);
      },
    );

    it("runs nothing until the collection before a second timing attempt has answered", async () => {
      const fake = recorded("sharedState", shortFirstAttempt);

      const { run } = await runBody(fake, answeringLater(fake.log));

      expect(run.timingAttemptCount).toBe(2);
      expect(loggedWhileCollecting(fake.log)).toStrictEqual([[], []]);
    });

    it("collects on one per-call state, torn down before the first timed sample", async () => {
      const fake = recorded("perCall");
      vi.stubGlobal("gc", answeringLater(fake.log));

      await measure(fake.benchmark, { now: fake.now, callsPerSample: 1 });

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

        const error = await failure(measure(fake.benchmark, { now: fake.now, callsPerSample: 1 }));

        expect(error.phase).toBe("child");
        expect(error.cause).toBe(collectorError);
        const callsOf = (callback: string): string[] =>
          fake.log.flatMap((entry) =>
            entry.startsWith(callback) ? [entry.split(" ")[1] ?? ""] : [],
          );
        expect(callsOf("teardown")).toStrictEqual(callsOf("setup"));
      },
    );

    it.each(KINDS)(
      "attaches what a %s run's teardown then throws as teardownError",
      async (kind) => {
        const fake = recorded(kind);
        const teardownError = new Error("cherry");
        let failed = false;
        const reject = (): void => {
          failed = true;
          throw new Error("durian");
        };
        vi.stubGlobal("gc", answeringLater(fake.log, reject));
        const teardown = (world: RecordedWorld): void => {
          if (failed) throw teardownError;
          fake.benchmark.teardown?.(world);
        };

        const error = await failure(
          measure({ ...fake.benchmark, teardown }, { now: fake.now, callsPerSample: 1 }),
        );

        expect(error.phase).toBe("child");
        expect(error.teardownError?.cause).toBe(teardownError);
      },
    );

    it("rejects in phase child, the collection's error as cause, when only the empty body's fails", async () => {
      const fake = recorded("sharedState");
      const collectorError = new Error("durian");
      // A shared-state run tears its state down before the empty body runs.
      const reject = (): void => {
        if (fake.log.includes("teardown 0")) throw collectorError;
      };
      vi.stubGlobal("gc", answeringLater(fake.log, reject));

      const error = await failure(measure(fake.benchmark, { now: fake.now, callsPerSample: 1 }));

      expect(error.phase).toBe("child");
      expect(error.cause).toBe(collectorError);
    });
  });

  describe("when the collection answers at once", () => {
    it.each(KINDS)(
      "starts timing a %s run and its empty body before a promise callback queued at the collection runs",
      async (kind) => {
        const fake = recorded(kind);
        vi.stubGlobal("gc", (options?: NodeJS.GCOptions) => {
          if (options?.type === "minor") return;
          fake.log.push("collect");
          void Promise.resolve().then(() => fake.log.push("turn"));
        });

        await measure(fake.benchmark, { now: fake.now, callsPerSample: 1 });

        // The six entries after a collection reach past the first timed sample's start.
        const following = fake.log.flatMap((entry, index) =>
          entry === "collect" ? [fake.log.slice(index + 1, index + 7)] : [],
        );
        expect(following).toHaveLength(2);
        expect(following.flat()).not.toContain("turn");
      },
    );
  });
});

describe("observedBodyRun", () => {
  describe("when the collection answers at once", () => {
    const SHARED_WARMUP = ["setup 0", "fn 0", "read", ...sharedSamples(16), "read"];
    const PER_CALL_WARMUP = ["setup 0", "fn 0", "teardown 0", "read", ...perCallSamples(1, 16)];
    const PER_CALL_COLLECTION = ["setup 17", "fn 17", "collect", "teardown 17"];
    const PER_CALL_RUN = [
      ...PER_CALL_WARMUP,
      ...PER_CALL_COLLECTION,
      "read",
      ...perCallSamples(18, 19),
    ];

    it.each([
      {
        kind: "sharedState",
        count: "fixed",
        callsPerSample: 1,
        expected: [...SHARED_WARMUP, ...sharedAttempt(1), "teardown 0"],
      },
      {
        kind: "sharedState",
        count: "calibrated",
        callsPerSample: undefined,
        expected: [...SHARED_WARMUP, ...sharedAttempt(1), ...sharedAttempt(2), "teardown 0"],
      },
      { kind: "perCall", count: "fixed", callsPerSample: 1, expected: PER_CALL_RUN },
      { kind: "perCall", count: "calibrated", callsPerSample: undefined, expected: PER_CALL_RUN },
    ] as const)(
      "keeps the order of callbacks, clock reads and collections of a $kind run at a $count count",
      async ({ kind, callsPerSample, expected }) => {
        const fake = recorded(kind, shortFirstAttempt);
        const collect = (): void => {
          fake.log.push("collect");
        };

        await runBody(fake, collect, callsPerSample);

        expect(fake.log).toStrictEqual(expected);
      },
    );
  });
});
