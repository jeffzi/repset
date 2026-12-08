import { setImmediate } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type ChildResult } from "../src/child-protocol.js";
import {
  listCases,
  measureCase,
  runOnce,
  type MemoryProbe,
  type SampleReading,
} from "../src/child.js";
import { property } from "../src/utils.js";
import {
  apricot,
  bytesByCalls,
  CALLS,
  calls,
  cleanProbe,
  count,
  fakeDetector,
  fakeHeap,
  fakeReading,
  liveAtReads,
  PAIRS,
  READ,
  samples,
  START_CALLS,
} from "./helpers/fake-memory-probe.js";
import { fixturePath } from "./helpers/fixture-path.js";
import { resetRegistry } from "./helpers/registry.js";
import { repeated } from "./helpers/repeated.js";
import { enabledGc } from "./measure/fixtures.js";

/** The absolute path of the child fixture `name`. */
function fixture(name: string): string {
  return fixturePath("child", name);
}

const FILE = fixture("three-cases.ts");

/** What `FILE` lists: its three cases in registration order. */
const FILE_LISTED = {
  status: "ok",
  cases: [
    { id: "alpha", setupPerCall: false, name: "alpha", contender: null },
    { id: "beta", setupPerCall: true, name: "beta", contender: null },
    { id: "gamma", setupPerCall: false, name: "gamma", contender: null },
  ],
};

const SHORT_RUN = { minTime: 5, minSamples: 8 };

/** A short timing with no memory pass. */
const TIME_ONLY = { ...SHORT_RUN, time: true, memory: false, retained: false };

/** The memory pass alone, with no timing. */
const MEMORY_ONLY = { ...SHORT_RUN, time: false, memory: true, retained: false };

/** The retained bytes alone, with no timing and no allocation pairs. */
const RETAINED_ONLY = { ...SHORT_RUN, time: false, memory: false, retained: true };

/** The memory pass and the retained bytes, with no timing. */
const MEMORY_AND_RETAINED = { ...SHORT_RUN, time: false, memory: true, retained: true };

/** How long a short measurement may take on a slow CI runner. */
const MEASURE_TIMEOUT_MS = 15_000;

const LIFECYCLE = fixture("lifecycle.ts");

/** A plain benchmark, then the contest `sort` of the contenders `quick` and `merge`. */
const CONTEST = fixture("contest.ts");

/** Measures `id` of `file` with a short run. */
async function measureShort(file: string, id: string): Promise<ChildResult> {
  return measureCase(file, id, TIME_ONLY);
}

beforeEach(() => {
  vi.resetModules();
  resetRegistry();
  Reflect.set(globalThis, CALLS, []);
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, CALLS);
});

describe("listCases", () => {
  describe("when the file registers cases", () => {
    it("returns each case's id, setupPerCall, name and contender in registration order", async () => {
      const result = await listCases(FILE);

      expect(result).toStrictEqual(FILE_LISTED);
    });
  });

  describe("when the file registers a contest", () => {
    it("returns each contender's benchmark name and key beside a plain benchmark's null contender", async () => {
      const result = await listCases(CONTEST);

      expect(result).toStrictEqual({
        status: "ok",
        cases: [
          { id: "plain", setupPerCall: false, name: "plain", contender: null },
          { id: "sort/quick", setupPerCall: false, name: "sort", contender: "quick" },
          { id: "sort/merge", setupPerCall: false, name: "sort", contender: "merge" },
        ],
      });
    });
  });

  describe("when the file fails to load", () => {
    it("fails in phase load with the message of the Error the file threw", async () => {
      const result = await listCases(fixture("top-level-throw.ts"));

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", message: "banana" },
      });
    });
  });
});

// ---------------------------------------------------------------------------
// The memory pass, read through a fake heap and a fake collection detector
// ---------------------------------------------------------------------------

/** The `nth` of the first pair at a count the doubling reached: its doubling sample comes first. */
const FIRST_PAIR = 1;

/** What the fake retained reading records in the call list at each reading. */
const RETAINED_READ = "retained read";

/** The calls of each doubling sample of a pass starting at `START_CALLS`: 1, 2, 4 up to it. */
const DOUBLING_CALLS = Array.from({ length: Math.log2(START_CALLS) + 1 }, (_, power) => 2 ** power);

