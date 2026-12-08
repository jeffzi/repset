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
  type MeasuredBytes,
  type MeasuredRetained,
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
  statisticsOfSorted,
  withCaseState,
} from "./measure/measure.js";
import {
  type Collector,
  lastSampleBytes,
  type PassSampler,
  type PassWindow,
  type PerCallRun,
  perCallSampler,
  sharedStateSampler,
  takePairs,
  tearDownStates,
} from "./measure/memory-pairs.js";
import { hasHeapReading, runningRuntime } from "./measure/runtime.js";
import { RESULT_FD } from "./result-fd.js";
import { property, thrownMessage } from "./utils.js";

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
 * The memory pass runs after timing, and only on Node: Bun has no heap reading. It takes its
 * doubling samples once, then the pairs when memory is asked and the retained readings when
 * retained bytes are asked.
 *
 * @param file - The benchmark file's absolute path.
 * @param id - The case to measure.
 * @param request - Whether to time the case, read its memory and read its retained bytes; for
 *   timing, the time in milliseconds and the sample count the body's timing must pass, and the
 *   calls per sample to measure at, calibrated when absent.
 * @param probe - The memory pass's sample readings and collection detector, the real ones when
 *   absent.
 * @returns The `time`, `memory` and `retained` blocks of the report's measurement entry, or a
 *   failure: in phase `load` when the file fails to load or `id` does not select exactly one case,
 *   otherwise in the phase timing or the memory pass failed in. A failed timing runs no pass.
 */
