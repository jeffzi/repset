import { queryObjects } from "node:v8";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { type Case, measure, observedBodyRun } from "../../src/measure/measure.js";
import { CalibrationError, WARMUP_MIN_SAMPLES } from "../../src/measure/sampler.js";
import { enabledGc } from "../garbage-collector.js";
import { stubGlobals } from "../stub-globals.js";
import { trappedProxy } from "../thrown-values.js";
import { wordsInOrder } from "../words-in-order.js";
import { failure } from "./measure-failure.js";
import { type Failures, type RecordedWorld, recordedLifecycle } from "./recorded-lifecycle.js";
import {
  type Scripted,
  SKEWED_SHARED_STATE_BODY,
  SKEWED_SHARED_STATE_READ,
  type Spiked,
  STEP_MS,
  skewedBench,
  steppedClock,
} from "./stepped-clock.js";

// ---------------------------------------------------------------------------
// Scripted clocks and benchmark builders
// ---------------------------------------------------------------------------

const KINDS = ["sharedState", "perCall"] as const;
type Kind = (typeof KINDS)[number];

/** What the body of {@link bench} costs a call, in milliseconds. */
const BODY_MS = 100;

interface BenchOptions {
  readonly fails?: Failures;
  readonly returns?: () => unknown;
  readonly teardownThrows?: unknown;
  /** The call, counted from zero per callback, at which setup or teardown returns a thenable. */
  readonly thenableAt?: { readonly setup?: number; readonly teardown?: number };
  /** The call, counted from zero, at which teardown returns a value whose `then` read throws. */
  readonly raisingThenAt?: { readonly teardown?: number };
  /** The scripted clock's resolution in milliseconds, {@link STEP_MS} when absent. */
  readonly stepMs?: number;
}

interface Bench {
  readonly benchmark: Case<RecordedWorld>;
  readonly now: () => number;
  readonly log: string[];
  readonly live: Set<RecordedWorld>;
  readonly setupError: Error;
  readonly fnError: string;
  readonly teardownError: unknown;
  readonly thenReadError: Error;
}

// oxlint-disable-next-line unicorn/no-thenable -- a thenable setup or teardown result is the input under test
const PENDING_THENABLE = { then: (): number => 0 };

/** Gives `value` a `then` property whose read throws `error`, and returns it. */
function withRaisingThen<T extends object>(value: T, error: Error): T {
  // oxlint-disable-next-line unicorn/no-thenable -- a then read that throws is the input under test
  return Object.defineProperty(value, "then", {
    get: () => {
      throw error;
    },
  });
}

/**
 * Builds a benchmark on a scripted clock: setup, fn and teardown log themselves, the body charges
 * {@link BODY_MS} per call, and a clock read that directly follows another read finds the clock one resolution on.
 * Stubs `globalThis.gc` with a no-op.
 *
 * @param kind - The benchmark's lifecycle.
 * @param options - Which calls throw, what the body returns, the value
 *   the teardown throws, the calls at which setup or teardown return a thenable, the call at which
 *   teardown returns a value whose `then` read throws, and the clock's resolution.
 * @returns The benchmark, its scripted clock, and the logs the tests read.
 */
function bench(kind: Kind, options: BenchOptions = {}): Bench {
  const { fails = {}, returns = () => undefined, thenableAt = {}, raisingThenAt = {} } = options;
  const { stepMs = STEP_MS } = options;
  const clock = steppedClock(() => stepMs);
  const setupError = new Error("banana");
  const fnError = "apple";
  const teardownError = "teardownThrows" in options ? options.teardownThrows : { name: "cherry" };
  const thenReadError = new Error("grape");
  const lifecycle = recordedLifecycle({
    failAt: fails,
    thrown: { setup: setupError, fn: fnError, teardown: teardownError },
    world: (id) => (id === thenableAt.setup ? { id, ...PENDING_THENABLE } : { id }),
    onCall: () => {
      clock.advance(0);
    },
    afterFn: () => {
      clock.advance(BODY_MS);
      return returns();
    },
    afterTeardown: (call) => {
      if (call === raisingThenAt.teardown) return withRaisingThen({}, thenReadError);
      return call === thenableAt.teardown ? PENDING_THENABLE : undefined;
    },
  });
  const benchmark: Case<RecordedWorld> = {
    kind,
    setup: lifecycle.setup,
    fn: lifecycle.fn,
    teardown: lifecycle.teardown,
  };
  vi.stubGlobal("gc", () => undefined);
  return {
    benchmark,
    now: clock.now,
    log: lifecycle.log,
    live: lifecycle.live,
    setupError,
    fnError,
    teardownError,
    thenReadError,
  };
}

/** Measures a benchmark on its scripted clock at a fixed count of one call per sample. */
function run(fake: Bench): ReturnType<typeof measure> {
  return measure(fake.benchmark, { now: fake.now, callsPerSample: 1 });
}

