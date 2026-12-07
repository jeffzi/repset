import { setImmediate } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type ChildResult, failedResult, parseRequest } from "../src/child-protocol.js";
import {
  listCases,
  measureCase,
  measureMemory,
  runOnce,
  type CollectionDetector,
  type MemoryProbe,
  type SampleReading,
} from "../src/child.js";
import { collectGarbage, MeasureError, type Case } from "../src/measure/measure.js";
import { property } from "../src/utils.js";
import { fixturePath } from "./helpers/fixture-path.js";
import { resetRegistry } from "./helpers/registry.js";
import { repeated } from "./helpers/repeated.js";
import { trappedProxy } from "./helpers/thrown-values.js";
import { enabledGc } from "./measure/fixtures.js";

/** The slot where the `lifecycle.ts` and `contest.ts` fixtures record each callback they run. */
const CALLS = Symbol.for("repset.child-calls");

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
const TIME_ONLY = { ...SHORT_RUN, time: true, memory: false };

/** The memory pass alone, with no timing. */
const MEMORY_ONLY = { ...SHORT_RUN, time: false, memory: true };

/** How long a short measurement may take on a slow CI runner. */
const MEASURE_TIMEOUT_MS = 15_000;

const MEASURE_REQUEST = { mode: "measure", file: FILE, id: "alpha", ...TIME_ONLY };

const LIFECYCLE = fixture("lifecycle.ts");

/** A plain benchmark, then the contest `sort` of the contenders `quick` and `merge`. */
const CONTEST = fixture("contest.ts");

/** The callbacks the fixtures recorded since the test began. */
function calls(): unknown[] {
  const recorded: unknown = Reflect.get(globalThis, CALLS);
  if (!Array.isArray(recorded)) throw new Error("no call list installed");
  return recorded;
}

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

describe("parseRequest", () => {
  describe("when the request is complete", () => {
    const unfixed = { ...MEASURE_REQUEST, callsPerSample: undefined };
    const fixed = { ...MEASURE_REQUEST, callsPerSample: 200 };
    it.each([
      {
        why: "a list request",
        request: { mode: "list", file: FILE },
        expected: { mode: "list", file: FILE },
      },
      {
        why: "a once request",
        request: { mode: "once", file: FILE, id: "alpha" },
        expected: { mode: "once", file: FILE, id: "alpha" },
      },
      { why: "a measure request", request: MEASURE_REQUEST, expected: unfixed },
      { why: "a measure request with its calls per sample", request: fixed, expected: fixed },
    ])("returns $why", ({ request, expected }) => {
      const parsed = parseRequest(JSON.stringify(request));

      expect(parsed).toStrictEqual(expected);
    });
  });

  describe("when the request is malformed", () => {
    it.each([
      { why: "not an object", error: /\b3\b/, argument: "3" },
      { why: "null", error: /\bnull\b/, argument: "null" },
      {
        why: "an unknown mode",
        error: /"walk"/,
        argument: JSON.stringify({ mode: "walk", file: FILE }),
      },
      {
        why: "a file that is not a string",
        error: /file/,
        argument: JSON.stringify({ mode: "list", file: 7 }),
      },
      {
        why: "a relative file",
        error: /bench\/sort\.ts/,
        argument: JSON.stringify({ mode: "list", file: "bench/sort.ts" }),
      },
      {
        why: "a callsPerSample that is a string",
        error: /\bcallsPerSample\b.*"200"/,
        argument: JSON.stringify({ ...MEASURE_REQUEST, callsPerSample: "200" }),
      },
      {
        why: "a measure request with no time",
        error: /\btime\b/,
        argument: JSON.stringify({ ...MEASURE_REQUEST, time: undefined }),
      },
    ])("throws a TypeError for $why", ({ argument, error }) => {
      const parse = (): unknown => parseRequest(argument);

      expect(parse).toThrow(TypeError);
      expect(parse).toThrow(error);
    });
  });
});