/**
 * A fake retained reading that records each read as `RETAINED_READ` and reads
 * `bytes(sampleCalls, empty)` for a sample of `sampleCalls` calls. An empty sample makes no body
 * call, so its calls are taken as the body sample's before it.
 */
function retainedByCalls(
  bytes: (sampleCalls: number, empty: boolean) => number,
): () => Promise<SampleReading> {
  let bodyCalls = 0;
  return async () => ({
    start: () => {
      calls().push(RETAINED_READ);
    },
    stop: () => {
      const log = calls();
      const sampleCalls = count(log.slice(log.lastIndexOf(RETAINED_READ)), " fn");
      log.push(RETAINED_READ);
      if (sampleCalls === 0) return bytes(bodyCalls, true);
      bodyCalls = sampleCalls;
      return bytes(sampleCalls, false);
    },
  });
}

/**
 * The bytes a sample retains, 40 more per call in a body sample than in an empty one: 100 plus 48
 * per call for a body sample, 60 plus 8 per call for an empty one.
 */
function fortyPerCall(sampleCalls: number, empty: boolean): number {
  return empty ? 60 + 8 * sampleCalls : 100 + 48 * sampleCalls;
}

/** A clean probe that also reads retained bytes as `fortyPerCall` gives them. */
function retainedProbe(bytesPerCall = 0): MemoryProbe {
  return { ...cleanProbe(bytesPerCall), retainedReading: retainedByCalls(fortyPerCall) };
}

/** The slot where the `hooked-per-call` case of the lifecycle fixture finds the hook its callbacks call. */
const HOOK = Symbol.for("repset.child-hook");

/** More states than any `hooked-per-call` pass builds. */
const POOL_SIZE = 4096;

/** What a `hooked-per-call` pass recorded: each state's index as it was built and as it was torn down. */
interface HookedRecord {
  readonly built: number[];
  readonly torn: number[];
  /** The torn-down states still reachable when a collection forced before the next setup ended. */
  readonly kept: number[];
}

interface HookOptions {
  /** The fn call, counted from zero, that throws `cherry`. */
  readonly fnThrowsAt?: number;
  /** The teardown call, counted from zero, that throws `peach`. */
  readonly teardownThrowsAt?: number;
  /** A later teardown call, counted from zero, that throws `plum`. */
  readonly laterTeardownThrowsAt?: number;
  /** Forces a collection at the first setup after each run of teardown calls, filling `kept`. */
  readonly collect?: () => void;
}

/** The `index` of a state the `hooked-per-call` hook handed out. */
function indexOf(state: unknown): number {
  const index = property(state, "index");
  if (typeof index !== "number") throw new Error("not a pooled state");
  return index;
}

/** Records `state` as torn down, then throws where `options` says this teardown call throws. */
function tearDownHooked(record: HookedRecord, state: unknown, options: HookOptions): void {
  record.torn.push(indexOf(state));
  const call = record.torn.length - 1;
  if (call === options.teardownThrowsAt) throw new Error("peach");
  if (call === options.laterTeardownThrowsAt) throw new Error("plum");
}

/**
 * Installs the hook of the `hooked-per-call` case. Setup hands out states from a pool built now, each
 * weakly held; every callback records `"hooked <callback>"` in the call list, so the fake heap and
 * detector count its calls.
 *
 * @param options - Which fn and teardown calls throw, and the collection that checks the release.
 * @returns The record the callbacks fill as the pass runs.
 */
function installHook(options: HookOptions): HookedRecord {
  const pool = Array.from({ length: POOL_SIZE }, (_, index) => ({ index }));
  const refs = pool.map((state) => new WeakRef(state));
  const record: HookedRecord = { built: [], torn: [], kept: [] };
  let fnCalls = 0;
  let checked = 0;
  Reflect.set(globalThis, HOOK, (callback: string, state: unknown) => {
    calls().push(`hooked ${callback}`);
    if (callback === "fn" && fnCalls++ === options.fnThrowsAt) throw new Error("cherry");
    if (callback === "teardown") tearDownHooked(record, state, options);
    if (callback !== "setup") return undefined;
    if (options.collect !== undefined && record.torn.length > checked) {
      options.collect();
      const since = record.torn.slice(checked);
      record.kept.push(...since.filter((index) => refs[index]?.deref() !== undefined));
      checked = record.torn.length;
    }
    const built = pool.pop();
    if (built === undefined) throw new Error("the state pool ran out");
    record.built.push(built.index);
    return built;
  });
  return record;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, HOOK);
});