/**
 * Measures a per-call benchmark whose setup returns `undefined`, as `run` does: the fake's
 * callbacks still run and log, its world kept aside instead of passed as the state.
 *
 * @param fake - The benchmark whose callbacks the case calls.
 * @returns What `measure` returns.
 * @throws Error when the fake has no teardown, or a body or teardown call finds no world built.
 */
function runOnUndefined(fake: Bench): ReturnType<typeof measure> {
  const { setup, fn, teardown } = fake.benchmark;
  if (teardown === undefined) throw new Error("the fake has no teardown");
  let world: RecordedWorld | undefined;
  const built = (): RecordedWorld => {
    if (world === undefined) throw new Error("no world built");
    return world;
  };
  const benchmark: Case<undefined> = {
    kind: "perCall",
    setup: () => {
      world = setup();
      return undefined;
    },
    fn: () => fn(built()),
    teardown: () => {
      teardown(built());
    },
  };
  return measure(benchmark, { now: fake.now, callsPerSample: 1 });
}

/** Collects the process's unhandled rejections until the test that called it finishes. */
function recordUnhandledRejections(): unknown[] {
  const unhandled: unknown[] = [];
  const record = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", record);
  onTestFinished(() => {
    process.off("unhandledRejection", record);
  });
  return unhandled;
}

/** The entries `callback` logged, one per call. */
function logged(log: readonly string[], callback: "setup" | "fn" | "teardown"): string[] {
  return log.filter((entry) => entry.startsWith(callback));
}

/** Stubs `globalThis.gc` with a collector that throws, and returns what it throws. */
function throwingCollector(): Error {
  const collectorError = new Error("durian");
  vi.stubGlobal("gc", () => {
    throw collectorError;
  });
  return collectorError;
}

/** The part of its run a body call of {@link stagedBody} belongs to. */
type Stage = "warmup" | "loopWarmup" | "discarded" | "kept";

/** What the body of {@link stagedBody} costs a call in each stage, in clock resolutions. */
const STAGE_STEPS: Readonly<Record<Stage, number>> = {
  warmup: 800,
  loopWarmup: 800,
  discarded: 150,
  kept: 300,
};

interface StagedOptions {
  /** Whether the first timing attempt falls short of the 200 resolutions a kept one's median needs. */
  readonly discardsFirst: boolean;
  /** Called on every body call with the stage it belongs to. */
  readonly onBody?: (stage: Stage) => void;
}

/** Stubs `globalThis.gc` to run `onFull` on each full collection once `bodyHasRun` returns true. */
function onFullCollection(bodyHasRun: () => boolean, onFull: () => void): void {
  vi.stubGlobal("gc", (options?: NodeJS.GCOptions) => {
    if (bodyHasRun() && options?.type !== "minor") onFull();
  });
}

/** A {@link stagedBody} `onBody`: collects on each `everyCallStage` call, once in `kept`. */
function forcingGcIn(everyCallStage: Stage): (stage: Stage) => void {
  const gc = enabledGc();
  let forcedInKept = false;
  return (stage) => {
    if (stage === everyCallStage) gc();
    if (stage === "kept" && !forcedInKept) {
      forcedInKept = true;
      gc();
    }
  };
}

/**
 * Builds a shared-state benchmark on a scripted clock that counts measure's full collections from
 * the body's first call.
 *
 * The body costs {@link STAGE_STEPS} resolutions a call. Warmup settles on one call per sample, and
 * one such call spans the loop warmup's 100 ms, so the first call after the first collection is the
 * whole loop warmup. From the first timing attempt on, a clock read that directly follows another
 * finds the clock 200 resolutions on, so the empty body settles on one call per sample at 200
 * resolutions, under the body's cost divided by 1.42. Stubs `globalThis.gc` with the counter.
 *
 * @param options - Whether the first timing attempt is discarded, and what each body call runs.
 * @returns The benchmark and its scripted clock.
 */
function stagedBody(options: StagedOptions): Scripted {
  let calls = 0;
  let collections = 0;
  let callsSinceCollection = 0;
  let stage: Stage = "warmup";
  const clock = steppedClock(() => (stage === "discarded" || stage === "kept" ? 200 : 1) * STEP_MS);
  const stageOfCall = (): Stage => {
    if (collections === 0) return "warmup";
    if (collections > 1) return "kept";
    if (callsSinceCollection === 1) return "loopWarmup";
    return options.discardsFirst ? "discarded" : "kept";
  };
  onFullCollection(
    () => calls > 0,
    () => {
      collections += 1;
      callsSinceCollection = 0;
    },
  );
  return {
    benchmark: {
      kind: "sharedState",
      setup: () => 0,
      fn: () => {
        calls += 1;
        callsSinceCollection += 1;
        stage = stageOfCall();
        options.onBody?.(stage);
        clock.advance(STAGE_STEPS[stage] * STEP_MS);
      },
    },
    now: clock.now,
  };
}

