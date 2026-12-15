/**
 * The child entry: a process the parent starts on Node or Bun to load one benchmark file and answer
 * one request about it, as `answer` does.
 *
 * A measuring child loads this module beside the benchmark, so it imports only the `measure`
 * modules, `answer`, `heap-profile`, `result-fd`, the generic helpers in `utils` and Node builtins,
 * beside the types of `child-protocol`: under Bun, module code a child loads moves the timed calls,
 * in either direction, even when it never runs.
 */
import { writeSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

import { answerRequest, type Host } from "./answer.js";
import type { ChildRequest } from "./child-protocol.js";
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
  type HeapAsked,
  type HeapBlocks,
  heapPass,
  PASS_CALLS,
  type PassSampler,
  type PassWindow,
  SAMPLE_BYTES,
  type SampleReading,
  type SampleRequest,
  samplerOn,
  type SampleSteps,
} from "./measure/memory-pairs.js";
import { RESULT_FD } from "./result-fd.js";
import { describe, isRecord, nextTurn, property, thrownMessage, valueAt } from "./utils.js";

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

interface HeapPassOptions {
  /** The forced collection before each sample, handed the exposed collector. */
  readonly collect: (gc: Collector) => void;
  /** The most calls per sample the pass starts at, before any halving: a whole number of 1 or more. */
  readonly startCalls: number;
}

const REPSET_PASS: HeapPassOptions = { collect: collectGarbage, startCalls: PASS_CALLS };

/**
 * Runs the memory pass on a case: builds its readings and detector, then answers each sample
 * request of {@link heapPass} in this process.
 *
 * @param benchmark - The case to read.
 * @param asked - The blocks to read: the bytes allocated per call, the bytes retained per call, or
 *   both.
 * @param probe - The readings' and the detector's builders, the real ones when absent, and the
 *   bytes one sample may read, repset's own when absent.
 * @param options - The forced collection and the most calls per sample, repset's own when absent.
 * @returns The blocks, `null` for one that was not asked.
 * @throws MeasureError in phase `child` when no collector is exposed, the detector or a reading
 *   cannot be built, or the forced collection, a reading or the detector throws.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback throws or its first
 *   call returns a thenable, with the thrown value unchanged as cause, after every state left alive
 *   is torn down; a cleanup teardown's failure is attached as its `teardownError`.
 */
export async function readHeap<State>(
  benchmark: Case<State>,
  asked: HeapAsked,
  probe: MemoryProbe = {},
  options: HeapPassOptions = REPSET_PASS,
): Promise<HeapBlocks> {
  const gc = exposedGc();
  const detector = await builtInChild(probe.detector ?? gcProfilerDetector);
  const reading = await builtInChild(probe.reading ?? sampledHeapReading);
  let retainedReading: SampleReading | null = null;
  try {
    if (asked.retained) {
      retainedReading = await builtInChild(
        probe.retainedReading ?? (async () => sampledHeapReading(RETAINED_SAMPLING)),
      );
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
      asked,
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
  return steps.next({ bytes: valueAt(window.lastBytes, 0), flagged });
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
    readHeap: async (selected, asked) => readHeap(selected, asked, probe),
  };
}

// ---------------------------------------------------------------------------
// Process entry
// ---------------------------------------------------------------------------

/** The timer turns the child lets pass between its result and writing it. */
const SETTLE_TURNS = 2;

/** Watches `stream` for its `close` event; the returned function says whether it came. */
function closeWatch(stream: NodeJS.WriteStream): () => boolean {
  let closed = false;
  stream.once("close", () => {
    closed = true;
  });
  return () => closed;
}

/**
 * Ends `stream` and waits until the pipe took everything written to it, or the stream failed.
 *
 * It waits for `end`, not for an empty write: on Bun a write calls back before the pipe takes the
 * data.
 *
 * A stream error (a parent that closed the pipe, a file that already ended the stream) must not turn
 * a written result into a failed exit, so it ends the wait too. A stream that already closed has
 * nothing left to deliver, so it is not waited for.
 *
 * @param stream - The output stream to end. Nothing can be written to it afterwards.
 * @param hasClosed - Whether the stream emitted `close` since the child started.
 */
async function ended(stream: NodeJS.WriteStream, hasClosed: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      resolve();
    };
    // A benchmark that ended the stream, once everything it wrote is out, leaves it closed and its
    // state reopened. On Windows, `end` on that stream never calls back and emits no error.
    if (hasClosed()) {
      done();
      return;
    }
    // Without a listener, the stream's `error` event would end the process with a failure.
    stream.on("error", done);
    // A benchmark file can replace the stream's `end` with one that never calls back. Without that
    // property, the call reaches the prototype's.
    Reflect.deleteProperty(stream, "end");
    // A stream the benchmark ended that still holds data takes no chunk, and calls back once the pipe
    // took that data. Once the data is out, Node reopens the stream's state, and `end` would never
    // call back without a chunk: the empty one fails instead.
    if (stream.writableEnded) stream.end(done);
    else stream.end("", done);
  });
}

/**
 * Answers the request on the command line, writes the result line, and exits.
 *
 * The explicit exit ends the child even when the file left a handle open; it waits for the output
 * streams first, since exiting loses what a piped stream still holds.
 *
 * @throws SyntaxError when the request argument is not JSON.
 * @throws TypeError when {@link parseRequest} rejects the request.
 * @throws Error when writing the result line on {@link RESULT_FD} fails.
 */
async function main(): Promise<void> {
  const stdoutClosed = closeWatch(process.stdout);
  const stderrClosed = closeWatch(process.stderr);
  const result = await answerRequest(parseRequest(process.argv[2] ?? ""), processHost());
  // An error that a timer of the last call throws, or a rejected promise nobody awaits, ends the
  // child here, with no result, as it fails a case in a page. It reaches the process after the
  // result is ready, so with fewer turns the result line could leave first.
  for (let turn = 0; turn < SETTLE_TURNS; turn += 1) await nextTurn();
  writeSync(RESULT_FD, `${JSON.stringify(result)}\n`);
  await ended(process.stdout, stdoutClosed);
  await ended(process.stderr, stderrClosed);
  process.exit(0);
}

// Not awaited at the top level: `main()` imports the benchmark file, so awaiting it here would keep
// this module evaluating until that file finishes loading.
if (import.meta.main) void main();