describe("failedResult", () => {
  describe("when the thrown value is an Error", () => {
    it("encodes it in the phase given, with its message and stack", () => {
      const error = new Error("banana");

      const result = failedResult("load", error);

      expect(result).toStrictEqual({
        status: "failed",
        error: { phase: "load", message: "banana", stack: error.stack, teardownError: null },
      });
    });
  });

  describe("when the thrown value is a MeasureError", () => {
    it("takes its own phase and message, and the stack of its cause", () => {
      const cause = new Error("kiwi");

      const result = failedResult("child", new MeasureError("fn", cause));

      expect(result).toStrictEqual({
        status: "failed",
        error: { phase: "fn", message: "kiwi", stack: cause.stack, teardownError: null },
      });
    });

    it("encodes its teardown failure as the message and stack of the Error it threw", () => {
      const melon = new Error("melon");
      const thrown = new MeasureError("fn", new Error("lime"), new MeasureError("teardown", melon));

      const result = failedResult("child", thrown);

      expect(result.error.teardownError).toStrictEqual({ message: "melon", stack: melon.stack });
    });
  });

  describe("when the thrown value's instanceof check throws", () => {
    it("encodes it in the phase given", () => {
      const result = failedResult("load", trappedProxy());

      expect(result).toMatchObject({
        status: "failed",
        error: { phase: "load", stack: null, teardownError: null },
      });
    });
  });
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

/** What the fake heap records in the call list at each reading. */
const READ = "read";

/** Mirrors `PASS_PAIRS` in `src/measure/memory-pairs.ts`: the samples counted below follow it. */
const PAIRS = 21;

/** Mirrors `PASS_CALLS` in `src/child.ts`, the calls per sample before any halving. */
const START_CALLS = 64;

/** How many entries of `entries` are fixture records ending in `suffix`. */
function count(entries: readonly unknown[], suffix: string): number {
  return entries.filter((entry) => typeof entry === "string" && entry.endsWith(suffix)).length;
}

/** The index of every heap reading in `log`, in order. */
function readIndices(log: readonly unknown[]): number[] {
  return log.flatMap((entry, index) => (entry === READ ? [index] : []));
}

/** The entries between each sample's two heap readings, one list per sample, in order. */
function samples(log: readonly unknown[]): unknown[][] {
  const reads = readIndices(log);
  return reads.flatMap((read, index) =>
    index % 2 === 0 ? [log.slice(read + 1, reads[index + 1])] : [],
  );
}

/** The states alive at each heap reading: setups recorded so far minus the states torn down. */
function liveAtReads(log: readonly unknown[]): number[] {
  return readIndices(log).map((read) => {
    const before = log.slice(0, read);
    return count(before, " setup") - count(before, " teardown");
  });
}

/**
 * A fake heap reading that records each read: `bytesPerCall` for every body call recorded so far,
 * plus `emptyExtra(n)` added at the second reading of the `n`-th empty sample, one with no body call.
 */
function fakeHeap(
  bytesPerCall: number,
  emptyExtra: (emptyIndex: number) => number = () => 0,
): () => number {
  let extra = 0;
  let emptyCount = 0;
  return () => {
    const log = calls();
    const ending = readIndices(log).length % 2 === 1;
    if (ending && count(log.slice(log.lastIndexOf(READ)), " fn") === 0) {
      extra += emptyExtra(emptyCount);
      emptyCount++;
    }
    log.push(READ);
    return count(log, " fn") * bytesPerCall + extra;
  };
}

/**
 * A fake detector that flags a body sample when `flags(calls, nth)` holds, `calls` being the body
 * calls the sample ran and `nth` how many body samples ran at that count before it, and flags an
 * empty sample, one with no body call, when `flagsEmpty(nth)` holds, `nth` counting the empty
 * samples before it.
 */
function fakeDetector(
  flags: (calls: number, nth: number) => boolean = () => false,
  flagsEmpty: (nth: number) => boolean = () => false,
): () => Promise<CollectionDetector> {
  const seen = new Map<number, number>();
  let empties = 0;
  return async () => ({
    start: () => undefined,
    stop: () => {
      const log = calls();
      const bodyCalls = count(log.slice(log.lastIndexOf(READ)), " fn");
      if (bodyCalls === 0) {
        empties++;
        return flagsEmpty(empties - 1) ? 1 : 0;
      }
      const nth = seen.get(bodyCalls) ?? 0;
      seen.set(bodyCalls, nth + 1);
      return flags(bodyCalls, nth) ? 1 : 0;
    },
  });
}

/**
 * A fake reading of each sample: how far `heap` grew between the sample's start and stop, and
 * `allocations` for the one call whose allocations the pass counts.
 */
function fakeReading(heap: () => number, allocations = 1): () => Promise<SampleReading> {
  let started = 0;
  return async () => ({
    start: () => {
      started = heap();
    },
    stop: () => heap() - started,
    allocations: (call) => {
      call();
      return allocations;
    },
  });
}

/** Throws `apricot`, the failure a fake reading or detector raises. */
function apricot(): never {
  throw new Error("apricot");
}

/** A probe whose heap grows `bytesPerCall` per body call and whose detector flags nothing. */
function cleanProbe(bytesPerCall = 0): MemoryProbe {
  return { reading: fakeReading(fakeHeap(bytesPerCall)), detector: fakeDetector() };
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

/** Runs the memory pass alone on `id` of the lifecycle fixture with `probe`. */
async function passOn(id: string, probe: MemoryProbe = cleanProbe()): Promise<ChildResult> {
  return measureCase(LIFECYCLE, id, MEMORY_ONLY, probe);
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
      it("returns a null memory", async () => {
        vi.stubGlobal("Bun", {});

        const result = await passOn("quiet");

        expect(result).toStrictEqual({ status: "ok", time: null, memory: null });
      });

      it("reads no heap", async () => {
        vi.stubGlobal("Bun", {});

        await passOn("quiet");

        expect(calls()).not.toContain(READ);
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

      it("takes 21 pairs of a 64-call body sample and an empty sample", async () => {
        await passOn("quiet");

        const bodyCalls = samples(calls()).map((sample) => count(sample, " fn"));
        expect(bodyCalls.toSorted((a, b) => a - b)).toStrictEqual([
          ...repeated(0, PAIRS),
          ...repeated(START_CALLS, PAIRS),
        ]);
      });
    });

    describe("when the case builds a state per call", () => {
      it("holds as many states at each heap reading as the sample's calls", async () => {
        await passOn("quiet-per-call");

        expect(liveAtReads(calls())).toStrictEqual(repeated(START_CALLS, 4 * PAIRS));
      });

      it("tears every state down by the end of the pass", async () => {
        await passOn("quiet-per-call");

        const log = calls();
        expect(count(log, " setup") - count(log, " teardown")).toBe(0);
      });

      it("runs each empty sample at its body sample's halved count", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(0)),
          detector: fakeDetector((bodyCalls, nth) => bodyCalls === START_CALLS && nth === 0),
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
          flags: (bodyCalls: number, nth: number) => bodyCalls === START_CALLS && nth === 0,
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
          flags: (bodyCalls: number, nth: number) => bodyCalls === START_CALLS && nth === 0,
          callsPerSample: 32,
        },
        {
          why: "the first pair at every count above 1 is flagged",
          flags: (bodyCalls: number, nth: number) => bodyCalls > 1 && nth === 0,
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
          detector: fakeDetector((bodyCalls, nth) => bodyCalls === START_CALLS && nth === 12),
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
          bodyCalls > 1 ? nth === 0 : flaggedAtOne(nth);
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
        });
      });
    });

    describe("when one call's allocations bound a sample's", () => {
      it.each([
        { allocations: 15_000, callsPerSample: START_CALLS },
        { allocations: 30_000, callsPerSample: 33 },
        // 64 calls of this count make exactly the budget, which a sample must stay under.
        { allocations: 15_625, callsPerSample: 63 },
        { allocations: 2_000_000, callsPerSample: 1 },
      ])(
        "starts at $callsPerSample calls per sample when one call allocates $allocations times",
        async ({ allocations, callsPerSample }) => {
          const probe = {
            reading: fakeReading(fakeHeap(40), allocations),
            detector: fakeDetector(),
          };

          const result = await passOn("quiet", probe);

          expect(result).toMatchObject({
            memory: { stats: { median: 40, sampleCount: PAIRS }, sampling: { callsPerSample } },
          });
        },
      );

      it("halves from the count the allocations allow", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(40), 30_000),
          detector: fakeDetector((bodyCalls, nth) => bodyCalls === 33 && nth === 0),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { sampling: { callsPerSample: 16 } } });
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
          options: { fnThrowsAt: 10, teardownThrowsAt: 3 },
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
        { step: "allocation count", failing: { allocations: apricot } },
      ])("fails in phase child when the supplied reading's $step throws", async ({ failing }) => {
        const reading: SampleReading = {
          start: () => undefined,
          stop: () => 0,
          allocations: (call) => {
            call();
            return 1;
          },
          ...failing,
        };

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
});

