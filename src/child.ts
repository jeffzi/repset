/**
 * The child entry: a process the parent starts on Node or Bun to load one benchmark file and list
 * its cases, measure one case, or run one case once, reading the cases the file registered through
 * `bench()`.
 *
 * A measuring child loads this module beside the benchmark, so it imports only the `measure`
 * modules, `bench`, `child-protocol`, `result-fd`, the generic helpers in `utils` and Node builtins:
 * under Bun, module code a child loads moves the timed calls, in either direction, even when it never
 * runs.
 */
import { existsSync, realpathSync, writeSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { type RegisteredCase, registeredCases } from "./bench.js";
import {
  type ChildRequest,
  type ChildResult,
  type Failed,
  failedResult,
  type Listed,
  type Measured,
  type MeasuredMemory,
  type MeasureRequest,
  parseRequest,
  type Ran,
} from "./child-protocol.js";
import {
  type Case,
  collectGarbage,
  exposedGc,
  failedIn,
  keep,
  measure,
  MeasureError,
  withCaseState,
} from "./measure/measure.js";
import {
  type Collector,
  type PassWindow,
  type PerCallRun,
  perCallSampler,
  sharedStateSampler,
  takePairs,
  tearDownStates,
} from "./measure/memory-pairs.js";
import { hasHeapReading, runningRuntime } from "./measure/runtime.js";
import { RESULT_FD } from "./result-fd.js";
import { property, thrownMessage, valueAt } from "./utils.js";

// ---------------------------------------------------------------------------
// Loading and running cases
// ---------------------------------------------------------------------------

/**
 * Lists the cases a benchmark file registers, in registration order.
 *
 * The file is imported by its file URL, so a Windows path loads too, and its top-level `await`
 * finishes before the registry is read. A file imported earlier in the same process does not
 * register again.
 *
 * @param file - The benchmark file's absolute path.
 * @returns Every registered case, a twice-registered id twice, or a failure in phase `load` when the
 *   import throws or rejects or the registry cannot be read.
 */
export async function listCases(file: string): Promise<Listed | Failed> {
  try {
    const cases = (await loadCases(file)).map(({ id, name, contender, case: registered }) => ({
      id,
      setupPerCall: registered.kind === "perCall",
      name,
      contender,
    }));
    return { status: "ok", cases };
  } catch (error) {
    return failedResult("load", error);
  }
}

/**
 * Measures the case `id` of a benchmark file; the file's other cases register but never run.
 *
 * The memory pass runs after timing, and only on Node: Bun has no heap reading.
 *
 * @param file - The benchmark file's absolute path.
 * @param id - The case to measure.
 * @param request - Whether to time the case and read its memory; for timing, the time in
 *   milliseconds and the sample count the body's timing must pass, and the calls per sample to
 *   measure at, calibrated when absent.
 * @param probe - The memory pass's sample reading and collection detector, the real ones when
 *   absent.
 * @returns The `time` and `memory` blocks of the report's measurement entry, or a failure: in phase
 *   `load` when the file fails to load or `id` does not select exactly one case, otherwise in the
 *   phase timing or the memory pass failed in. A failed timing runs no pass.
 */
export async function measureCase(
  file: string,
  id: string,
  request: Pick<MeasureRequest, "minTime" | "minSamples" | "callsPerSample" | "time" | "memory">,
  probe: MemoryProbe = {},
): Promise<Measured | Failed> {
  return withSelectedCase(file, id, async (selected): Promise<Measured> => {
    const time = request.time ? { ...(await measure(selected, request)), rawSamples: null } : null;
    const memory =
      request.memory && hasHeapReading(runningRuntime())
        ? await measureMemory(selected, probe, collectGarbage, PASS_CALLS)
        : null;
    return { status: "ok", time, memory };
  });
}

/**
 * Runs the case `id` of a benchmark file once: one `setup`, one `fn` call and one `teardown`, with
 * no timing and no collector, so it runs on a runtime that cannot measure.
 *
 * @param file - The benchmark file's absolute path.
 * @param id - The case to run.
 * @returns A success, or a failure: in phase `load` when the file fails to load or `id` does not
 *   select exactly one case, otherwise in the phase of the callback that failed.
 */
export async function runOnce(file: string, id: string): Promise<Ran | Failed> {
  return withSelectedCase(file, id, (selected): Ran => {
    withCaseState(selected, () => undefined);
    return { status: "ok" };
  });
}

/**
 * Imports a benchmark file by its file URL and reads what it registered.
 *
 * @param file - The benchmark file's absolute path.
 * @returns The registered cases, once the file's top-level `await` has finished.
 * @throws The value the import threw or rejected with, or the registry's TypeError.
 */
async function loadCases(file: string): Promise<readonly RegisteredCase[]> {
  await import(pathToFileURL(file).href);
  return registeredCases();
}

/**
 * Picks the case `id` of a benchmark file and runs `work` on it, encoding either failure as a result.
 *
 * @param file - The benchmark file's absolute path.
 * @param id - The case to pick.
 * @param work - Runs on the selected case; it may be asynchronous.
 * @returns What `work` returned, or a failure: in phase `load` when the file fails to load or `id`
 *   does not select exactly one case, otherwise in the phase `work` failed in.
 */
async function withSelectedCase<T>(
  file: string,
  id: string,
  work: (selected: Case<unknown>) => T | Promise<T>,
): Promise<T | Failed> {
  let selected: Case<unknown>;
  try {
    const matches = (await loadCases(file)).filter((registered) => registered.id === id);
    const [match] = matches;
    if (match === undefined) {
      throw new Error(`no benchmark is registered under the id ${id}`);
    }
    if (matches.length > 1) {
      throw new Error(`the id ${id} is registered ${matches.length} times`);
    }
    selected = match.case;
  } catch (error) {
    return failedResult("load", error);
  }
  try {
    return await work(selected);
  } catch (error) {
    // "child" is only the fallback for a value that is not a MeasureError: `work` throws
    // MeasureErrors alone, whose own phase the result carries.
    return failedResult("child", error);
  }
}

// ---------------------------------------------------------------------------
// The memory pass
// ---------------------------------------------------------------------------

// The pass reads the bytes a sample of body calls allocates, and those of a sample of as many calls
// of a function that does nothing, in the case's own lifecycle: the paired difference cancels the
// bytes the pass itself allocates per sample. Nothing inside a sample may allocate beyond what the
// empty sample allocates alike: the readings go into a buffer allocated before the first sample,
// per-call states are built before the sample starts, and the calls run in an indexed loop.
//
// Why each rule and constant of the pass is what it is, and when to measure it again:
// `docs/design/memory.md`.

/** The calls per sample the pass starts at, before any halving. */
const PASS_CALLS = 64;

/**
 * The allocations one sample may record. The profiler costs about 0.46 µs and 105 native bytes per
 * recorded allocation, so past this a pass on an allocation-heavy body would run for minutes.
 */
const SAMPLE_ALLOCATIONS = 1_000_000;

/** Counts the collections that run inside one sample, around its calls. */
export interface CollectionDetector {
  /** Starts counting, after the sample's forced collection and before its reading starts. */
  start(): void;
  /** Stops counting, after the sample's calls and before its reading stops, and returns the collections counted. */
  stop(): number;
}

/** Reads what one sample allocates. */
export interface SampleReading {
  /** Starts reading, after the detector starts. */
  start(): void;
  /** Stops reading, after the detector stops, and returns the bytes allocated since `start`. */
  stop(): number;
  /** Runs `call` once and returns how many allocations it made. */
  allocations(call: () => void): number;
  /** Releases what the reading holds, once the pass's last sample is taken or the pass fails. */
  end?(): void;
}

/**
 * What the memory pass reads allocations and detects collections with, and how many allocations a
 * sample may record.
 */
export interface MemoryProbe {
  /** Builds the sample reading; V8's sampling heap profiler when absent. */
  readonly reading?: (() => Promise<SampleReading>) | undefined;
  /** Builds the collection detector; a `node:v8` `GCProfiler` when absent. */
  readonly detector?: (() => Promise<CollectionDetector>) | undefined;
  /**
   * The allocations one sample may record, which bound the calls per sample the pass starts at;
   * {@link SAMPLE_ALLOCATIONS}, repset's own, when absent.
   */
  readonly sampleAllocations?: number | undefined;
}

/**
 * What the sampling heap profiler records: every allocation, each at its own size since the
 * interval is one byte, including the objects a collection inside the sample frees, which it would
 * otherwise drop.
 */
const SAMPLING = {
  samplingInterval: 1,
  includeObjectsCollectedByMajorGC: true,
  includeObjectsCollectedByMinorGC: true,
};

/** The node of a sampling heap profile: the bytes allocated at one stack, and the stacks it calls. */
interface ProfileNode {
  readonly selfSize: number;
  readonly children: readonly ProfileNode[];
}

/** The bytes a sampling heap profile's tree records, every node's own bytes summed. */
function profiledBytes(node: ProfileNode): number {
  let bytes = node.selfSize;
  for (const child of node.children) bytes += profiledBytes(child);
  return bytes;
}

/**
 * Builds a reading on V8's sampling heap profiler, through a `node:inspector` session connected in
 * this process, imported only when the pass runs, so a Bun child never loads it.
 *
 * The session answers each message before `post` returns, so every reading is synchronous. Stopping
 * the profiler forces a full collection, which is why the pass stops its detector first.
 *
 * @returns The reading, its session connected.
 * @throws Error naming the cause when the session cannot connect, as under `--permission` without
 *   `--allow-inspector`.
 */
export async function sampledHeapReading(): Promise<SampleReading> {
  const { Session } = await import("node:inspector");
  const session = new Session();
  try {
    session.connect();
  } catch (error) {
    throw new Error(
      `the memory pass reads allocations through the inspector, which it cannot connect to (under --permission, allow it with --allow-inspector): ${thrownMessage(error)}`,
      { cause: error },
    );
  }
  const start = (): void => {
    let failure: Error | null | undefined;
    session.post("HeapProfiler.startSampling", SAMPLING, (error) => {
      failure = error;
    });
    if (failure !== null) throw failure ?? new Error("the profiler did not answer startSampling");
  };
  // The answer stays in variables. An object holding each fresh profile changes its field's type
  // every sample, so V8 drops this function's optimized code and compiles it again every sample,
  // and a compile that lands inside a sample adds its bytes to that sample's reading.
  const stop = (): unknown => {
    let failure: Error | null | undefined;
    let answer: unknown;
    session.post("HeapProfiler.stopSampling", (error, result) => {
      failure = error;
      answer = result;
    });
    if (failure !== null) throw failure ?? new Error("the profiler did not answer stopSampling");
    return property(answer, "profile");
  };
  return {
    start,
    stop: () => profiledBytes(profileTree(stop())),
    allocations: (call) => {
      start();
      call();
      const samples = property(stop(), "samples");
      if (!Array.isArray(samples)) throw new TypeError("the heap profile holds no samples");
      return samples.length;
    },
    end: () => {
      session.disconnect();
    },
  };
}

/**
 * The root node of a sampling heap profile.
 *
 * @param profile - What `HeapProfiler.stopSampling` answered.
 * @returns The profile's tree.
 * @throws TypeError when the profile holds no tree of nodes with a numeric `selfSize` and a
 *   `children` list.
 */
function profileTree(profile: unknown): ProfileNode {
  const head = property(profile, "head");
  if (!isProfileNode(head)) throw new TypeError("the heap profile holds no tree of nodes");
  return head;
}

/** Whether `value` and every node under it hold a numeric `selfSize` and a `children` list. */
function isProfileNode(value: unknown): value is ProfileNode {
  const children = property(value, "children");
  return (
    typeof property(value, "selfSize") === "number" &&
    Array.isArray(children) &&
    children.every(isProfileNode)
  );
}

/**
 * Builds a detector on `node:v8`'s `GCProfiler`, imported only when the pass runs, so a Bun child
 * never loads it.
 *
 * @returns A detector that starts a fresh profiler per sample.
 * @throws The loader's value when `node:v8` cannot be imported.
 */
export async function gcProfilerDetector(): Promise<CollectionDetector> {
  const { GCProfiler } = await import("node:v8");
  let profiler: InstanceType<typeof GCProfiler> | undefined;
  return {
    start: () => {
      profiler = new GCProfiler();
      profiler.start();
    },
    stop: () => profiler?.stop().statistics.length ?? 0,
  };
}

/**
 * Measures the bytes a case allocates per call: the difference between a body sample and an empty
 * sample of as many calls, each counted by the sample reading between a forced collection and the
 * sample's end.
 *
 * Before the pairs, the reading counts the allocations of the body's first call, and the pass
 * starts at the most calls per sample, at most `startCalls`, whose allocations stay under the
 * probe's `sampleAllocations`, and at least one.
 *
 * @param benchmark - The case to read.
 * @param probe - The sample reading's and the detector's builders, the real ones when absent, and
 *   the allocations one sample may record, repset's own when absent.
 * @param collect - The forced collection before each sample, handed the exposed collector:
 *   `collectGarbage` in repset's own pass.
 * @param startCalls - The most calls per sample the pass starts at, before any halving: a whole
 *   number of 1 or more, {@link PASS_CALLS} in repset's own pass.
 * @returns The `memory` block: the statistics of the kept pairs' differences per call, `null` when
 *   no pair was clean, and the calls per sample they were taken at.
 * @throws MeasureError in phase `child` when no collector is exposed, the detector or the reading
 *   cannot be built, or the forced collection, the reading or the detector throws.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback throws or its first
 *   call returns a thenable, with the thrown value unchanged as cause, after every state left alive
 *   is torn down; a cleanup teardown's failure is attached as its `teardownError`.
 */
export async function measureMemory<State>(
  benchmark: Case<State>,
  probe: MemoryProbe,
  collect: (gc: Collector) => void,
  startCalls: number,
): Promise<MeasuredMemory> {
  const sampleAllocations = probe.sampleAllocations ?? SAMPLE_ALLOCATIONS;
  const gc = exposedGc();
  const detector = await builtInChild(probe.detector ?? gcProfilerDetector);
  const reading = await builtInChild(probe.reading ?? sampledHeapReading);
  const window: PassWindow = { gc, collect, reading, detector, readings: new Float64Array(2) };
  try {
    if (benchmark.kind === "perCall") {
      return passPerCall(benchmark, window, startCalls, sampleAllocations);
    }
    return withCaseState(countingFirstCall(benchmark, window), (state) =>
      takePairs(
        sharedStateSampler(benchmark.fn, state, window),
        window,
        budgetedCalls(startCalls, sampleAllocations, window),
      ),
    );
  } finally {
    reading.end?.();
  }
}

/**
 * Builds what the pass reads with.
 *
 * @param build - The builder.
 * @returns What it built.
 * @throws MeasureError in phase `child` when the builder throws or rejects.
 */
async function builtInChild<T>(build: () => Promise<T>): Promise<T> {
  try {
    return await build();
  } catch (error) {
    throw new MeasureError("child", error);
  }
}

/**
 * The case with a body whose one call, the first-call check of its lifecycle, runs inside the
 * reading's allocation count and leaves the count in the window.
 *
 * @param benchmark - The case.
 * @param window - The reading, and the readings the count goes into.
 * @returns The case, for its lifecycle's first call alone.
 */
function countingFirstCall<State>(benchmark: Case<State>, window: PassWindow): Case<State> {
  const { fn } = benchmark;
  return {
    ...benchmark,
    fn: (state) => {
      let returned: unknown;
      let failure: { readonly error: unknown } | undefined;
      try {
        window.readings[1] = window.reading.allocations(() => {
          try {
            returned = fn(state);
          } catch (error) {
            failure = { error };
          }
        });
      } catch (error) {
        throw new MeasureError("child", error);
      }
      if (failure !== undefined) throw new MeasureError("fn", failure.error);
      return returned;
    },
  };
}

/**
 * The calls per sample the pairs start at: the most, at most `startCalls`, whose allocations stay
 * under `sampleAllocations` at the first call's count, and at least one.
 *
 * @param startCalls - The most calls per sample.
 * @param sampleAllocations - The allocations one sample may record.
 * @param window - Holds the first call's allocations.
 * @returns The starting calls per sample.
 */
function budgetedCalls(startCalls: number, sampleAllocations: number, window: PassWindow): number {
  const allocations = valueAt(window.readings, 1);
  if (allocations <= 0) return startCalls;
  return Math.max(1, Math.min(startCalls, Math.ceil(sampleAllocations / allocations) - 1));
}

/**
 * Runs the pass on a per-call case: checks its first setup, body and teardown are synchronous,
 * counting the body call's allocations, then takes the pairs, each sample building its states
 * before it starts and tearing them down after it stops.
 *
 * @param benchmark - The case.
 * @param window - The collector, the reading, the detector and the readings.
 * @param startCalls - The most calls per sample the first pair takes.
 * @param sampleAllocations - The allocations one sample may record, which bound the first pair's
 *   calls.
 * @returns The `memory` block.
 * @throws MeasureError in the phase of the callback or the collection that failed, after every
 *   state left alive is torn down; a cleanup teardown's failure is attached as its `teardownError`.
 */
function passPerCall<State>(
  benchmark: Case<State>,
  window: PassWindow,
  startCalls: number,
  sampleAllocations: number,
): MeasuredMemory {
  const teardown = benchmark.teardown ?? keep;
  const run: PerCallRun<State> = { slots: [], built: 0, phase: "setup" };
  try {
    withCaseState(countingFirstCall(benchmark, window), keep);
    return takePairs(
      perCallSampler(benchmark, teardown, run, window),
      window,
      budgetedCalls(startCalls, sampleAllocations, window),
    );
  } catch (error) {
    const phase = run.phase;
    throw failedIn(phase, error, tearDownStates(teardown, run, false));
  }
}

// ---------------------------------------------------------------------------
// Process entry
// ---------------------------------------------------------------------------

// oxlint-disable-next-line typescript/consistent-return -- the switch covers every mode, which tsc and switch-exhaustiveness-check enforce
async function respond(request: ChildRequest): Promise<ChildResult> {
  switch (request.mode) {
    case "list":
      return listCases(request.file);
    case "measure":
      return measureCase(request.file, request.id, request);
    case "once":
      return runOnce(request.file, request.id);
  }
}

/** Resolves once everything written to `stream` before the call has been handed off. */
async function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    // A write error (a parent that closed the pipe) must not turn a written result into a failed
    // exit, so it resolves too.
    stream.write("", () => {
      resolve();
    });
  });
}