export async function measureCase(
  file: string,
  id: string,
  request: Pick<
    MeasureRequest,
    "minTime" | "minSamples" | "callsPerSample" | "time" | "memory" | "retained"
  >,
  probe: MemoryProbe = {},
): Promise<Measured | Failed> {
  return withSelectedCase(file, id, async (selected): Promise<Measured> => {
    const time = request.time ? { ...(await measure(selected, request)), rawSamples: null } : null;
    const readsHeap = (request.memory || request.retained) && hasHeapReading(runningRuntime());
    if (!readsHeap) {
      return { status: "ok", time, memory: null, retained: null };
    }
    const pass = { collect: collectGarbage, startCalls: PASS_CALLS, retained: request.retained };
    return readHeap(selected, probe, pass, (readings) => ({
      status: "ok",
      time,
      memory: request.memory ? readings.pairs() : null,
      retained: readings.retained(),
    }));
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
export const PASS_CALLS = 64;

/**
 * The bytes one sample may read. The profiler costs time and native memory per recorded
 * allocation, and no allocation it records is smaller than 16 bytes, so this holds a sample of a
 * body whose bytes per call are steady to at most 1 000 000 recorded allocations.
 */
export const SAMPLE_BYTES = 16_000_000;

/** Counts the collections that run inside one sample, around its calls. */
export interface CollectionDetector {
  /** Starts counting, after the sample's forced collection and before its reading starts. */
  start(): void;
  /** Stops counting, after the sample's calls and before its reading stops, and returns the collections counted. */
  stop(): number;
}

/** Reads what one sample allocates, or for a retained reading what it still holds at its end. */
export interface SampleReading {
  /** Starts reading, after the detector starts. */
  start(): void;
  /**
   * Stops reading, after the detector stops, and returns the bytes the profiler recorded since
   * `start`: every allocation, or for a retained reading those alive at the stop.
   */
  stop(): number;
  /** Releases what the reading holds, once the pass's last sample is taken or the pass fails. */
  end?(): void;
}

/**
 * What the memory pass reads allocations and retained bytes and detects collections with, and how
 * many bytes a sample may read.
 */
export interface MemoryProbe {
  /** Builds the sample reading; V8's sampling heap profiler when absent. */
  readonly reading?: (() => Promise<SampleReading>) | undefined;
  /**
   * Builds the reading of what a sample allocates and still holds at its end; V8's sampling heap
   * profiler keeping only what is alive at its stop when absent.
   */
  readonly retainedReading?: (() => Promise<SampleReading>) | undefined;
  /** Builds the collection detector; a `node:v8` `GCProfiler` when absent. */
  readonly detector?: (() => Promise<CollectionDetector>) | undefined;
  /**
   * The bytes one sample may read, which bound the calls per sample the pass starts at;
   * {@link SAMPLE_BYTES}, repset's own, when absent. When infinite, the pass takes no doubling
   * sample and starts at its most calls.
   */
  readonly sampleBytes?: number | undefined;
}

/** The options `HeapProfiler.startSampling` takes. */
interface HeapSampling {
  readonly samplingInterval: number;
  readonly includeObjectsCollectedByMajorGC: boolean;
  readonly includeObjectsCollectedByMinorGC: boolean;
}

/**
 * What the sampling heap profiler records: every allocation, each at its own size since the
 * interval is one byte, including the objects a collection inside the sample frees, which it would
 * otherwise drop.
 */
const SAMPLING: HeapSampling = {
  samplingInterval: 1,
  includeObjectsCollectedByMajorGC: true,
  includeObjectsCollectedByMinorGC: true,
};

/**
 * What the sampling heap profiler records for a retained reading: every allocation still alive when
 * sampling stops, which forces a full collection first.
 */
const RETAINED_SAMPLING: HeapSampling = {
  ...SAMPLING,
  includeObjectsCollectedByMajorGC: false,
  includeObjectsCollectedByMinorGC: false,
};

/** Counts no collection: a retained sample keeps its reading whatever collections land inside it. */
const UNCOUNTED: CollectionDetector = { start: () => undefined, stop: () => 0 };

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
 * @param sampling - What the profiler records: every allocation by default, or only what is alive
 *   at its stop.
 * @returns The reading, its session connected.
 * @throws Error naming the cause when the session cannot connect, as under `--permission` without
 *   `--allow-inspector`.
 */
export async function sampledHeapReading(
  sampling: HeapSampling = SAMPLING,
): Promise<SampleReading> {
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
    session.post("HeapProfiler.startSampling", sampling, (error) => {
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
    end: () => {
      session.disconnect();
    },
  };
}

/**
 * Builds a retained reading on V8's sampling heap profiler, as {@link sampledHeapReading} builds it.
 *
 * @returns The reading, its session connected.
 * @throws Error naming the cause when the session cannot connect.
 */
async function retainedHeapReading(): Promise<SampleReading> {
  return sampledHeapReading(RETAINED_SAMPLING);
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
 * Before the pairs, the pass takes body samples of 1, 2, 4 and so on calls, and starts at the last
 * count taken: it doubles while the last sample had no collection inside, twice its bytes stay
 * under the probe's `sampleBytes`, and its calls are under `startCalls`. A doubling sample that a
 * collection lands inside, or that reads `sampleBytes` or more, sends the pairs to half its calls,
 * at least one.
 *
 * @param benchmark - The case to read.
 * @param probe - The sample reading's and the detector's builders, the real ones when absent, and
 *   the bytes one sample may read, repset's own when absent.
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
): Promise<MeasuredBytes> {
  return readHeap(benchmark, probe, { collect, startCalls, retained: false }, (readings) =>
    readings.pairs(),
  );
}

/**
 * How a heap pass runs: its forced collection, the most calls it starts at, and whether it reads
 * retained bytes.
 */
interface HeapPass {
  readonly collect: (gc: Collector) => void;
  readonly startCalls: number;
  readonly retained: boolean;
}

/** What a heap pass reads once its doubling samples are taken, each taken when called. */
interface HeapReadings {
  /** Takes the pairs, starting at the calls the doubling allows. */
  readonly pairs: () => MeasuredBytes;
  /**
   * Takes the retained readings at half the calls the doubling allows, at least one, or returns
   * `null` when the pass reads no retained bytes.
   */
  readonly retained: () => MeasuredRetained | null;
}

/** The windows a heap pass samples through, and what bounds the calls its doubling reaches. */
interface OpenPass {
  readonly allocated: PassWindow;
  /** The window of the retained samples, or `null` when the pass reads no retained bytes. */
  readonly retained: PassWindow | null;
  readonly startCalls: number;
  readonly budget: number;
}

/**
 * Runs a heap pass on a case: builds its readings and detector, takes the doubling samples, then
 * hands `read` the pairs and the retained readings to take.
 *
 * @param benchmark - The case to read.
 * @param probe - The readings' and the detector's builders, the real ones when absent, and the
 *   bytes one sample may read, repset's own when absent.
 * @param pass - The forced collection, the most calls per sample, and whether to read retained bytes.
 * @param read - Takes what the caller asked of the pass.
 * @returns What `read` returned.
 * @throws MeasureError as {@link measureMemory} throws it, and in phase `child` when the retained
 *   reading cannot be built or throws.
 */
async function readHeap<State, T>(
  benchmark: Case<State>,
  probe: MemoryProbe,
  pass: HeapPass,
  read: (readings: HeapReadings) => T,
): Promise<T> {
  const gc = exposedGc();
  const detector = await builtInChild(probe.detector ?? gcProfilerDetector);
  const reading = await builtInChild(probe.reading ?? sampledHeapReading);
  let retainedReading: SampleReading | null = null;
  try {
    if (pass.retained) {
      retainedReading = await builtInChild(probe.retainedReading ?? retainedHeapReading);
    }
    const allocated: PassWindow = {
      gc,
      collect: pass.collect,
      reading,
      detector,
      lastBytes: new Float64Array(1),
    };
    const open: OpenPass = {
      allocated,
      retained:
        retainedReading === null
          ? null
          : { ...allocated, reading: retainedReading, detector: UNCOUNTED },
      startCalls: pass.startCalls,
      budget: probe.sampleBytes ?? SAMPLE_BYTES,
    };
    if (benchmark.kind === "perCall") return passPerCall(benchmark, open, read);
    return withCaseState(benchmark, (state) =>
      readSamples((window) => sharedStateSampler(benchmark.fn, state, window), open, read),
    );
  } finally {
    reading.end?.();
    retainedReading?.end?.();
  }
}

/**
 * The calls per sample the pairs start at, read from body samples of 1, 2, 4 and so on calls.
 *
 * The doubling goes on while the last sample had no collection inside, twice its bytes stay under
 * `budget`, and its calls are under `mostCalls`; the pairs then start at its calls. A sample that a
 * collection lands inside, or that reads `budget` or more, ends the doubling and sends the pairs to
 * half its calls, at least one. A doubling sample is not paired with an empty one, so its bytes
 * include the pass's own, which only lowers the start.
 *
 * @param sampler - Takes the case's samples.
 * @param window - Holds each sample's readings.
 * @param mostCalls - The most calls per sample: a whole number of 1 or more.
 * @param budget - The bytes one sample may read; when infinite, no doubling sample is taken.
 * @returns The calls per sample the pairs start at, from 1 to `mostCalls`.
 * @throws What a sample throws.
 */
function doubledCalls(
  sampler: PassSampler,
  window: PassWindow,
  mostCalls: number,
  budget: number,
): number {
  if (budget === Number.POSITIVE_INFINITY) return mostCalls;
  let calls = 1;
  for (;;) {
    const flagged = sampler.body(calls);
    const bytes = lastSampleBytes(window);
    if (flagged || bytes >= budget) return halvedCalls(calls);
    if (calls >= mostCalls || 2 * bytes >= budget) return calls;
    calls = Math.min(2 * calls, mostCalls);
  }
}

/** Half of `calls`, rounded down, and at least one. */
function halvedCalls(calls: number): number {
  return Math.max(1, Math.floor(calls / 2));
}

/** The retained readings the pass takes; see the retained record in docs/design/memory.md. */
const RETAINED_READINGS = 21;

/**
 * Takes {@link RETAINED_READINGS} retained readings at `calls` calls per sample. Each takes a body sample
 * and an empty sample at `calls` and at twice `calls`, and reads the body's bytes less the empty's
 * at twice the count, less the same difference at the count, over `calls`: what every sample retains
 * whatever its calls, such as a state the body replaces on each call, cancels. No reading is
 * dropped, since a collection inside a sample frees nothing the reading counts.
 *
 * @param sampler - Takes the case's samples with the retained reading.
 * @param window - Holds each sample's readings.
 * @param calls - The calls per sample of the smaller count: a whole number of 1 or more.
 * @returns The `retained` block of the readings, in bytes per call.
 * @throws What a sample throws.
 */
function takeRetained(sampler: PassSampler, window: PassWindow, calls: number): MeasuredRetained {
  const readings = new Float64Array(RETAINED_READINGS);
  for (let index = 0; index < RETAINED_READINGS; index++) {
    const atCalls = retainedDifference(sampler, window, calls);
    const atTwiceCalls = retainedDifference(sampler, window, 2 * calls);
    readings[index] = (atTwiceCalls - atCalls) / calls;
  }
  return {
    stats: statisticsOfSorted(readings.toSorted()),
    sampling: { callsPerSample: calls },
    rawSamples: null,
  };
}

/** The bytes a body sample of `calls` calls retains less those an empty sample of as many retains. */
function retainedDifference(sampler: PassSampler, window: PassWindow, calls: number): number {
  sampler.body(calls);
  const body = lastSampleBytes(window);
  sampler.empty(calls);
  return body - lastSampleBytes(window);
}

/**
 * Takes the doubling samples, then hands `read` the pairs and the retained readings to take.
 *
 * @param samplerOn - Builds the case's sampler on a window.
 * @param open - The windows, and what bounds the doubling.
 * @param read - Takes what the caller asked of the pass.
 * @returns What `read` returned.
 * @throws What a sample throws.
 */
function readSamples<T>(
  samplerOn: (window: PassWindow) => PassSampler,
  open: OpenPass,
  read: (readings: HeapReadings) => T,
): T {
  const allocatedSampler = samplerOn(open.allocated);
  const pairCalls = doubledCalls(allocatedSampler, open.allocated, open.startCalls, open.budget);
  const retainedWindow = open.retained;
  const retainedCalls = halvedCalls(pairCalls);
  return read({
    pairs: () => takePairs(allocatedSampler, open.allocated, pairCalls),
    retained: () =>
      retainedWindow === null
        ? null
        : takeRetained(samplerOn(retainedWindow), retainedWindow, retainedCalls),
  });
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
 * Runs the pass on a per-call case: checks its first setup, body and teardown are synchronous, then
 * takes the doubling samples and what `read` asks, each sample building its states before it starts
 * and tearing them down after it stops.
 *
 * @param benchmark - The case.
 * @param open - The windows, and what bounds the doubling.
 * @param read - Takes what the caller asked of the pass.
 * @returns What `read` returned.
 * @throws MeasureError in the phase of the callback or the collection that failed, after every
 *   state left alive is torn down; a cleanup teardown's failure is attached as its `teardownError`.
 */
function passPerCall<State, T>(
  benchmark: Case<State>,
  open: OpenPass,
  read: (readings: HeapReadings) => T,
): T {
  const teardown = benchmark.teardown ?? keep;
  const run: PerCallRun<State> = { slots: [], built: 0, phase: "setup" };
  try {
    withCaseState(benchmark, keep);
    return readSamples((window) => perCallSampler(benchmark, teardown, run, window), open, read);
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