/**
 * Builds a shared-state benchmark whose body costs 80 times the resolution a call, on a scripted
 * clock where a read that directly follows another read finds the clock 8 times the resolution on
 * for the first 250 ms after the body's last call, and one resolution on otherwise: the empty body
 * reads slow at first, as it does when the engine compiles its loop partway through. Stubs
 * `globalThis.gc` with a no-op.
 *
 * @returns The benchmark and its scripted clock.
 */
function emptyBodyFasterAfter250Ms(): Scripted {
  let time = 1000;
  let followsRead = false;
  let lastBodyMs: number | undefined;
  vi.stubGlobal("gc", () => undefined);
  return {
    benchmark: {
      kind: "sharedState",
      setup: () => 0,
      fn: () => {
        time += 80 * STEP_MS;
        lastBodyMs = time;
        followsRead = false;
      },
    },
    now: () => {
      if (followsRead) {
        const slow = lastBodyMs !== undefined && time - lastBodyMs < 250;
        time += (slow ? 8 : 1) * STEP_MS;
      }
      followsRead = true;
      return time;
    },
  };
}

/** Builds {@link skewedBench}'s benchmark with `globalThis.gc` stubbed by a no-op. */
function skewed(kind: Kind, body: Spiked, read: Spiked): Scripted {
  vi.stubGlobal("gc", () => undefined);
  return skewedBench(kind, body, read);
}

/**
 * Builds a shared-state benchmark whose body costs `bodySteps` resolutions a call, on a scripted
 * clock that stops stepping for the empty body's timed samples: a read that directly follows
 * another read finds the clock one resolution on until the first full collection counted from the
 * body's first call, the body's, `emptyWarmupSteps` resolutions on until the second, the empty
 * run's, and unmoved from then on. The empty body's timed samples then read 0 ns. Stubs
 * `globalThis.gc` with the counter.
 *
 * @param bodySteps - The body's cost per call, in clock resolutions.
 * @param emptyWarmupSteps - How far a read that follows another moves the clock between the two
 *   collections, while the empty body warms up, in clock resolutions.
 * @returns The benchmark and its scripted clock.
 */
function stillForEmptyTiming(bodySteps: number, emptyWarmupSteps = 1): Scripted {
  let calls = 0;
  let collections = 0;
  const clock = steppedClock(() => ([1, emptyWarmupSteps][collections] ?? 0) * STEP_MS);
  onFullCollection(
    () => calls > 0,
    () => {
      collections += 1;
    },
  );
  return {
    benchmark: {
      kind: "sharedState",
      setup: () => 0,
      fn: () => {
        calls += 1;
        clock.advance(bodySteps * STEP_MS);
      },
    },
    now: clock.now,
  };
}

/** Builds a per-call benchmark on a scripted clock, with `globalThis.gc` stubbed by V8's own collector. */
function perCallOnRealGc(teardown?: () => void): Scripted {
  const clock = steppedClock();
  vi.stubGlobal("gc", enabledGc());
  const fn = (): void => {
    clock.advance(BODY_MS);
  };
  return { benchmark: { kind: "perCall", setup: () => 0, fn, teardown }, now: clock.now };
}

interface BodyRunOptions {
  readonly loopWarmupMs?: number;
}

/**
 * Runs a shared-state body of 1 ms a call, one call per sample, under the collection observer, on a
 * clock only the body moves.
 *
 * @param options - `loopWarmupMs`, `observedBodyRun`'s default unless given.
 * @returns How many samples ran between the one collection and the kept timing attempt.
 * @throws MeasureError from `observedBodyRun`.
 */
async function loopWarmupSamples(options: BodyRunOptions): Promise<number> {
  const clock = steppedClock(() => 0);
  let callsSinceCollection = 0;
  const benchmark: Case<number> = {
    kind: "sharedState",
    setup: () => 0,
    fn: () => {
      callsSinceCollection += 1;
      clock.advance(1);
    },
  };
  const sampling = {
    now: clock.now,
    resolutionMs: 2 ** -10,
    collect: () => {
      callsSinceCollection = 0;
    },
    minTime: 50,
    minSamples: 10,
    loopWarmupMs: options.loopWarmupMs,
  };

  const { run: bodyRun } = await observedBodyRun(benchmark, sampling, { startMs: 0, endMs: 0 });
  return callsSinceCollection - bodyRun.spans.length;
}

/**
 * Builds a benchmark whose warmup count passes the sampler's cap: a clock whose resolution is 1e-9
 * ms puts the cap at 20 calls per sample, and a body that moves the clock by nothing spans no clock
 * change, so warmup's first sample asks for 100 calls. Stubs `globalThis.gc` with a no-op.
 *
 * @param kind - The benchmark's kind.
 * @returns The benchmark and its scripted clock.
 */