/** Whether the process was started on this module, compared as real paths so links match. */
function startedOnThisModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || !existsSync(entry)) return false;
  return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
}

/**
 * Answers the request on the command line, writes the result line, and exits.
 *
 * The explicit exit ends the child even when the file left a handle open; it waits for the output
 * streams first, which a piped stream on Node otherwise loses.
 *
 * @throws SyntaxError when the request argument is not JSON.
 * @throws TypeError when {@link parseRequest} rejects the request.
 * @throws Error when writing the result line on {@link RESULT_FD} fails.
 */
async function main(): Promise<void> {
  const result = await respond(parseRequest(process.argv[2] ?? ""));
  writeSync(RESULT_FD, `${JSON.stringify(result)}\n`);
  await flushed(process.stdout);
  await flushed(process.stderr);
  process.exit(0);
}

/** The `globalThis` slot the first copy of this module to answer the request sets. */
const ANSWERING_KEY = Symbol.for("repset.child.answering");

/**
 * Claims the request for this copy of the module. A loader such as tsx can evaluate this module
 * twice in one process, and only one copy may write the result line.
 *
 * @returns `true` for the first copy to ask, `false` for every later one.
 */
function claimAnswer(): boolean {
  if (Reflect.get(globalThis, ANSWERING_KEY) === true) return false;
  Reflect.set(globalThis, ANSWERING_KEY, true);
  return true;
}

// Not awaited at the top level: `main()` imports the benchmark file, so awaiting it here would keep
// this module evaluating until that file finishes loading.
if (startedOnThisModule() && claimAnswer()) void main();
