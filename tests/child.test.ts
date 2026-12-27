import { setImmediate } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { answerRequest } from "../src/answer.js";
import type { ChildResult } from "../src/child-protocol.js";
import { type MemoryProbe, parseRequest, processHost, readHeap } from "../src/child.js";
import { type Case, collectGarbage } from "../src/measure/measure.js";
import type { SampleReading } from "../src/measure/memory-pairs.js";
import { property } from "../src/utils.js";
import {
  MEMORY_AND_RETAINED,
  MEMORY_ONLY,
  type MeasureKinds,
  measureRequest,
  RETAINED_ONLY,
  TIME_ONLY,
} from "./fake-children.js";
import {
  apricot,
  band,
  bodyCallsSinceRead,
  bytesByCalls,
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
  useCallList,
} from "./fake-memory-probe.js";
import { childFixture } from "./fixture-path.js";
import { enabledGc, loggingCollector } from "./garbage-collector.js";
import { steppedClock } from "./measure/stepped-clock.js";
import { useFreshRegistry } from "./registry.js";
import { repeated } from "./repeated.js";
import { MEASURE_TIMEOUT_MS } from "./spawn-limits.js";

const FILE = childFixture("three-cases.ts");

const MEASURE_REQUEST = measureRequest(FILE, "alpha");

/** The sample byte budget the doubling tests hand the pass. */
const BUDGET = 16_000_000;

const LIFECYCLE = childFixture("lifecycle.ts");

useCallList();

useFreshRegistry();

describe("parseRequest", () => {
  describe("when the request is complete", () => {
    const unfixed = { ...MEASURE_REQUEST, callsPerSample: undefined };
    const fixed = { ...MEASURE_REQUEST, callsPerSample: 200, rawSamples: true };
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
      {
        why: "a measure request with its calls per sample, asking raw samples",
        request: fixed,
        expected: fixed,
      },
    ])("returns $why", ({ request, expected }) => {
      const parsed = parseRequest(JSON.stringify(request));

      expect(parsed).toStrictEqual(expected);
    });
  });

  describe("when the request is malformed", () => {
    it.each([
      { why: "not an object", error: /\b3\b/, argument: "3" },
      {
        why: "an unknown mode",
        error: /"walk"/,
        argument: JSON.stringify({ mode: "walk", file: FILE }),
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
    ])("throws a TypeError for $why", ({ argument, error }) => {
      const parse = (): unknown => parseRequest(argument);

      expect(parse).toThrow(TypeError);
      expect(parse).toThrow(error);
    });
  });
});

// ---------------------------------------------------------------------------
// The memory pass, read through a fake heap and a fake collection detector
// ---------------------------------------------------------------------------

/** The `nth` of the first pair at a count the doubling reached: its doubling sample comes first. */
const FIRST_PAIR = 1;

/** The `nth` of the doubling sample at a count: it comes before the count's first pair. */
const DOUBLING_SAMPLE = 0;

/** Flags the first pair at START_CALLS calls. */
function firstPairAtStart(bodyCalls: number, nth: number): boolean {
  return bodyCalls === START_CALLS && nth === FIRST_PAIR;
}

/** What the fake retained reading records in the call list at each reading. */
const RETAINED_READ = "retained read";

/** The calls of each doubling sample of a pass starting at `START_CALLS`: 1, 2, 4 up to it. */
const DOUBLING_CALLS = Array.from({ length: Math.log2(START_CALLS) + 1 }, (_, power) => 2 ** power);

/** A fake retained reading that records each read as `RETAINED_READ` and reads bytes per sample. */
function retainedByCalls(
  bytes: (sampleCalls: number, empty: boolean) => number,
): () => Promise<SampleReading> {
  // Each sample reads `bytes(sampleCalls, empty)`. An empty sample makes no body call, so its
  // calls are taken as the body sample's before it.
  let bodyCalls = 0;
  return async () => ({
    start: () => {
      calls().push(RETAINED_READ);
    },
    stop: () => {
      const log = calls();
      const sampleCalls = bodyCallsSinceRead(log, RETAINED_READ);
      log.push(RETAINED_READ);
      if (sampleCalls === 0) return bytes(bodyCalls, true);
      bodyCalls = sampleCalls;
      return bytes(sampleCalls, false);
    },
  });
}

