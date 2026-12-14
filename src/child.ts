/**
 * The child entry: a process the parent starts on Node or Bun to load one benchmark file and answer
 * one request about it, as `answer` does.
 *
 * A measuring child loads this module beside the benchmark, so it imports only the `measure`
 * modules, `answer`, `heap-profile`, `result-fd`, the generic helpers in `utils` and Node builtins,
 * beside the types of `child-protocol`: under Bun, module code a child loads moves the timed calls,
 * in either direction, even when it never runs.
 */
import { existsSync, realpathSync, writeSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { answerRequest, type Host } from "./answer.js";
import type { ChildRequest, MeasuredBytes } from "./child-protocol.js";
import { type HeapSampling, profileBytes, RETAINED_SAMPLING, SAMPLING } from "./heap-profile.js";
import {
  type Case,
  type Collector,
  collectGarbage,
  exposedGc,
  MeasureError,
} from "./measure/measure.js";
import {
  type CollectionDetector,
  heapPass,
  type HeapReadings,
  lastSampleBytes,
  PASS_CALLS,
  type PassSampler,
  type PassWindow,
  readBlocks,
  SAMPLE_BYTES,
  type SampleReading,
  type SampleRequest,
  samplerOn,
  type SampleSteps,
} from "./measure/memory-pairs.js";
import { RESULT_FD } from "./result-fd.js";
import { describe, isRecord, property, thrownMessage } from "./utils.js";

// ---------------------------------------------------------------------------
// Request parsing
// ---------------------------------------------------------------------------

/**
 * Reads a field of the request that must hold a value of `type`.
 *
 * @param request - The parsed request.
 * @param name - The field to read.
 * @param type - The `typeof` the field's value must have.
 * @returns The field's value.
 * @throws TypeError when the field is absent or its value is not of `type`.
 */
function field(request: object, name: string, type: "string"): string;
function field(request: object, name: string, type: "number"): number;
function field(request: object, name: string, type: "boolean"): boolean;
function field(request: object, name: string, type: "string" | "number" | "boolean"): unknown {
  const value: unknown = Reflect.get(request, name);
  if (typeof value !== type) {
    throw new TypeError(`the request's ${name} must be a ${type}, got ${describe(value)}`);
  }
  return value;
}

/**
 * Parses the child's request argument, before anything loads.
 *
 * @param argument - The request as JSON: `mode` and an absolute `file` always, `id` for `measure`
 *   and `once`, `minTime`, `minSamples`, `time`, `memory` and `retained` for `measure`, and optionally
 *   `callsPerSample` for `measure`.
 * @returns The request, holding only the fields its mode reads.
 * @throws SyntaxError when `argument` is not JSON.
 * @throws TypeError when the request is not an object, names an unknown mode, lacks a field its
 *   mode needs, holds a field of the wrong type, or names a relative file.
 */
export function parseRequest(argument: string): ChildRequest {
  const request: unknown = JSON.parse(argument);
  if (!isRecord(request)) {
    throw new TypeError(`the request must be a JSON object, got ${describe(request)}`);
  }
  const mode: unknown = Reflect.get(request, "mode");
  const file = field(request, "file", "string");
  if (!isAbsolute(file)) {
    throw new TypeError(`the request's file must be an absolute path, got ${describe(file)}`);
  }
  switch (mode) {
    case "list":
      return { mode, file };
    case "once":
      return { mode, file, id: field(request, "id", "string") };
    case "measure":
      return {
        mode,
        file,
        id: field(request, "id", "string"),
        minTime: field(request, "minTime", "number"),
        minSamples: field(request, "minSamples", "number"),
        callsPerSample:
          Reflect.get(request, "callsPerSample") === undefined
            ? undefined
            : field(request, "callsPerSample", "number"),
        time: field(request, "time", "boolean"),
        memory: field(request, "memory", "boolean"),
        retained: field(request, "retained", "boolean"),
      };
    default:
      throw new TypeError(
        `the request's mode must be list, measure or once, got ${describe(mode)}`,
      );
  }
}

// ---------------------------------------------------------------------------
// The memory pass
// ---------------------------------------------------------------------------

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

/** Counts no collection: a retained sample keeps its reading whatever collections land inside it. */
const UNCOUNTED: CollectionDetector = { start: () => undefined, stop: () => 0 };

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
    stop: () => profileBytes(stop()),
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
interface HeapPassOptions {
  readonly collect: (gc: Collector) => void;
  readonly startCalls: number;
  readonly retained: boolean;
}

/**
 * Runs a heap pass on a case: builds its readings and detector, takes the doubling samples, then
 * takes what `read` asks.
 *
 * @param benchmark - The case to read.
 * @param probe - The readings' and the detector's builders, the real ones when absent, and the
 *   bytes one sample may read, repset's own when absent.
 * @param options - The forced collection, the most calls per sample, and whether to read retained
 *   bytes.
 * @param read - The steps that take what the caller asks of the pass.
 * @returns What `read` returned.
 * @throws MeasureError as {@link measureMemory} throws it, and in phase `child` when the retained
 *   reading cannot be built or throws.
 */
async function readHeap<State, T>(
  benchmark: Case<State>,
  probe: MemoryProbe,
  options: HeapPassOptions,
  read: (readings: HeapReadings<PassSampler>) => SampleSteps<PassSampler, T>,
): Promise<T> {
  const gc = exposedGc();
  const detector = await builtInChild(probe.detector ?? gcProfilerDetector);
  const reading = await builtInChild(probe.reading ?? sampledHeapReading);
  let retainedReading: SampleReading | null = null;
  try {
    if (options.retained) {
      retainedReading = await builtInChild(probe.retainedReading ?? retainedHeapReading);
    }
    const allocated: PassWindow = {
      gc,
      collect: options.collect,
      reading,
      detector,
      lastBytes: new Float64Array(1),
    };
    const retained: PassWindow | null =
      retainedReading === null
        ? null
        : { ...allocated, reading: retainedReading, detector: UNCOUNTED };
    const steps = heapPass(
      benchmark,
      (states) => ({
        allocated: samplerOn(benchmark, states, allocated),
        retained: retained === null ? null : samplerOn(benchmark, states, retained),
      }),
      { startCalls: options.startCalls, budget: probe.sampleBytes ?? SAMPLE_BYTES },
      read,
    );
    return takeSamples(steps, allocated);
  } finally {
    reading.end?.();
    retainedReading?.end?.();
  }
}

/**
 * Answers each sample request of a pass with the synchronous samplers, until the pass ends. No `try`
 * or step of the pass encloses less than a whole sample.
 *
 * @param steps - The pass's generator; it yields one sample request at a time and returns the pass's
 *   result.
 * @param window - Holds each sample's bytes; the pass's samplers all write to it.
 * @returns What the pass returned.
 * @throws What the pass throws.
 */
function takeSamples<T>(steps: SampleSteps<PassSampler, T>, window: PassWindow): T {
  let step = steps.next();
  while (step.done !== true) step = answered(steps, step.value, window);
  return step.value;
}

/** Takes the sample `request` asks for and resumes the pass with its answer, or with what it threw. */
function answered<T>(
  steps: SampleSteps<PassSampler, T>,
  { sampler, sample, calls }: SampleRequest<PassSampler>,
  window: PassWindow,
): IteratorResult<SampleRequest<PassSampler>, T> {
  let flagged: boolean;
  try {
    flagged = sampler[sample](calls);
  } catch (error) {
    return steps.throw(error);
  }
  return steps.next({ bytes: lastSampleBytes(window), flagged });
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
 * What answering a request takes in a Node or Bun process. A file is imported by its file URL, so a
 * Windows path loads too.
 *
 * @param probe - The memory pass's sample readings and collection detector, the real ones when
 *   absent.
 * @returns A host that imports a file by its file URL and runs the memory pass in this process with
 *   `probe`'s builders.
 */
export function processHost(probe: MemoryProbe = {}): Host {
  return {
    importFile: async (file) => {
      await import(pathToFileURL(file).href);
    },
    readHeap: async (selected, asked) =>
      readHeap(
        selected,
        probe,
        { collect: collectGarbage, startCalls: PASS_CALLS, retained: asked.retained },
        readBlocks(asked),
      ),
  };
}

// ---------------------------------------------------------------------------
// Process entry
// ---------------------------------------------------------------------------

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
  const result = await answerRequest(parseRequest(process.argv[2] ?? ""), processHost());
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