/** Runs what `request` asks, the memory pass alone by default, on `id` of the lifecycle fixture. */
async function passOn(
  id: string,
  probe: MemoryProbe = cleanProbe(),
  request: Parameters<typeof measureCase>[2] = MEMORY_ONLY,
): Promise<ChildResult> {
  return measureCase(LIFECYCLE, id, request, probe);
}

describe("measureCase", () => {
  beforeEach(() => {
    vi.stubGlobal("gc", enabledGc());
  });

  describe("when the id does not select exactly one case", () => {
    it("fails in phase load naming an id that is not registered", async () => {
      const result = await measureShort(FILE, "banana");

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", message: expect.stringContaining("banana") },
      });
    });
  });

  describe("when the case measures", { timeout: MEASURE_TIMEOUT_MS }, () => {
    it("measures at the calls per sample it is given", async () => {
      const result = await measureCase(LIFECYCLE, "steady", { ...TIME_ONLY, callsPerSample: 3 });

      expect(result).toMatchObject({ status: "ok", time: { sampling: { callsPerSample: 3 } } });
    });
  });

  describe("when time alone is asked", { timeout: MEASURE_TIMEOUT_MS }, () => {
    it("returns a null memory", async () => {
      const result = await measureCase(LIFECYCLE, "steady", TIME_ONLY, cleanProbe());

      expect(result).toMatchObject({ status: "ok", memory: null });
    });

    it("reads no heap", async () => {
      await measureCase(LIFECYCLE, "steady", TIME_ONLY, cleanProbe());

      expect(calls()).not.toContain(READ);
    });
  });

  describe("when memory is asked", { timeout: MEASURE_TIMEOUT_MS }, () => {
    beforeEach(() => {
      vi.stubGlobal("gc", () => undefined);
    });

    describe("when time is asked too", () => {
      it("returns the time block and the pass's memory block", async () => {
        const result = await measureCase(
          LIFECYCLE,
          "steady",
          { ...TIME_ONLY, memory: true },
          cleanProbe(),
        );

        expect(result).toMatchObject({
          status: "ok",
          time: { stats: { sampleCount: expect.any(Number) } },
          memory: {
            stats: { median: 0, sampleCount: PAIRS },
            sampling: { callsPerSample: START_CALLS },
            rawSamples: null,
          },
        });
      });
    });

    describe("when memory alone is asked", () => {
      it("returns a null time block", async () => {
        const result = await passOn("quiet");

        expect(result).toMatchObject({ status: "ok", time: null, memory: { rawSamples: null } });
      });

      it("calls the body only inside the pass's samples but for one first call", async () => {
        await passOn("quiet");

        const log = calls();
        const outside = count(log, " fn") - count(samples(log).flat(), " fn");
        expect(outside).toBeLessThanOrEqual(1);
      });
    });

    describe("when the runtime is Bun", () => {
      it("returns a null memory and a null retained", async () => {
        vi.stubGlobal("Bun", {});

        const result = await passOn("quiet", retainedProbe(), MEMORY_AND_RETAINED);

        expect(result).toStrictEqual({ status: "ok", time: null, memory: null, retained: null });
      });

      it("reads no heap", async () => {
        vi.stubGlobal("Bun", {});

        await passOn("quiet", retainedProbe(), MEMORY_AND_RETAINED);

        expect(calls().filter((entry) => entry === READ || entry === RETAINED_READ)).toStrictEqual(
          [],
        );
      });
    });

    describe("when the case shares one state", () => {
      it("builds the state once, before the first heap reading", async () => {
        await passOn("quiet");

        const log = calls();
        const firstRead = log.indexOf(READ);
        expect({
          before: count(log.slice(0, firstRead), " setup"),
          after: count(log.slice(firstRead), " setup"),
        }).toStrictEqual({ before: 1, after: 0 });
      });

      it("tears the state down once, after the last heap reading", async () => {
        await passOn("quiet");

        const log = calls();
        const lastRead = log.lastIndexOf(READ);
        expect({
          before: count(log.slice(0, lastRead), " teardown"),
          after: count(log.slice(lastRead), " teardown"),
        }).toStrictEqual({ before: 0, after: 1 });
      });

      it("takes doubling samples of 1 to 64 calls, then 21 pairs of a 64-call body sample and an empty sample", async () => {
        await passOn("quiet");

        const bodyCalls = samples(calls()).map((sample) => count(sample, " fn"));
        expect({
          doubling: bodyCalls.slice(0, DOUBLING_CALLS.length),
          pairs: bodyCalls.slice(DOUBLING_CALLS.length).toSorted((a, b) => a - b),
        }).toStrictEqual({
          doubling: DOUBLING_CALLS,
          pairs: [...repeated(0, PAIRS), ...repeated(START_CALLS, PAIRS)],
        });
      });
    });

    describe("when the case builds a state per call", () => {
      it("holds as many states at each heap reading as the sample's calls", async () => {
        await passOn("quiet-per-call");

        expect(liveAtReads(calls())).toStrictEqual([
          ...DOUBLING_CALLS.flatMap((sampleCalls) => repeated(sampleCalls, 2)),
          ...repeated(START_CALLS, 4 * PAIRS),
        ]);
      });

      it("tears every state down by the end of the pass", async () => {
        await passOn("quiet-per-call");

        const log = calls();
        expect(count(log, " setup") - count(log, " teardown")).toBe(0);
      });

      it("runs each empty sample at its body sample's halved count", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(0)),
          detector: fakeDetector(
            (bodyCalls, nth) => bodyCalls === START_CALLS && nth === FIRST_PAIR,
          ),
        };

        await passOn("quiet-per-call", probe);

        expect(liveAtReads(calls()).slice(-4 * PAIRS)).toStrictEqual(
          repeated(START_CALLS / 2, 4 * PAIRS),
        );
      });

      it.each([
        { why: "no sample is flagged", flags: () => false },
        {
          why: "the calls per sample halve",
          flags: (bodyCalls: number, nth: number) =>
            bodyCalls === START_CALLS && nth === FIRST_PAIR,
        },
      ])(
        "lets each torn-down state be collected before the next sample's states are built when $why",
        async ({ flags }) => {
          const record = installHook({ collect: enabledGc() });
          // Ends the job, so the pool's new weak references stop holding their targets.
          await setImmediate();

          const result = await passOn("hooked-per-call", {
            reading: fakeReading(fakeHeap(0)),
            detector: fakeDetector(flags),
          });

          expect({
            status: result.status,
            checked: record.torn.length > START_CALLS,
            kept: record.kept.length,
          }).toStrictEqual({ status: "ok", checked: true, kept: 0 });
        },
      );
    });

    describe("when no sample is flagged", () => {
      it("reads the paired difference per call, signed, below 0 when the deltas are below the empty sample's", async () => {
        const probe = { reading: fakeReading(fakeHeap(0, () => 512)), detector: fakeDetector() };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { stats: { median: -8 } } });
      });

      it("summarizes every pair's difference per call", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(40, (emptyIndex) => emptyIndex * START_CALLS)),
          detector: fakeDetector(),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: {
            stats: { min: 20, median: 30, max: 40, sampleCount: PAIRS },
            sampling: { callsPerSample: START_CALLS },
          },
        });
      });
    });

    describe("when the detector flags a sample", () => {
      it.each([
        {
          why: "the first pair at 64 calls is flagged",
          flags: (bodyCalls: number, nth: number) =>
            bodyCalls === START_CALLS && nth === FIRST_PAIR,
          callsPerSample: 32,
        },
        {
          why: "the first pair at every count above 1 is flagged",
          flags: (bodyCalls: number, nth: number) => bodyCalls > 1 && nth === FIRST_PAIR,
          callsPerSample: 1,
        },
      ])("halves the calls per sample when $why", async ({ flags, callsPerSample }) => {
        const probe = { reading: fakeReading(fakeHeap(40)), detector: fakeDetector(flags) };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: { stats: { median: 40, sampleCount: PAIRS }, sampling: { callsPerSample } },
        });
      });

      it("halves the calls per sample when the empty sample of a pair is flagged", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(40)),
          detector: fakeDetector(undefined, (nth) => nth === 0),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: { stats: { sampleCount: PAIRS }, sampling: { callsPerSample: START_CALLS / 2 } },
        });
      });

      it("discards the pairs kept at a count when a later pair at it is flagged", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(40, () => 640)),
          detector: fakeDetector(
            (bodyCalls, nth) => bodyCalls === START_CALLS && nth === FIRST_PAIR + 12,
          ),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: {
            stats: { min: 20, max: 20, sampleCount: PAIRS },
            sampling: { callsPerSample: START_CALLS / 2 },
          },
        });
      });

      it.each([
        {
          why: "the first 21 pairs at one call are flagged",
          flaggedAtOne: (nth: number) => nth < 21,
          kept: 21,
        },
        {
          why: "22 pairs at one call are flagged after 5 clean ones",
          flaggedAtOne: (nth: number) => nth >= 5 && nth < 27,
          kept: 5,
        },
      ])("keeps $kept pairs when $why, taking at most 21 again", async ({ flaggedAtOne, kept }) => {
        const flags = (bodyCalls: number, nth: number): boolean =>
          bodyCalls > 1 ? nth === FIRST_PAIR : nth >= FIRST_PAIR && flaggedAtOne(nth - FIRST_PAIR);
        const probe = { reading: fakeReading(fakeHeap(40)), detector: fakeDetector(flags) };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: { stats: { median: 40, sampleCount: kept }, sampling: { callsPerSample: 1 } },
        });
      });

      it("reads null statistics when every pair at one call is flagged", async () => {
        const probe = { reading: fakeReading(fakeHeap(40)), detector: fakeDetector(() => true) };

        const result = await passOn("quiet", probe);

        expect(result).toStrictEqual({
          status: "ok",
          time: null,
          memory: { stats: null, sampling: { callsPerSample: 1 }, rawSamples: null },
          retained: null,
        });
      });
    });

    describe("when one call's bytes bound a sample's", () => {
      it.each([
        { bytesPerCall: 15_000, callsPerSample: START_CALLS },
        { bytesPerCall: 250_000, callsPerSample: 32 },
        { bytesPerCall: 500_000, callsPerSample: 16 },
        { bytesPerCall: 4_000_000, callsPerSample: 2 },
        { bytesPerCall: 20_000_000, callsPerSample: 1 },
      ])(
        "starts at $callsPerSample calls per sample when one call allocates $bytesPerCall bytes",
        async ({ bytesPerCall, callsPerSample }) => {
          const probe = { reading: fakeReading(fakeHeap(bytesPerCall)), detector: fakeDetector() };

          const result = await passOn("quiet", probe);

          expect(result).toMatchObject({
            memory: {
              stats: { median: bytesPerCall, sampleCount: PAIRS },
              sampling: { callsPerSample },
            },
          });
        },
      );

      it("halves from the count the bytes allow", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(250_000)),
          detector: fakeDetector((bodyCalls, nth) => bodyCalls === 32 && nth === FIRST_PAIR),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { sampling: { callsPerSample: 16 } } });
      });

      it("stops doubling once twice the last sample's bytes make exactly the budget", async () => {
        const probe = {
          reading: bytesByCalls((bodyCalls) =>
            bodyCalls === 64 ? 15_000_000 : bodyCalls * 250_000,
          ),
          detector: fakeDetector(),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { sampling: { callsPerSample: 32 } } });
      });

      it("starts at half the calls of a doubling sample that reads exactly the budget", async () => {
        const probe = {
          reading: bytesByCalls((bodyCalls) => (bodyCalls === 4 ? 16_000_000 : bodyCalls * 1000)),
          detector: fakeDetector(),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { sampling: { callsPerSample: 2 } } });
      });

      it("starts at half the calls of a doubling sample that reads the budget or more", async () => {
        const probe = {
          reading: bytesByCalls((bodyCalls) => (bodyCalls === 2 ? 60_000_000 : bodyCalls * 50_000)),
          detector: fakeDetector(),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: { stats: { median: 50_000 }, sampling: { callsPerSample: 1 } },
        });
      });

      it("starts at half the calls of the first doubling sample a collection lands inside", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(40)),
          detector: fakeDetector((bodyCalls, nth) => bodyCalls === 8 && nth === 0),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: { stats: { median: 40, sampleCount: PAIRS }, sampling: { callsPerSample: 4 } },
        });
      });
    });

    describe("when the case fails during the pass", () => {
      it.each([
        {
          why: "a per-call setup throws after its first call",
          id: "second-setup-throws-per-call",
          error: { phase: "setup", message: "plum" },
        },
        {
          why: "a per-call teardown throws",
          id: "teardown-throws-per-call",
          error: { phase: "teardown", message: "pear" },
        },
        {
          why: "a per-call fn and teardown throw, fn's error winning over the teardown's",
          id: "fn-and-teardown-throw-per-call",
          error: { phase: "fn", message: "lemon", teardownError: { message: "mango" } },
        },
      ])("fails in the callback's phase when $why", async ({ id, error }) => {
        const result = await passOn(id);

        expect(result).toMatchObject({ status: "failed", error });
      });

      it("tears down every state left alive when fn throws inside a sample", async () => {
        const result = await passOn("third-fn-throws-per-call");

        const log = calls();
        expect({
          result,
          alive: count(log, " setup") - count(log, " teardown"),
        }).toMatchObject({ result: { status: "failed", error: { phase: "fn" } }, alive: 0 });
      });

      it.each([
        {
          why: "a teardown after a sample throws",
          options: { teardownThrowsAt: START_CALLS + 6 },
          error: { phase: "teardown", message: "peach", teardownError: null },
        },
        {
          why: "fn throws inside a sample and a cleanup teardown throws",
          // Both inside the 8-call doubling sample, whose states are the 8th to the 15th.
          options: { fnThrowsAt: 10, teardownThrowsAt: 9 },
          error: { phase: "fn", message: "cherry", teardownError: { message: "peach" } },
        },
      ])("tears each state down exactly once when $why", async ({ options, error }) => {
        const record = installHook(options);

        const result = await passOn("hooked-per-call");

        expect({
          result,
          torn: record.torn.toSorted((a, b) => a - b),
        }).toMatchObject({
          result: { status: "failed", error },
          torn: record.built.toSorted((a, b) => a - b),
        });
      });

      it("fails with the first of several teardown calls that throw after a sample", async () => {
        installHook({ teardownThrowsAt: START_CALLS + 6, laterTeardownThrowsAt: START_CALLS + 7 });

        const result = await passOn("hooked-per-call");

        expect(result).toMatchObject({
          status: "failed",
          error: { phase: "teardown", message: "peach" },
        });
      });

      it.each([
        { step: "start", failing: { start: apricot } },
        { step: "stop", failing: { stop: apricot } },
      ])("fails in phase child when the supplied reading's $step throws", async ({ failing }) => {
        const reading: SampleReading = { start: () => undefined, stop: () => 0, ...failing };

        const result = await passOn("quiet", {
          reading: async () => reading,
          detector: fakeDetector(),
        });

        expect(result).toMatchObject({
          status: "failed",
          error: { phase: "child", message: "apricot" },
        });
      });

      it.each([
        { id: "async-setup-per-call", phase: "setup" },
        { id: "async-fn-per-call", phase: "fn" },
      ])("fails $id in phase $phase when it returns a promise", async ({ id, phase }) => {
        const result = await passOn(id);

        expect(result).toMatchObject({ status: "failed", error: { phase } });
      });

      it.each([
        {
          what: "collection detector",
          probe: { reading: fakeReading(fakeHeap(0)), detector: async () => apricot() },
        },
        {
          what: "sample reading",
          probe: { reading: async () => apricot(), detector: fakeDetector() },
        },
      ])("fails in phase child when the $what cannot be built", async ({ probe }) => {
        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          status: "failed",
          error: { phase: "child", message: "apricot" },
        });
      });
    });
  });

  describe("when retained bytes are asked", { timeout: MEASURE_TIMEOUT_MS }, () => {
    beforeEach(() => {
      vi.stubGlobal("gc", () => undefined);
    });

    it("returns a retained block of 21 readings per call, each sample's fixed bytes cancelled", async () => {
      const result = await passOn("quiet", retainedProbe(), RETAINED_ONLY);

      expect(result).toMatchObject({
        status: "ok",
        retained: {
          stats: { min: 40, median: 40, max: 40, sampleCount: PAIRS },
          sampling: { callsPerSample: START_CALLS / 2 },
          rawSamples: null,
        },
      });
    });

    it.each([
      { bytesPerCall: 15_000, callsPerSample: START_CALLS / 2 },
      { bytesPerCall: 20_000_000, callsPerSample: 1 },
    ])(
      "reads at $callsPerSample calls and twice that when one call allocates $bytesPerCall bytes",
      async ({ bytesPerCall, callsPerSample }) => {
        const result = await passOn("quiet", retainedProbe(bytesPerCall), RETAINED_ONLY);

        const bodyCalls = samples(calls(), RETAINED_READ).map((sample) => count(sample, " fn"));
        expect({ result, bodyCalls: bodyCalls.toSorted((a, b) => a - b) }).toMatchObject({
          result: { retained: { sampling: { callsPerSample } } },
          bodyCalls: [
            ...repeated(0, 2 * PAIRS),
            ...repeated(callsPerSample, PAIRS),
            ...repeated(2 * callsPerSample, PAIRS),
          ],
        });
      },
    );

    it("holds as many states at each retained reading as the sample's calls when the case builds a state per call", async () => {
      await passOn("quiet-per-call", retainedProbe(), RETAINED_ONLY);

      expect(liveAtReads(calls(), RETAINED_READ).toSorted((a, b) => a - b)).toStrictEqual([
        ...repeated(START_CALLS / 2, 4 * PAIRS),
        ...repeated(START_CALLS, 4 * PAIRS),
      ]);
    });

    it("keeps 21 readings at the doubling's count when a collection lands inside every pair", async () => {
      const probe: MemoryProbe = {
        ...retainedProbe(),
        detector: fakeDetector(
          (_bodyCalls, nth) => nth >= FIRST_PAIR,
          () => true,
        ),
      };

      const result = await passOn("quiet", probe, MEMORY_AND_RETAINED);

      expect(result).toMatchObject({
        memory: { stats: null, sampling: { callsPerSample: 1 } },
        retained: {
          stats: { median: 40, sampleCount: PAIRS },
          sampling: { callsPerSample: START_CALLS / 2 },
        },
      });
    });

    it.each([
      {
        asked: "memory and retained",
        request: MEMORY_AND_RETAINED,
        expected: {
          memory: true,
          retained: true,
          samples: DOUBLING_CALLS.length + 2 * PAIRS,
          retainedSamples: 4 * PAIRS,
        },
      },
      {
        asked: "retained alone",
        request: RETAINED_ONLY,
        expected: {
          memory: false,
          retained: true,
          samples: DOUBLING_CALLS.length,
          retainedSamples: 4 * PAIRS,
        },
      },
      {
        asked: "memory alone",
        request: MEMORY_ONLY,
        expected: {
          memory: true,
          retained: false,
          samples: DOUBLING_CALLS.length + 2 * PAIRS,
          retainedSamples: 0,
        },
      },
    ])(
      "returns the blocks asked and takes the doubling samples once when $asked is asked",
      async ({ request, expected }) => {
        const result = await passOn("quiet", retainedProbe(), request);

        const log = calls();
        expect({
          memory: property(result, "memory") !== null,
          retained: property(result, "retained") !== null,
          samples: samples(log).length,
          retainedSamples: samples(log, RETAINED_READ).length,
        }).toStrictEqual(expected);
      },
    );

    it.each([
      { step: "built", retainedReading: async () => apricot() },
      {
        step: "started",
        retainedReading: async (): Promise<SampleReading> => ({ start: apricot, stop: () => 0 }),
      },
      {
        step: "stopped",
        retainedReading: async (): Promise<SampleReading> => ({
          start: () => undefined,
          stop: apricot,
        }),
      },
    ])(
      "fails in phase child when the retained reading throws as it is $step",
      async ({ retainedReading }) => {
        const result = await passOn("quiet", { ...cleanProbe(), retainedReading }, RETAINED_ONLY);

        expect(result).toMatchObject({
          status: "failed",
          error: { phase: "child", message: "apricot" },
        });
      },
    );
  });
});

describe("runOnce", () => {
  describe("when the id does not select exactly one case", () => {
    it("fails in phase load naming an id registered more than once", async () => {
      const result = await runOnce(fixture("duplicate.ts"), "apple");

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", message: expect.stringContaining("apple") },
      });
    });
  });

  describe("when the case runs", () => {
    it("calls the selected case's setup, fn, then teardown once, no other case's", async () => {
      const result = await runOnce(LIFECYCLE, "quiet");

      expect(result.status).toBe("ok");
      expect(calls()).toStrictEqual(["quiet setup", "quiet fn", "quiet teardown"]);
    });

    it("runs the contender its id names, no other contender", async () => {
      await runOnce(CONTEST, "sort/merge");

      expect(calls()).toStrictEqual(["merge fn"]);
    });
  });
});