/** The bytes a sample retains, 40 more per call in a body sample than in an empty one. */
function fortyPerCall(sampleCalls: number, empty: boolean): number {
  // 100 plus 48 per call for a body sample, 60 plus 8 per call for an empty one.
  return empty ? 60 + 8 * sampleCalls : 100 + 48 * sampleCalls;
}

/** A clean probe on the `BUDGET` that also reads retained bytes as `fortyPerCall` gives them. */
function retainedProbe(bytesPerCall = 0): MemoryProbe {
  return {
    ...cleanProbe(bytesPerCall),
    retainedReading: retainedByCalls(fortyPerCall),
    sampleBytes: BUDGET,
  };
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
  /** The setup call, counted from zero, that throws `kiwi`. */
  readonly setupThrowsAt?: number;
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
    if (record.built.length === options.setupThrowsAt) throw new Error("kiwi");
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

/** Runs what `kinds` asks, the memory pass alone by default, on `id` of the lifecycle fixture. */
async function passOn(
  id: string,
  probe: MemoryProbe = cleanProbe(),
  kinds: MeasureKinds = MEMORY_ONLY,
): Promise<ChildResult> {
  return answerRequest(measureRequest(LIFECYCLE, id, kinds), processHost(probe));
}

/** Runs the memory pass {@link passOn} runs, asking for raw samples too. */
async function rawPassOn(
  id: string,
  probe: MemoryProbe,
  kinds: MeasureKinds = MEMORY_ONLY,
): Promise<ChildResult> {
  const request = { ...measureRequest(LIFECYCLE, id, kinds), rawSamples: true };
  return answerRequest(request, processHost(probe));
}

/** The body calls the scripted timing test asks for: no 8 costs in a row are in rising or falling order. */
const TIMED_SAMPLES = 8;

/**
 * Puts the process on a scripted clock that the `hooked-per-call` case's body moves by a different
 * cost each call.
 *
 * @returns The live list of each body call's cost, in milliseconds.
 */
function scriptedCosts(): readonly number[] {
  const clock = steppedClock();
  const costs: number[] = [];
  vi.spyOn(performance, "now").mockImplementation(clock.now);
  Reflect.set(globalThis, HOOK, (callback: string) => {
    if (callback !== "fn") {
      clock.advance(0);
      return;
    }
    const cost = 100 + ((costs.length * 3) % 5);
    costs.push(cost);
    clock.advance(cost);
  });
  return costs;
}

describe("the memory pass of a process", () => {
  beforeEach(() => {
    vi.stubGlobal("gc", () => undefined);
  });

  describe("when memory is asked", { timeout: MEASURE_TIMEOUT_MS }, () => {
    describe("when time is asked too", () => {
      it("returns the time block and the pass's memory block", async () => {
        const result = await passOn("steady", cleanProbe(), {
          ...TIME_ONLY,
          memory: true,
        });

        expect(result).toMatchObject({
          status: "ok",
          time: { stats: { sampleCount: expect.any(Number) } },
          memory: {
            stats: { median: 0, sampleCount: PAIRS },
            sampling: { callsPerSample: START_CALLS },
          },
        });
      });
    });

    describe("when memory alone is asked", () => {
      it("runs a minor, then a full collection right before every sample", async () => {
        const collections = ["minor", "full"];
        vi.stubGlobal("gc", loggingCollector(calls()));

        await passOn("quiet");

        const log = calls().filter(
          (entry) => entry === READ || collections.includes(String(entry)),
        );
        expect(log).toStrictEqual(
          repeated([...collections, READ, READ], DOUBLING_CALLS.length + 2 * PAIRS).flat(),
        );
      });

      it("calls the body only inside the pass's samples but for one first call", async () => {
        const result = await passOn("quiet");

        expect(result.status).toBe("ok");
        const log = calls();
        expect(log).toContain(READ);
        const outside = count(log, " fn") - count(samples(log).flat(), " fn");
        expect(outside).toBeLessThanOrEqual(1);
      });
    });

    describe("when the case shares one state", () => {
      it("builds the state once, before the first heap reading", async () => {
        const result = await passOn("quiet");

        expect(result.status).toBe("ok");
        const log = calls();
        expect(log).toContain(READ);
        const firstRead = log.indexOf(READ);
        expect({
          before: count(log.slice(0, firstRead), " setup"),
          after: count(log.slice(firstRead), " setup"),
        }).toStrictEqual({ before: 1, after: 0 });
      });

      it("tears the state down once, after the last heap reading", async () => {
        const result = await passOn("quiet");

        expect(result.status).toBe("ok");
        const log = calls();
        expect(log).toContain(READ);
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
      it("runs each empty sample at its body sample's halved count", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(0)),
          detector: fakeDetector(firstPairAtStart),
        };

        await passOn("quiet-per-call", probe);

        expect(liveAtReads(calls()).slice(-4 * PAIRS)).toStrictEqual(
          repeated(START_CALLS / 2, 4 * PAIRS),
        );
      });

      it("lets each torn-down state be collected before the next sample's states are built when the calls per sample halve", async () => {
        const record = installHook({ collect: enabledGc() });
        // Ends the job, so the pool's new weak references stop holding their targets.
        await setImmediate();

        const result = await passOn("hooked-per-call", {
          reading: fakeReading(fakeHeap(0)),
          detector: fakeDetector(firstPairAtStart),
        });

        expect({
          status: result.status,
          checked: record.torn.length > START_CALLS,
          kept: record.kept.length,
        }).toStrictEqual({ status: "ok", checked: true, kept: 0 });
      });
    });

    describe("when no sample is flagged", () => {
      it("summarizes every pair's signed difference per call", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(10, (emptyIndex) => emptyIndex * START_CALLS)),
          detector: fakeDetector(),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({
          memory: {
            stats: { min: -10, median: 0, max: 10, sampleCount: PAIRS },
            sampling: { callsPerSample: START_CALLS },
          },
        });
      });
    });

    describe("when the detector flags a sample", () => {
      it("starts at half the calls of the first doubling sample a collection lands inside", async () => {
        const probe = {
          reading: fakeReading(fakeHeap(40)),
          detector: fakeDetector((bodyCalls, nth) => bodyCalls === 8 && nth === DOUBLING_SAMPLE),
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { sampling: { callsPerSample: 4 } } });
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
      it("stops doubling once twice the last sample's bytes make exactly the budget", async () => {
        const probe = {
          reading: bytesByCalls((bodyCalls) =>
            bodyCalls === START_CALLS ? BUDGET - 1_000_000 : (bodyCalls * BUDGET) / START_CALLS,
          ),
          detector: fakeDetector(),
          sampleBytes: BUDGET,
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { sampling: { callsPerSample: 32 } } });
      });

      it("starts at half the calls of a doubling sample that reads exactly the budget", async () => {
        const probe = {
          reading: bytesByCalls((bodyCalls) => (bodyCalls === 4 ? BUDGET : bodyCalls * 1000)),
          detector: fakeDetector(),
          sampleBytes: BUDGET,
        };

        const result = await passOn("quiet", probe);

        expect(result).toMatchObject({ memory: { sampling: { callsPerSample: 2 } } });
      });
    });

    describe("when the case fails during the pass", () => {
      it("fails in the setup phase when a per-call setup throws after its first call", async () => {
        const result = await passOn("second-setup-throws-per-call");

        expect(result).toMatchObject({
          status: "failed",
          error: { phase: "setup", message: "plum" },
        });
      });

      it.each([
        {
          why: "a teardown after a sample throws",
          options: { teardownThrowsAt: START_CALLS + 6 },
          phase: "teardown",
        },
        {
          why: "fn throws inside a sample and a cleanup teardown throws",
          // Both inside the 8-call doubling sample, whose states are the 8th to the 15th.
          options: { fnThrowsAt: 10, teardownThrowsAt: 9 },
          phase: "fn",
        },
        {
          why: "a setup throws inside a sample after others of it were built",
          // Inside the 8-call doubling sample, after its first two states.
          options: { setupThrowsAt: 10 },
          phase: "setup",
        },
      ])("tears each state down exactly once when $why", async ({ options, phase }) => {
        const record = installHook(options);

        const result = await passOn("hooked-per-call");

        expect(result).toMatchObject({ status: "failed", error: { phase } });
        expect(record.torn.toSorted((a, b) => a - b)).toStrictEqual(
          record.built.toSorted((a, b) => a - b),
        );
      });

      it("fails with fn's error, holding the cleanup teardown's, when both throw inside a sample", async () => {
        installHook({ fnThrowsAt: 10, teardownThrowsAt: 9 });

        const result = await passOn("hooked-per-call");

        expect(result).toMatchObject({
          status: "failed",
          error: { phase: "fn", message: "cherry", teardownError: { message: "peach" } },
        });
      });

      it("fails with the first of several teardown calls that throw after a sample", async () => {
        installHook({ teardownThrowsAt: START_CALLS + 6, laterTeardownThrowsAt: START_CALLS + 7 });

        const result = await passOn("hooked-per-call");

        expect(result).toMatchObject({
          status: "failed",
          error: { phase: "teardown", message: "peach", teardownError: null },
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

      it("fails in phase fn when a per-call fn returns a promise", async () => {
        const result = await passOn("async-fn-per-call");

        expect(result).toMatchObject({ status: "failed", error: { phase: "fn" } });
      });
    });
  });

  describe("when retained bytes are asked", { timeout: MEASURE_TIMEOUT_MS }, () => {
    it("returns a retained block of 21 readings per call, each sample's fixed bytes cancelled", async () => {
      const result = await passOn("quiet", retainedProbe(), RETAINED_ONLY);

      expect(result).toMatchObject({
        status: "ok",
        memory: null,
        retained: {
          stats: { min: 40, median: 40, max: 40, sampleCount: PAIRS },
          sampling: { callsPerSample: START_CALLS / 2 },
        },
      });
    });

    it("reads at one call and twice that when one call allocates more than the sample byte budget", async () => {
      const result = await passOn("quiet", retainedProbe(20_000_000), RETAINED_ONLY);

      const bodyCalls = samples(calls(), RETAINED_READ).map((sample) => count(sample, " fn"));
      expect({ result, bodyCalls: bodyCalls.toSorted((a, b) => a - b) }).toMatchObject({
        result: { retained: { sampling: { callsPerSample: 1 } } },
        bodyCalls: [...repeated(0, 2 * PAIRS), ...repeated(1, PAIRS), ...repeated(2, PAIRS)],
      });
    });

    it("keeps 21 readings at half the doubling's count when a collection lands inside every pair", async () => {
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

    it("takes the doubling samples once when retained alone is asked", async () => {
      await passOn("quiet", retainedProbe(), RETAINED_ONLY);

      const log = calls();
      expect({
        samples: samples(log).length,
        retainedSamples: samples(log, RETAINED_READ).length,
      }).toStrictEqual({ samples: DOUBLING_CALLS.length, retainedSamples: 4 * PAIRS });
    });
  });
});

describe("a measure request asking raw samples", { timeout: MEASURE_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.stubGlobal("gc", () => undefined);
  });

  describe("when time is asked", () => {
    it("lists the nanoseconds per call of every timed sample in the order taken", async () => {
      const costs = scriptedCosts();
      const request = {
        ...measureRequest(LIFECYCLE, "hooked-per-call"),
        minSamples: TIMED_SAMPLES,
        callsPerSample: 1,
        rawSamples: true,
      };

      const result = await answerRequest(request, processHost(cleanProbe()));

      expect(result).toMatchObject({
        status: "ok",
        time: {
          stats: { min: 100_000_000, max: 104_000_000, sampleCount: TIMED_SAMPLES },
          rawSamples: costs.slice(-TIMED_SAMPLES).map((cost) => cost * 1_000_000),
        },
      });
    });
  });

  describe("when memory is asked", () => {
    it.each([
      {
        why: "every pair's bytes per call in the order taken",
        probe: {
          reading: fakeReading(fakeHeap(10, (emptyIndex) => emptyIndex * START_CALLS)),
          detector: fakeDetector(),
        },
        rawSamples: Array.from({ length: PAIRS }, (_, index) => 10 - index),
      },
      {
        why: "only the pairs kept when a collection lands inside later ones at one call",
        probe: {
          reading: fakeReading(fakeHeap(40)),
          detector: fakeDetector((bodyCalls, nth) =>
            bodyCalls > 1 ? nth === FIRST_PAIR : nth >= FIRST_PAIR + 5,
          ),
        },
        rawSamples: repeated(40, 5),
      },
      {
        why: "nothing when no pair is clean",
        probe: { reading: fakeReading(fakeHeap(40)), detector: fakeDetector(() => true) },
        rawSamples: [],
      },
    ])("lists $why", async ({ probe, rawSamples }) => {
      const result = await rawPassOn("quiet", probe);

      expect(result).toMatchObject({ status: "ok", memory: { rawSamples } });
    });
  });

  describe("when retained bytes are asked", () => {
    it("lists every reading's bytes per call in the order taken", async () => {
      let doubledSamples = 0;
      // Each reading's larger body sample keeps one byte per call less than the reading before it.
      const falling = (sampleCalls: number, empty: boolean): number => {
        const bytes = fortyPerCall(sampleCalls, empty);
        if (empty || sampleCalls !== START_CALLS) return bytes;
        return bytes - (START_CALLS / 2) * doubledSamples++;
      };

      const result = await rawPassOn(
        "quiet",
        { ...retainedProbe(), retainedReading: retainedByCalls(falling) },
        RETAINED_ONLY,
      );

      expect(result).toMatchObject({
        status: "ok",
        retained: { rawSamples: Array.from({ length: PAIRS }, (_, index) => 40 - index) },
      });
    });
  });
});

/**
 * The bytes of one 1024-slot array of `null` on Node's 64-bit heap: its header and its store. The
 * body and the filler fill their arrays with `null`: `Array.from` on an array-like stores
 * `undefined`, which on Node 26.14 and later moves a new array to a double store, a second
 * allocation.
 */
const ARRAY_BYTES = 8240;

/** Where the array body and the filler keep what they built, so the engine cannot drop it. */
const held: { value: unknown } = { value: undefined };

/** A shared-state body allocating one 1024-slot array per call. */
const ARRAY_BODY: Case<undefined> = {
  kind: "sharedState",
  setup: () => undefined,
  fn: () => {
    held.value = Array<null>(1024).fill(null);
  },
};

/** Records one body call; the ` fn` suffix makes the fakes count it as a body call. */
function recordCall(): void {
  calls().push("recorded fn");
}

/** A shared-state body recording each call in the call list, so the fake heap and detector count it. */
const RECORDED_BODY: Case<unknown> = {
  kind: "sharedState",
  setup: () => undefined,
  fn: recordCall,
};

describe("readHeap", { timeout: MEASURE_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.stubGlobal("gc", enabledGc());
  });

  describe("when the step before each sample leaves young allocations", () => {
    it("reads a 1024-slot array body within its band after a 64 KiB filler", async () => {
      const collect = (gc: NonNullable<typeof globalThis.gc>): void => {
        collectGarbage(gc);
        held.value = Array<null>(64 * 128).fill(null);
      };

      const { memory } = await readHeap(ARRAY_BODY, MEMORY_ONLY, {
        collect,
        startCalls: START_CALLS,
      });

      expect(Math.abs((memory?.stats?.median ?? Number.NaN) - ARRAY_BYTES)).toBeLessThanOrEqual(
        band(ARRAY_BYTES),
      );
    });
  });

  describe("when the collection detector cannot be built", () => {
    it("rejects in phase child", async () => {
      const pass = readHeap(RECORDED_BODY, MEMORY_ONLY, { detector: async () => apricot() });

      await expect(pass).rejects.toMatchObject({ phase: "child", message: "apricot" });
    });
  });

  describe("when a per-call body's states are undefined", () => {
    it("tears each state down once", async () => {
      const setup = vi.fn<() => undefined>();
      const teardown = vi.fn<(state: unknown) => void>();
      const benchmark: Case<unknown> = { kind: "perCall", setup, fn: () => undefined, teardown };

      await readHeap(benchmark, MEMORY_ONLY, cleanProbe());

      expect(setup).toHaveBeenCalled();
      expect(teardown).toHaveBeenCalledTimes(setup.mock.calls.length);
    });
  });

  describe("when handed a sample byte budget", () => {
    it("takes no doubling sample under an infinite budget, starting at the most calls given", async () => {
      const probe: MemoryProbe = {
        ...cleanProbe(40),
        sampleBytes: Number.POSITIVE_INFINITY,
      };

      const { memory } = await readHeap(RECORDED_BODY, MEMORY_ONLY, probe);

      expect({
        callsPerSample: memory?.sampling.callsPerSample,
        samples: samples(calls()).length,
      }).toStrictEqual({ callsPerSample: START_CALLS, samples: 2 * PAIRS });
    });
  });

  describe("when a shared-state case fails", () => {
    /**
     * Throws `lemon` from the third body call on, the first call of the two-call doubling sample.
     */
    function failingInSample(): () => void {
      let bodyCalls = 0;
      return () => {
        recordCall();
        bodyCalls++;
        if (bodyCalls >= 3) throw new Error("lemon");
      };
    }

    it.each([
      {
        why: "setup throws",
        failing: {
          setup: () => {
            throw new Error("plum");
          },
        },
        torn: 0,
        error: { phase: "setup", message: "plum" },
      },
      {
        why: "setup returns a promise",
        failing: { setup: () => Promise.resolve() },
        torn: 1,
        error: { phase: "setup" },
      },
      {
        why: "fn returns a promise",
        failing: { fn: () => Promise.resolve() },
        torn: 1,
        error: { phase: "fn" },
      },
    ])(
      "fails in phase $error.phase, the state torn down $torn times, when $why",
      async ({ failing, torn, error }) => {
        const teardown = vi.fn<() => void>();
        const benchmark: Case<unknown> = { ...RECORDED_BODY, ...failing, teardown };

        const pass = readHeap(benchmark, MEMORY_ONLY, cleanProbe());

        await expect(pass).rejects.toMatchObject(error);
        expect(teardown).toHaveBeenCalledTimes(torn);
      },
    );

    it.each([
      {
        why: "teardown alone throws",
        fn: RECORDED_BODY.fn,
        error: { phase: "teardown", message: "mango", teardownError: null },
      },
      {
        why: "fn throws inside a sample and teardown throws too",
        fn: failingInSample(),
        error: { phase: "fn", message: "lemon", teardownError: { message: "mango" } },
      },
    ])("fails with the first error when $why", async ({ fn, error }) => {
      const teardown = (): never => {
        throw new Error("mango");
      };

      const pass = readHeap({ ...RECORDED_BODY, fn, teardown }, MEMORY_ONLY, cleanProbe());

      await expect(pass).rejects.toMatchObject(error);
    });
  });
});