/** The bytes of one `new Array(1024)` on Node's 64-bit heap: its header and its 1024-slot store. */
const ARRAY_BYTES = 8240;

/** Memory record 12's band for a body of `bytes` per call: 8 bytes, or 0.2 % of the size if larger. */
function band(bytes: number): number {
  return Math.max(8, bytes * 0.002);
}

/** Where the array body and the filler keep what they built, so the engine cannot drop it. */
const held: { value: unknown } = { value: undefined };

const ARRAY_LENGTH = { length: 1024 };

/** A shared-state body allocating one 1024-slot array per call. */
const ARRAY_BODY: Case<undefined> = {
  kind: "sharedState",
  setup: () => undefined,
  fn: () => {
    held.value = Array.from(ARRAY_LENGTH);
  },
};

/** The filler sizes in KiB the sweep allocates before each sample: 0 to 64 in 1 KiB steps. */
const FILLER_KIB = Array.from({ length: 65 }, (_, kib) => ({ kib }));

describe("measureMemory", () => {
  describe(
    "when the step before each sample leaves young allocations",
    { timeout: MEASURE_TIMEOUT_MS },
    () => {
      beforeEach(() => {
        vi.stubGlobal("gc", enabledGc());
      });

      it.each(FILLER_KIB)(
        "reads a 1024-slot array body within its band after a $kib KiB filler",
        async ({ kib }) => {
          const collect = (gc: NonNullable<typeof globalThis.gc>): void => {
            collectGarbage(gc);
            held.value = Array.from({ length: kib * 128 });
          };

          const memory = await measureMemory(ARRAY_BODY, {}, collect, START_CALLS);

          expect(Math.abs((memory.stats?.median ?? Number.NaN) - ARRAY_BYTES)).toBeLessThanOrEqual(
            band(ARRAY_BYTES),
          );
        },
      );
    },
  );

  describe("when handed a sample allocation budget", () => {
    beforeEach(() => {
      vi.stubGlobal("gc", enabledGc());
    });

    it("starts at the most calls whose allocations stay under that budget", async () => {
      const probe: MemoryProbe = {
        reading: fakeReading(() => 0, 50_000),
        detector: async () => ({ start: () => undefined, stop: () => 0 }),
      };

      const memory = await measureMemory(
        ARRAY_BODY,
        { ...probe, sampleAllocations: 2_000_000 },
        collectGarbage,
        START_CALLS,
      );

      expect(memory.sampling.callsPerSample).toBe(39);
    });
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