function passesTheCap(kind: Kind): Scripted {
  const clock = steppedClock(() => 1e-9);
  vi.stubGlobal("gc", () => undefined);
  return {
    benchmark: {
      kind,
      setup: () => 0,
      fn: () => {
        clock.advance(0);
      },
    },
    now: clock.now,
  };
}

// ---------------------------------------------------------------------------
// measure, in process
// ---------------------------------------------------------------------------

describe("measure", () => {
  describe("on a shared-state benchmark", () => {
    it("builds one state", async () => {
      const fake = bench("sharedState");

      await run(fake);

      expect(logged(fake.log, "setup")).toStrictEqual(["setup 0"]);
    });
  });

  describe("on a per-call benchmark at one call per sample", () => {
    it.each([
      { when: "at once", answer: () => undefined },
      { when: "later", answer: () => Promise.resolve() },
    ])(
      "keeps only the current state reachable while timing when the collection answers $when",
      async ({ answer }) => {
        class State {
          readonly id = 0;
        }
        const clock = steppedClock();
        let callsSinceCollection = 0;
        let reachable: unknown;
        // The body's last collection is the one before timing, so the last count is a timed call's.
        vi.stubGlobal("gc", () => {
          callsSinceCollection = 0;
          return answer();
        });
        const benchmark: Case<State> = {
          kind: "perCall",
          setup: () => new State(),
          fn: () => {
            clock.advance(BODY_MS);
            callsSinceCollection += 1;
            if (callsSinceCollection === 10) reachable = queryObjects(State, { format: "count" });
          },
        };

        await measure(benchmark, { now: clock.now, callsPerSample: 1 });

        expect(reachable).toBe(1);
      },
    );
  });

  describe("when no gc is exposed", () => {
    it("rejects a benchmark in phase child before running any of its callbacks", async () => {
      const fake = bench("sharedState");
      vi.stubGlobal("gc", undefined);

      const error = await failure(run(fake));

      expect(error.phase).toBe("child");
      expect(fake.log).toStrictEqual([]);
    });
  });

  describe("when its body returns an object with a then property", () => {
    // oxlint-disable-next-line unicorn/no-thenable -- a thenable body result is the input under test
    const thenable = (): unknown => ({ then: () => 0 });

    it.each(KINDS)("ends a %s run in phase fn after one body call", async (kind) => {
      const fake = bench(kind, { returns: thenable });

      const error = await failure(run(fake));

      expect(error.phase).toBe("fn");
      expect(logged(fake.log, "fn")).toHaveLength(1);
    });

    it("leaves no rejection unhandled when the body returns a rejected promise", async () => {
      const unhandled = recordUnhandledRejections();
      const rejection = new Error("banana");
      const fake = bench("sharedState", { returns: () => Promise.reject(rejection) });

      const error = await failure(run(fake));
      await new Promise((resolve) => setImmediate(resolve));

      expect(error.phase).toBe("fn");
      expect(unhandled).not.toContain(rejection);
    });

    it("fails a run whose body returns a thenable in phase fn for the thenable when its then call throws", async () => {
      const thrown = new Error("cherry");
      const returns = (): unknown => ({
        // oxlint-disable-next-line unicorn/no-thenable -- a thenable body result is the input under test
        then: () => {
          throw thrown;
        },
      });
      const fake = bench("sharedState", { returns });

      const error = await failure(run(fake));

      expect(error.phase).toBe("fn");
      expect(error.cause).not.toBe(thrown);
    });

    it("accepts a body returning an object whose then is not a function", async () => {
      // oxlint-disable-next-line unicorn/no-thenable -- a `then` that is not a function is the input under test
      const fake = bench("sharedState", { returns: () => ({ then: "banana" }) });

      const outcome = run(fake);

      await expect(outcome).resolves.toBeDefined();
    });
  });

  describe("when its setup or teardown returns a thenable", () => {
    it.each(KINDS)("fails a %s run whose setup returns a thenable in phase setup", async (kind) => {
      const fake = bench(kind, { thenableAt: { setup: 0 } });

      const error = await failure(run(fake));

      expect(error.phase).toBe("setup");
    });

    it.each(KINDS)(
      "tears down the thenable state a %s run's setup returned, once",
      async (kind) => {
        const fake = bench(kind, { thenableAt: { setup: 0 } });

        await failure(run(fake));

        expect(fake.log.filter((entry) => entry === "teardown 0")).toStrictEqual(["teardown 0"]);
      },
    );

    const TEARDOWN_THENABLE_CASES = [
      { kind: "sharedState", when: "its one teardown" },
      { kind: "perCall", when: "the check's teardown" },
    ] as const;

    it.each(TEARDOWN_THENABLE_CASES)(
      "fails a $kind run in phase teardown when $when returns a thenable",
      async ({ kind }) => {
        const fake = bench(kind, { thenableAt: { teardown: 0 } });

        const error = await failure(run(fake));

        expect(error.phase).toBe("teardown");
      },
    );

    it.each(TEARDOWN_THENABLE_CASES)(
      "tears a $kind run's state down once when $when returns a thenable",
      async ({ kind }) => {
        const fake = bench(kind, { thenableAt: { teardown: 0 } });

        await failure(run(fake));

        expect(fake.log.filter((entry) => entry === "teardown 0")).toHaveLength(1);
      },
    );
  });

  describe("when reading then on its teardown's return value throws", () => {
    it("fails a shared-state run in phase teardown with the read's error as cause", async () => {
      const fake = bench("sharedState", { raisingThenAt: { teardown: 0 } });

      const error = await failure(run(fake));

      expect(error.phase).toBe("teardown");
      expect(error.cause).toBe(fake.thenReadError);
    });
  });

  describe("when a callback or the collector throws", () => {
    // Each callback's calls count from zero: call 0 belongs to the synchronous-body check, and the
    // warmup samples that follow it take one call each.
    describe("when the setup throws", () => {
      it.each(KINDS)(
        "rejects a %s run in phase setup with the thrown value itself as cause",
        async (kind) => {
          const fake = bench(kind, { fails: { setup: 0 } });

          const error = await failure(run(fake));

          expect(error.phase).toBe("setup");
          expect(error.cause).toBe(fake.setupError);
        },
      );
    });

    describe("when the body throws in warmup", () => {
      it("tears down every state a per-call run built", async () => {
        const fake = bench("perCall", { fails: { fn: 5 } });

        await failure(run(fake));

        expect(fake.live.size).toBe(0);
        expect(logged(fake.log, "teardown")).toHaveLength(logged(fake.log, "setup").length);
      });
    });

    describe("when a teardown throws after the body succeeded", () => {
      it.each([
        { kind: "sharedState", when: "the one teardown throws", fails: { teardown: 0 } },
        { kind: "perCall", when: "the check's teardown throws", fails: { teardown: 0 } },
        { kind: "perCall", when: "a warmup teardown throws", fails: { teardown: 2 } },
      ] as const)(
        "rejects a $kind run in phase teardown with the teardown's value as cause when $when",
        async ({ kind, fails }) => {
          const fake = bench(kind, { fails });

          const error = await failure(run(fake));

          expect(error.phase).toBe("teardown");
          expect(error.cause).toBe(fake.teardownError);
        },
      );

      // Teardown call n releases state n, and a teardown call that does not throw drops its state
      // from the live set: a second teardown of the state that threw would drop it too.
      it("leaves alive only the state whose teardown threw", async () => {
        const fails = { teardown: 2 };
        const fake = bench("perCall", { fails });

        await failure(run(fake));

        expect([...fake.live].map((world) => world.id)).toStrictEqual([fails.teardown]);
      });
    });

    describe("when a per-call setup returns undefined and the body throws in warmup", () => {
      it("rejects a per-call run in phase fn", async () => {
        const fake = bench("perCall", { fails: { fn: 5 } });

        const error = await failure(runOnUndefined(fake));

        expect(error.phase).toBe("fn");
      });

      it("tears down every state a per-call run built", async () => {
        const fake = bench("perCall", { fails: { fn: 5 } });

        await failure(runOnUndefined(fake));

        expect(fake.live.size).toBe(0);
      });
    });

    const BODY_AND_CLEANUP_FAILURES = [
      { kind: "sharedState", fails: { fn: 5, teardown: 0 } },
      { kind: "perCall", fails: { fn: 5, teardown: 5 } },
    ] as const;

    describe("when the body throws and the cleanup's teardown throws too", () => {
      it.each(BODY_AND_CLEANUP_FAILURES)(
        "rejects a $kind run in phase fn with the body's value as cause",
        async ({ kind, fails }) => {
          const fake = bench(kind, { fails });

          const error = await failure(run(fake));

          expect(error.phase).toBe("fn");
          expect(error.cause).toBe(fake.fnError);
        },
      );

      it.each(BODY_AND_CLEANUP_FAILURES)(
        "keeps the cleanup's teardown failure on a $kind run's error in phase teardown, the teardown's value as cause",
        async ({ kind, fails }) => {
          const fake = bench(kind, { fails });

          const error = await failure(run(fake));

          expect(error.teardownError?.phase).toBe("teardown");
          expect(error.teardownError?.cause).toBe(fake.teardownError);
        },
      );

      it("keeps a teardown failure that throws null on the body's error, null as cause", async () => {
        const fake = bench("perCall", {
          fails: { fn: 5, teardown: 5 },
          teardownThrows: null,
        });

        const error = await failure(run(fake));

        expect(error.teardownError?.cause).toBeNull();
      });
    });

    it("keeps the cleanup's teardown failure on a per-call run whose body fails with a MeasureError", async () => {
      const fake = bench("perCall", { returns: () => PENDING_THENABLE, fails: { teardown: 0 } });

      const error = await failure(run(fake));

      expect(error.phase).toBe("fn");
      expect(error.teardownError?.cause).toBe(fake.teardownError);
    });

    describe("when the collector throws", () => {
      it("rejects a shared-state run whose cleanup's teardown throws too in phase child, the collector's value as cause", async () => {
        const fake = bench("sharedState", { fails: { teardown: 0 } });
        const collectorError = throwingCollector();

        const error = await failure(run(fake));

        expect(error.phase).toBe("child");
        expect(error.cause).toBe(collectorError);
      });

      it("rejects a run in phase child, the collector's value as cause, when only the empty body's collection throws", async () => {
        const fake = bench("sharedState");
        const collectorError = new Error("durian");
        // A shared-state run tears its state down once its body's run is over, so only the empty
        // body's collection finds the teardown logged.
        vi.stubGlobal("gc", () => {
          if (logged(fake.log, "teardown").length > 0) throw collectorError;
        });

        const error = await failure(run(fake));

        expect(error.phase).toBe("child");
        expect(error.cause).toBe(collectorError);
      });
    });

    it("rejects a run whose body throws a value whose instanceof check throws in phase fn, that value as cause", async () => {
      const trapped = trappedProxy();
      vi.stubGlobal("gc", () => undefined);
      const benchmark: Case<number> = {
        kind: "sharedState",
        setup: () => 0,
        fn: () => {
          // oxlint-disable-next-line typescript/only-throw-error -- a thrown value whose instanceof check throws is the input under test
          throw trapped;
        },
      };

      const error = await failure(measure(benchmark, { now: steppedClock().now }));

      expect(error.phase).toBe("fn");
      expect(error.cause).toBe(trapped);
    });
  });

  describe("when comparing the body with the empty body", () => {
    // A per-call body costs its steps a call, 100 resolutions more every 500th call; the per-call
    // empty body reads one resolution a call, 4000 more every 4000th read: the means rise, the
    // median samples stay on 125000 ns per empty call.
    const PER_CALL_EMPTY = { steps: 1, every: 4000, extra: 4000 };

    // WebKit is told apart from Chromium by its navigator's vendor, as `runningRuntime` reads it.
    const WEBKIT = { process: undefined, navigator: { vendor: "Apple Computer, Inc." } };

    describe("at a fixed count", () => {
      it("returns the ratio to the empty body as it reads once 250 ms of the empty body's warmup have passed", async () => {
        const scripted = emptyBodyFasterAfter250Ms();

        const result = await measure(scripted.benchmark, { now: scripted.now, callsPerSample: 1 });

        expect(result.checks.ratioToEmptyBody).toBe(80);
      });

      it("fails a per-call run whose ratio of means is under 1.42 while its ratio of medians reaches 1.51, naming both means", async () => {
        const { benchmark, now } = skewed(
          "perCall",
          { steps: 2, every: 500, extra: 100 },
          PER_CALL_EMPTY,
        );

        const error = await failure(measure(benchmark, { now, callsPerSample: 200 }));

        expect(error.phase).toBe("optimized-away");
        expect(error.message).toMatch(/274414\.063[^]*398437\.5|398437\.5[^]*274414\.063/);
      });

      it("passes a per-call run whose ratio of means reaches 1.42 though under 1.51, returning the ratio of means", async () => {
        const { benchmark, now } = skewed(
          "perCall",
          { steps: 1.45, every: 1, extra: 0 },
          { steps: 1, every: 1, extra: 0 },
        );

        const result = await measure(benchmark, { now, callsPerSample: 200 });

        expect(result.checks.ratioToEmptyBody).toBeCloseTo(1.45);
      });

      it("fails a shared-state run whose ratio of means is under 1.42 while its ratio of medians reaches it, naming both means", async () => {
        const { benchmark, now } = skewed(
          "sharedState",
          SKEWED_SHARED_STATE_BODY,
          SKEWED_SHARED_STATE_READ,
        );

        const error = await failure(measure(benchmark, { now, callsPerSample: 1 }));

        expect(error.phase).toBe("optimized-away");
        expect(error.message).toMatch(/42500000[^]*32617187\.5|32617187\.5[^]*42500000/);
      });

      it("passes a shared-state run in WebKit whose ratio of means reaches 1.42 though under 6.86", async () => {
        const body = { steps: 300, every: 1, extra: 0 };
        const { benchmark, now } = skewed("sharedState", body, { ...body, steps: 200 });
        stubGlobals(WEBKIT);

        const result = await measure(benchmark, { now, callsPerSample: 1 });

        expect(result.checks.ratioToEmptyBody).toBe(1.5);
      });

      it("fails a run whose empty body and body both read 0 ns in phase optimized-away", async () => {
        const { benchmark, now } = stillForEmptyTiming(0);

        const error = await failure(measure(benchmark, { now, callsPerSample: 1 }));

        expect(error.phase).toBe("optimized-away");
      });
    });

    describe("at a calibrated count", () => {
      it.each([
        { runtime: "on Node", globals: {} },
        { runtime: "in WebKit", globals: WEBKIT },
      ])(
        "passes a per-call run $runtime whose ratio of medians reaches 1.51 while its ratio of means is under 1.42, returning the ratio of medians",
        async ({ globals }) => {
          const body = { steps: 2, every: 500, extra: 100 };
          const { benchmark, now } = skewed("perCall", body, PER_CALL_EMPTY);
          stubGlobals(globals);

          const result = await measure(benchmark, { now });

          expect(result.checks.ratioToEmptyBody).toBe(2);
        },
      );

      it("fails a per-call run whose ratio of medians is under 1.51 in phase optimized-away, naming both medians", async () => {
        const { benchmark, now } = skewed(
          "perCall",
          { steps: 1.5, every: 500, extra: 100 },
          PER_CALL_EMPTY,
        );

        const error = await failure(measure(benchmark, { now }));

        expect(error.phase).toBe("optimized-away");
        expect(error.message).toMatch(/187500[^]*125000|125000[^]*187500/);
      });

      it("passes a shared-state run in Chromium whose ratio of medians reaches 1.42 while its ratio of means is under it, returning the ratio of medians", async () => {
        const { benchmark, now } = skewed(
          "sharedState",
          SKEWED_SHARED_STATE_BODY,
          SKEWED_SHARED_STATE_READ,
        );
        // Chromium is told apart from Node by a missing `process`, as `runningRuntime` reads it.
        stubGlobals({ process: undefined });

        const result = await measure(benchmark, { now });

        expect(result.checks.ratioToEmptyBody).toBe(1.7);
      });

      // The body costs 260 resolutions a call against the empty body's median read of 200.
      it("fails a shared-state run on Node whose ratio of medians is under 1.42 in phase optimized-away, naming both medians", async () => {
        const { benchmark, now } = skewed(
          "sharedState",
          { steps: 260, every: 1, extra: 0 },
          SKEWED_SHARED_STATE_READ,
        );

        const error = await failure(measure(benchmark, { now }));

        expect(error.phase).toBe("optimized-away");
        expect(error.message).toMatch(/32500000[^]*25000000|25000000[^]*32500000/);
      });

      // Against the empty body's median read of 200 resolutions, 1360 a call is 6.8 times it and 1372
      // is 6.86 times it.
      it("fails a shared-state run in WebKit whose ratio of medians is under 6.86 in phase optimized-away, naming both medians and the limit", async () => {
        const body = { steps: 1360, every: 1, extra: 0 };
        const { benchmark, now } = skewed("sharedState", body, SKEWED_SHARED_STATE_READ);
        stubGlobals(WEBKIT);

        const error = await failure(measure(benchmark, { now }));

        expect(error.phase).toBe("optimized-away");
        expect(error.message).toMatch(/170000000[^]*25000000|25000000[^]*170000000/);
        expect(error.message).toContain("6.86");
      });

      it("passes a shared-state run in WebKit whose ratio of medians is 6.86 while its ratio of means is under it, returning the ratio of medians", async () => {
        const body = { steps: 1372, every: 1, extra: 0 };
        const { benchmark, now } = skewed("sharedState", body, SKEWED_SHARED_STATE_READ);
        stubGlobals(WEBKIT);

        const result = await measure(benchmark, { now });

        expect(result.checks.ratioToEmptyBody).toBe(6.86);
      });

      // The empty body warms up on reads 200 resolutions apart, so it settles on one call per sample,
      // as the body costing 300 resolutions a call does.
      it("fails a run whose empty body reads 0 ns while its body reads above 0 in phase child, naming the body's reading and the count", async () => {
        const bodySteps = 300;
        const { benchmark, now } = stillForEmptyTiming(bodySteps, 200);

        const error = await failure(measure(benchmark, { now }));

        expect(error.phase).toBe("child");
        expect(error.message).toMatch(wordsInOrder(bodySteps * STEP_MS * 1e6, 1));
      });
    });
  });

  describe("when a count passes the cap", () => {
    it("fails a shared-state run whose empty body asks for more calls per sample than the cap in phase calibration", async () => {
      // Each empty sample reads one step, so its count grows 200-fold a sample. The cap at 2^-14 ms,
      // 1220704 calls, stops it after a sample of 40000 calls.
      const fake = bench("sharedState", { stepMs: 2 ** -14 });

      const error = await failure(measure(fake.benchmark, { now: fake.now }));

      expect(error.phase).toBe("calibration");
    });

    it.each(KINDS)(
      "rejects a %s run whose warmup count passes the cap in phase calibration, the sampler's error as cause",
      async (kind) => {
        const { benchmark, now } = passesTheCap(kind);

        const error = await failure(measure(benchmark, { now }));

        expect(error.phase).toBe("calibration");
        expect(error.cause).toBeInstanceOf(CalibrationError);
      },
    );
  });

  describe("when given minTime and minSamples", () => {
    it("times a body until both given have passed", async () => {
      const fake = bench("sharedState");

      const result = await measure(fake.benchmark, {
        now: fake.now,
        callsPerSample: 1,
        minTime: 2950,
        minSamples: 10,
      });

      expect(result.stats.sampleCount).toBe(30);
    });
  });

  describe("when a minimum asks for more samples than the store can hold", () => {
    it.each([
      { kind: "sharedState", minimum: { minSamples: Number.MAX_SAFE_INTEGER } },
      { kind: "perCall", minimum: { minTime: Number.MAX_SAFE_INTEGER } },
    ] as const)("fails a $kind run given $minimum in phase child", async ({ kind, minimum }) => {
      const fake = bench(kind);

      const error = await failure(
        measure(fake.benchmark, { now: fake.now, callsPerSample: 1, ...minimum }),
      );

      expect(error.phase).toBe("child");
    });
  });

  describe("when the runtime offers no collection observer", () => {
    it("reports no collections seen while timing", async () => {
      const fake = bench("sharedState");
      vi.stubGlobal("PerformanceObserver", undefined);

      const result = await measure(fake.benchmark, { now: fake.now, callsPerSample: 2 });

      expect(result.gc).toBeNull();
    });
  });

  describe("when it returns a result", () => {
    it("returns the timed statistics with the resolution, the fixed count, the collections seen while timing and the ratio to the empty body", async () => {
      const fake = bench("sharedState");

      const result = await measure(fake.benchmark, { now: fake.now, callsPerSample: 2 });

      expect(result).toStrictEqual({
        stats: {
          min: 100_000_000,
          p25: 100_000_000,
          median: 100_000_000,
          p75: 100_000_000,
          p99: 100_000_000,
          max: 100_000_000,
          mean: 100_000_000,
          sampleCount: 64,
        },
        sampling: {
          timerResolutionNs: 125_000,
          callsPerSample: 2,
          callsPerSampleFixed: true,
          warmupSampleCount: WARMUP_MIN_SAMPLES,
          timingAttemptCount: 1,
          timingMs: 12_808.25,
        },
        checks: { ratioToEmptyBody: 1600 },
        gc: expect.objectContaining({ collectionCount: expect.any(Number) }),
      });
    });

    it("reports a count it settled itself as not fixed", async () => {
      const fake = stagedBody({ discardsFirst: false });

      const result = await measure(fake.benchmark, { now: fake.now });

      expect(result.sampling.callsPerSampleFixed).toBe(false);
    });
  });

  describe("when counting collections during timing", () => {
    it("counts the forced GC a body forces during the kept timing attempt, leaving out those it forces during a discarded one", async () => {
      const fake = stagedBody({ discardsFirst: true, onBody: forcingGcIn("discarded") });

      const result = await measure(fake.benchmark, { now: fake.now });

      expect(result.gc?.collectionCount).toBe(1);
    });

    it("leaves out the collections a body forces during the loop warmup before a kept first attempt", async () => {
      const fake = stagedBody({ discardsFirst: false, onBody: forcingGcIn("loopWarmup") });

      const result = await measure(fake.benchmark, { now: fake.now });

      expect(result.sampling.timingAttemptCount).toBe(1);
      expect(result.gc?.collectionCount).toBe(1);
    });

    it("counts none for a per-call body that allocates nothing, leaving out the forced GC before timing", async () => {
      const { benchmark, now } = perCallOnRealGc();

      const result = await measure(benchmark, { now, callsPerSample: 1 });

      expect(result.gc?.collectionCount).toBe(0);
    });

    it("leaves out the collection the teardown before timing forces on a per-call run", async () => {
      const { benchmark, now } = perCallOnRealGc(enabledGc());

      const result = await measure(benchmark, { now, callsPerSample: 1 });

      expect(result.stats.sampleCount).toBe(64);
      expect(result.gc?.collectionCount).toBe(64);
    });
  });
});

describe("observedBodyRun", () => {
  it.each<{
    why: string;
    options: BodyRunOptions;
    globals?: Readonly<Record<string, unknown>>;
    expected: number;
  }>([
    { why: "a shared-state case on Node", options: {}, expected: 100 },
    { why: "a shared-state case on Node given 0", options: { loopWarmupMs: 0 }, expected: 0 },
    { why: "a shared-state case on Bun", options: {}, globals: { Bun: {} }, expected: 0 },
    {
      why: "a shared-state case in Chromium",
      options: {},
      globals: { process: undefined },
      expected: 0,
    },
  ])(
    "warms the timing loop up for $expected ms on $why",
    async ({ options, globals = {}, expected }) => {
      stubGlobals(globals);

      const samples = await loopWarmupSamples(options);

      expect(samples).toBe(expected);
    },
  );
});
