/**
 * `measure`: runs one benchmark's lifecycle through its sampler and returns its per-call
 * statistics.
 *
 * The timing loops, and the functions they call, are plain synchronous code that holds no `try`; the
 * error rules (tear down every state left alive, keep the first thrown value) live here, in the
 * samplers' callers, so a `try` never reaches the compile of a sampling loop.
 *
 * A sampler, and the lifecycle runner around it, is a generator that yields only a collection that
 * answers later. `finishSampling` alone waits for it, between two timing loops and never inside
 * one; where the collection answers at once, a sampler runs from start to end with no turn in
 * between.
 *
 * What depends on the runtime is decided here too, since the samplers read none: on Node alone, the
 * body of a shared-state case at a calibrated count gets a loop warmup.
 *
 * The module reads no Node builtin, so it loads in a browser page.
 *
 * Why each rule and constant here is what it is, and when to measure it again:
 * `docs/design/timing.md`.
 */

import { isInstance, isRecord, thrownMessage } from "../utils.js";
import { type GcDuringTiming, observeCollections, type TimingWindow } from "./collections.js";
import { empty, type EmptyResult, type Lifecycle, sampleEmpty } from "./empty-run.js";
import {
  holdInFlight,
  holds,
  type InFlight,
  type PerCallSampling,
  releaseInFlight,
  samplePerCall,
} from "./per-call-sampler.js";
import { keepFromInlining, runningRuntime } from "./runtime.js";
import {
  CalibrationError,
  type CollectionAnswer,
  finishSampling,
  sampleSharedState,
  type SamplerResult,
  type SamplerSteps,
  SampleStoreError,
  type Sampling,
  type SharedStateSampling,
} from "./sampler.js";
import { NS_PER_MS, type Statistics, summarize } from "./statistics.js";

const TRANSITIONS_PER_PASS = 2000;

/**
 * Reads `now` until it has seen {@link TRANSITIONS_PER_PASS} transitions, reads that differ from
 * the previous one, and measures the smallest change between them.
 *
 * @param now - The clock to read, in milliseconds.
 * @returns The smallest change across the measured transitions, in milliseconds.
 */
function smallestChange(now: () => number): number {
  let smallest = Number.POSITIVE_INFINITY;
  let previous = now();
  let seen = 0;
  while (seen < TRANSITIONS_PER_PASS) {
    const current = now();
    if (current !== previous) {
      smallest = Math.min(smallest, current - previous);
      previous = current;
      seen += 1;
    }
  }
  return smallest;
}

/**
 * Probes the resolution of a clock: the smallest change between two successive distinct reads.
 *
 * A first pass of transitions warms the loop and is discarded, since its early transitions span
 * more than one resolution; the resolution is the smallest change across the second pass. Blocks
 * until the clock has advanced through both passes, so a clock that never changes never returns.
 *
 * @param now - The clock to probe, in milliseconds.
 * @returns The clock's resolution in milliseconds.
 */
export function timerResolutionMs(now: () => number): number {
  smallestChange(now);
  return smallestChange(now);
}

/**
 * A shared-state run at a calibrated count on Node or in Chromium fails when the body's median per
 * call is below this multiple of the empty body's. A shared-state run at a calibrated count on Bun,
 * and any run at a fixed count, fails when the body's mean per call is.
 */
const MIN_RATIO_TO_EMPTY_BODY = 1.42;

/**
 * A per-call run at a calibrated count fails when the body's median per call is below this multiple
 * of the empty body's.
 */
const MIN_MEDIAN_RATIO_TO_EMPTY_BODY = 1.51;

/**
 * A shared-state run at a calibrated count in WebKit fails when the body's median per call is below
 * this multiple of the empty body's.
 */
const MIN_WEBKIT_MEDIAN_RATIO_TO_EMPTY_BODY = 6.86;

/** The time, in milliseconds, the body's timed samples span at least when `minTime` is absent. */
export const DEFAULT_MIN_TIME = 1000;

/** The fewest timed samples the body runs when `minSamples` is absent. */
export const DEFAULT_MIN_SAMPLES = 64;

/** The loop warmup, in milliseconds, a shared-state body gets on Node when the caller gave none. */
const NODE_LOOP_WARMUP_MS = 100;

// ---------------------------------------------------------------------------
// Types and errors
// ---------------------------------------------------------------------------

/**
 * A benchmark: how to build its state, the body to time, and how to release the state.
 *
 * A `sharedState` benchmark builds one state and times every body call on it; a `perCall` one
 * builds a fresh state for every body call. The body must be synchronous.
 */
export interface Case<State> {
  readonly kind: Lifecycle;
  readonly setup: () => State;
  readonly fn: (state: State) => unknown;
  /** Releases a state; absent means nothing to release. What it returns is read for a thenable. */
  readonly teardown?: ((state: State) => unknown) | undefined;
}

interface MeasureOptions {
  /** Calls per sample to run instead of calibrating one, for the empty body and the body alike. */
  readonly callsPerSample?: number | undefined;
  /** The clock, in milliseconds; defaults to `performance.now()`. */
  readonly now?: (() => number) | undefined;
  /**
   * The time, in milliseconds, the body's timed samples span at least; defaults to
   * {@link DEFAULT_MIN_TIME}. Not validated: the caller passes a finite number of 0 or more.
   */
  readonly minTime?: number | undefined;
  /**
   * The fewest timed samples the body runs; defaults to {@link DEFAULT_MIN_SAMPLES}. Not
   * validated: the caller passes an integer of 1 or more.
   */
  readonly minSamples?: number | undefined;
  /** Whether to return the body's timed spans beside their statistics; absent means no. */
  readonly rawSamples?: boolean | undefined;
}

/** How the body's samples were taken, named and ordered as the report prints them. */
export interface SamplingReport {
  readonly timerResolutionNs: number;
  readonly callsPerSample: number;
  /** Whether `callsPerSample` was given rather than calibrated by warmup. */
  readonly callsPerSampleFixed: boolean;
  /** The body's samples before its kept run: warmup's, plus every discarded timing attempt's. */
  readonly warmupSampleCount: number;
  /** How many timing attempts the body's sampler took, the kept one included. */
  readonly timingAttemptCount: number;
  /** The body's kept timing attempt's length on the clock, in milliseconds. */
  readonly timingMs: number;
}

/** A measurement in the shape of the report's `time` block, before `rawSamples`. */
export interface Measurement {
  readonly stats: Statistics;
  readonly sampling: SamplingReport;
  /**
   * The body's median per call divided by the empty body's for a per-call run at a calibrated count,
   * and for a shared-state run at a calibrated count on Node or in a page; the body's mean per call
   * divided by the empty body's otherwise.
   */
  readonly checks: { readonly ratioToEmptyBody: number };
  /** The collections seen during timing, or `null` where the runtime delivers no `gc` entries. */
  readonly gc: GcDuringTiming | null;
}

/** What {@link measure} returns: the measurement, with the spans behind it when they were asked. */
export interface MeasurementWithSpans extends Measurement {
  /** Each timed sample's span, in milliseconds and in the order taken; absent when not asked. */
  readonly spans?: Float64Array;
}

/**
 * Where a case failed: `setup`, `fn` or `teardown` threw, or its first call returned a thenable or
 * a value whose `then` property throws when read; `optimized-away`, the body is too close to the
 * empty body to tell apart; `calibration`, a count passed the cap or a third timing attempt was
 * discarded; `child`, the runtime lacks what measuring needs, the clock is too coarse to time the
 * empty body at its count, or `minTime` or `minSamples` asks for more samples than the runtime can
 * store.
 */
export type Phase = "setup" | "fn" | "teardown" | "optimized-away" | "calibration" | "child";

/**
 * A failure of `measure`: the phase it failed in, and as `cause` the value a callback, the loader,
 * the collector or the sampler threw, or the `Error` that `measure` built for a failure of its
 * own.
 */
export class MeasureError extends Error {
  override name = "MeasureError";
  readonly phase: Phase;
  /**
   * The teardown's failure, in phase `teardown`, when the cleanup that tore the state down after
   * this failure threw too; `null` when that teardown returned or no cleanup ran.
   */
  readonly teardownError: MeasureError | null;

  /**
   * Builds the error, its message the string form of the cause's own when the cause is an `Error`,
   * or of its name when that message is empty, the cause's string form otherwise, or a placeholder
   * for a value that has none.
   *
   * @param phase - Where the case failed.
   * @param cause - The value that was thrown, or the `Error` built for a failure of `measure`'s own;
   *   kept as it is.
   * @param teardownError - The failure of the cleanup's teardown after this failure, or `null`.
   */
  constructor(phase: Phase, cause: unknown, teardownError: MeasureError | null = null) {
    super(thrownMessage(cause), { cause });
    this.phase = phase;
    this.teardownError = teardownError;
  }
}

/**
 * What the body's sampler is handed: the empty run's sampling plus `minTime` and `minSamples`, and the
 * options only one of the two samplers reads.
 */
interface BodySampling extends SharedStateSampling, PerCallSampling {}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

/**
 * The default clock.
 *
 * Called on `performance`, since an unbound `now` throws on Node.
 *
 * @returns The current high-resolution time, in milliseconds.
 */
export function performanceNow(): number {
  return performance.now();
}

/**
 * Readies the runtime for a body before anything runs: reads the collector, and under Bun keeps the
 * engine from inlining the body and the empty body.
 *
 * @param benchmark - The body's case.
 * @returns The collector.
 * @throws MeasureError in phase `child` when no garbage collector is exposed, or when Bun is
 *   running but `bun:jsc` cannot be loaded, with the loader's value as cause.
 */
export async function readiedCollector<State>(benchmark: Case<State>): Promise<Collector> {
  const gc = exposedGc();
  try {
    await keepFromInlining(benchmark.fn, empty);
  } catch (error) {
    throw new MeasureError("child", error);
  }
  return gc;
}

/**
 * Runs the body of its kind under the collection observer, which counts the collections that land
 * inside the kept timing attempt.
 *
 * On Node, a shared-state body at a calibrated count gets a loop warmup of {@link NODE_LOOP_WARMUP_MS}
 * ms unless the caller gave a `loopWarmupMs`, 0 included; on Bun and in a page it gets none unless
 * the caller gave one.
 *
 * @param benchmark - The body's case.
 * @param sampling - The clock, its resolution, the forced collection, the fixed count if one was
 *   given, the timing minimums, and the lengths of the warmups, each with a default when absent.
 * @param timing - Receives the bounds of the body's kept timing attempt.
 * @returns What the body's sampler returned, and the collections seen during timing, `undefined`
 *   where the runtime offers no observer.
 * @throws MeasureError from the body run, as {@link measureSharedState} and {@link measurePerCall}
 *   throw it; the observer is disconnected either way.
 */
export async function observedBodyRun<State>(
  benchmark: Case<State>,
  sampling: BodySampling,
  timing: TimingWindow,
): Promise<{ readonly run: SamplerResult; readonly gcDuringTiming: GcDuringTiming | undefined }> {
  const loopWarmupMs =
    sampling.loopWarmupMs ?? (runningRuntime() === "node" ? NODE_LOOP_WARMUP_MS : 0);
  const observer = observeCollections();
  try {
    const run = await finishSampling(
      benchmark.kind === "sharedState"
        ? measureSharedState(benchmark, { ...sampling, loopWarmupMs }, timing)
        : measurePerCall(benchmark, sampling, timing),
    );
    const gcDuringTiming = observer === undefined ? undefined : await observer.during(timing);
    return { run, gcDuringTiming };
  } finally {
    observer?.disconnect();
  }
}

/**
 * Measures a benchmark: the body, then an empty body in the benchmark's own lifecycle.
 *
 * Nothing samples or collects before the body's run. On Node, another function run through the
 * sampling loops, or a collection before the body's setup, changes how the engine compiles the
 * body: timing record 12 read one body 3.26 % and 3.46 % slower.
 *
 * @param benchmark - The benchmark to measure.
 * @param options - A fixed count, a clock to read, the `minTime` and `minSamples` the body's timing
 *   attempts must pass, {@link DEFAULT_MIN_TIME} and {@link DEFAULT_MIN_SAMPLES} when absent, and
 *   whether to return the timed spans; the empty body always takes the fixed count of timed samples
 *   {@link sampleEmpty} runs.
 * @returns The measurement in the report's shape: the body's per-call statistics in nanoseconds,
 *   how they were taken, its ratio to the empty body and the collections seen during timing; and
 *   the spans the statistics were computed from, when asked.
 * @throws MeasureError in phase `child` when no garbage collector is exposed, or when Bun is
 *   running but `bun:jsc` cannot be loaded, with the loader's value as cause, before anything runs;
 *   and when the forced GC throws or answers with a failure, with the collector's value as cause,
 *   after every state left alive is torn down.
 * @throws MeasureError in phase `child` when `minTime` or `minSamples` asks for more samples than the
 *   runtime can store, after every state left alive is torn down.
 * @throws MeasureError in phase `child` when the empty body reads 0 ns per call while the body reads
 *   above 0, at a fixed or a calibrated count, since the clock is too coarse to time that many calls
 *   per sample, naming the zero reading, the body's reading and the empty body's count.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback's first call returns
 *   a thenable, or a value whose `then` read throws, with the read's error as cause, after every
 *   state left alive is torn down; a per-call case's later calls are not checked.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback throws, with the
 *   thrown value unchanged as cause, after every state left alive is torn down; a teardown error
 *   during that cleanup is attached to the error as its `teardownError`, and a per-call state whose
 *   teardown threw is not torn down again.
 * @throws MeasureError in phase `calibration` when warmup's or a grown count would pass the cap (the
 *   body's or the empty run's warmup count, or a count grown in the body's loop warmup or after a
 *   discarded body run), or when a sharedState body's third timing attempt is discarded too, naming
 *   the count a fourth would need.
 * @throws MeasureError in phase `optimized-away` when, on a per-call run at a calibrated count, the
 *   body's median per call is below {@link MIN_MEDIAN_RATIO_TO_EMPTY_BODY} times the empty body's,
 *   naming both medians; on a shared-state run at a calibrated count on Node or in a page, when
 *   the body's median per call is below {@link MIN_RATIO_TO_EMPTY_BODY} times the empty body's, or
 *   {@link MIN_WEBKIT_MEDIAN_RATIO_TO_EMPTY_BODY} times in WebKit, naming both medians; on any
 *   other run, a shared-state run at a calibrated count on Bun included, when the body's mean per
 *   call is below {@link MIN_RATIO_TO_EMPTY_BODY} times the empty body's, naming both means; and on
 *   any run when the body and the empty body both read 0 ns per call.
 */
export async function measure<State>(
  benchmark: Case<State>,
  options: MeasureOptions = {},
): Promise<MeasurementWithSpans> {
  const gc = await readiedCollector(benchmark);

  const now = options.now ?? performanceNow;
  const resolutionMs = timerResolutionMs(now);
  const timing: TimingWindow = { startMs: 0, endMs: 0 };
  const sampling: Sampling = {
    now,
    resolutionMs,
    callsPerSample: options.callsPerSample,
    collect: () => forceCollection(gc),
  };

  const bodySampling: BodySampling = {
    ...sampling,
    minTime: options.minTime ?? DEFAULT_MIN_TIME,
    minSamples: options.minSamples ?? DEFAULT_MIN_SAMPLES,
  };

  const { run, gcDuringTiming } = await observedBodyRun(benchmark, bodySampling, timing);

  const stats = summarize(run.spans, run.callsPerSample);
  const ratioToEmptyBody = await checkedRatioToEmptyBody(stats, benchmark.kind, sampling);
  const measurement: Measurement = {
    stats,
    sampling: {
      timerResolutionNs: resolutionMs * NS_PER_MS,
      callsPerSample: run.callsPerSample,
      callsPerSampleFixed: options.callsPerSample !== undefined,
      warmupSampleCount: run.warmupSampleCount,
      timingAttemptCount: run.timingAttemptCount,
      timingMs: run.timingMs,
    },
    checks: { ratioToEmptyBody },
    gc: gcDuringTiming ?? null,
  };
  return options.rawSamples === true ? { ...measurement, spans: run.spans } : measurement;
}

/** The lowest ratio to the empty body that passes the optimized-away check on the running runtime. */
function minRatioToEmptyBody(kind: Lifecycle, calibrated: boolean): number {
  if (!calibrated) return MIN_RATIO_TO_EMPTY_BODY;
  if (kind === "perCall") return MIN_MEDIAN_RATIO_TO_EMPTY_BODY;
  return runningRuntime() === "webkit"
    ? MIN_WEBKIT_MEDIAN_RATIO_TO_EMPTY_BODY
    : MIN_RATIO_TO_EMPTY_BODY;
}

/**
 * Times the empty body in the benchmark's own lifecycle and divides the body's reading by its
 * reading.
 *
 * A per-call run at a calibrated count compares medians, at {@link MIN_MEDIAN_RATIO_TO_EMPTY_BODY}.
 * A shared-state run at a calibrated count on Node or in a page compares medians, at
 * {@link MIN_RATIO_TO_EMPTY_BODY}, or at {@link MIN_WEBKIT_MEDIAN_RATIO_TO_EMPTY_BODY} in WebKit: a
 * few samples the system paused raise the empty body's mean far more than its median. Every other
 * run compares means, at {@link MIN_RATIO_TO_EMPTY_BODY}; on Bun no statistic tells a shared-state
 * body the engine removed from one it kept (timing record 11).
 *
 * @param body - The body's per-call statistics, in nanoseconds.
 * @param kind - The benchmark's lifecycle.
 * @param sampling - The clock, its resolution, the forced GC, and the fixed count if one was given.
 * @returns The body's median or mean per call divided by the empty body's.
 * @throws MeasureError in phase `calibration` when the empty run's warmup count would pass its cap.
 * @throws MeasureError in phase `child` when the forced GC throws or answers with a failure, or when
 *   the empty body reads 0 ns while the body reads above 0, at a fixed or a calibrated count, naming
 *   the zero reading, the body's reading and the empty body's count.
 * @throws MeasureError in phase `optimized-away` when the ratio is below its threshold, or when the
 *   body and the empty body both read 0 ns, naming both medians or both means.
 */
async function checkedRatioToEmptyBody(
  body: Statistics,
  kind: Lifecycle,
  sampling: Sampling,
): Promise<number> {
  let emptyRun: EmptyResult;
  try {
    emptyRun = await finishSampling(sampleEmpty({ kind, ...sampling }));
  } catch (error) {
    // The empty body is repset's own, so `failedIn` never falls back to `child`: it keeps the forced
    // GC's MeasureError and maps the cap's CalibrationError to `calibration`.
    throw failedIn("child", error);
  }
  const emptyStats = summarize(emptyRun.spans, emptyRun.callsPerSample);
  const calibrated = sampling.callsPerSample === undefined;
  const byMedian = calibrated && (kind === "perCall" || runningRuntime() !== "bun");
  const minRatio = minRatioToEmptyBody(kind, calibrated);
  const statistic = byMedian ? "median" : "mean";
  const bodyNs = body[statistic];
  const emptyNs = emptyStats[statistic];
  if (emptyNs === 0 && bodyNs > 0) {
    throw new MeasureError(
      "child",
      new Error(
        `the empty body reads 0 ns per call against the body's ${formatNs(bodyNs)} ns: the clock is too coarse to time ${String(emptyRun.callsPerSample)} calls per sample`,
      ),
    );
  }
  const ratio = bodyNs / emptyNs;
  if (!(ratio >= minRatio)) {
    const [bodyReading, emptyReading] = byMedian
      ? ["the body's median", "the empty body's median"]
      : ["the body", "the empty body's"];
    throw new MeasureError(
      "optimized-away",
      new Error(
        `${bodyReading} reads ${formatNs(bodyNs)} ns per call, under ${String(minRatio)} times ${emptyReading} ${formatNs(emptyNs)} ns: the benchmark times too little work to tell apart from the loop`,
      ),
    );
  }
  return ratio;
}

/** The exposed collector, which a measuring child requires and hands to its forced collection. */
export type Collector = NonNullable<typeof globalThis.gc>;

/** The two calls a forced collection makes; each returns a promise where the collector answers later. */
interface AnsweringCollector {
  (): unknown;
  (options: { readonly type: "minor" }): unknown;
}

/**
 * Runs the exposed collector, outside every timed sample: a minor collection, then a full one.
 *
 * On Node, a full collection that finds the benchmark's state still in the young generation
 * promotes it straight to the old one, often spread over many pages. The minor collection first
 * compacts the state, so the full one moves it as a block: timing record 10 read one body 0.38 %
 * slower after a full collection alone. The timing accuracy check's baseline loop keeps its own
 * copy of this order, so a change here moves repset's reading alone.
 *
 * @param gc - The runtime's exposed collector.
 * @returns Nothing when both collections ran at once; a promise when either answers later, which
 *   resolves once both have answered, and rejects with a MeasureError in phase `child`, the failure
 *   as cause, when either fails.
 * @throws MeasureError in phase `child` when the collector throws, with its value as cause.
 */
export function forceCollection(gc: AnsweringCollector): CollectionAnswer {
  try {
    const minor = gc({ type: "minor" });
    const full = gc();
    if (!isRecord(minor) && !isRecord(full)) return undefined;
    return Promise.all([minor, full]).catch((error: unknown) => {
      throw new MeasureError("child", error);
    });
  } catch (error) {
    throw new MeasureError("child", error);
  }
}

/**
 * Runs {@link forceCollection} for a caller that runs only where the collector answers at once, as the
 * memory pass does: it does not wait for a collection that answers later.
 *
 * @param gc - The runtime's exposed collector.
 * @throws MeasureError in phase `child` when the collector throws, with its value as cause.
 */
export function collectGarbage(gc: Collector): void {
  void forceCollection(gc);
}

/**
 * Keeps a `MeasureError` already raised as it is, and wraps any other thrown value.
 *
 * @param phase - Where the case failed when `error` is none of `MeasureError`, `CalibrationError`
 *   and `SampleStoreError`.
 * @param error - The thrown value.
 * @param teardownError - The failure of the cleanup's teardown after `error`, or `null`.
 * @returns `error` itself when it is a `MeasureError` and `teardownError` is `null`, or a copy of
 *   its phase and cause carrying `teardownError`; a `MeasureError` in phase `calibration` when it is
 *   a `CalibrationError`, or in phase `child` when it is a `SampleStoreError`; otherwise a
 *   `MeasureError` in `phase`. The wrapped ones have `error` as cause and carry `teardownError`.
 */
export function failedIn(
  phase: Phase,
  error: unknown,
  teardownError: MeasureError | null = null,
): MeasureError {
  if (isInstance(error, MeasureError)) {
    return teardownError === null
      ? error
      : new MeasureError(error.phase, error.cause, teardownError);
  }
  let failedPhase = phase;
  if (isInstance(error, CalibrationError)) failedPhase = "calibration";
  else if (isInstance(error, SampleStoreError)) failedPhase = "child";
  return new MeasureError(failedPhase, error, teardownError);
}

/**
 * Reads the collector `measure` runs between samples.
 *
 * @returns The collector, which exists only when the process starts with `--expose-gc`.
 * @throws MeasureError in phase `child` when no collector is exposed.
 */
export function exposedGc(): Collector {
  const gc = globalThis.gc;
  if (typeof gc !== "function") {
    throw new MeasureError(
      "child",
      new Error("measuring requires an exposed gc: run node or bun with --expose-gc"),
    );
  }
  return gc;
}

// ---------------------------------------------------------------------------
// Lifecycle runners
// ---------------------------------------------------------------------------

/** The teardown of a benchmark that gives none. */
export function keep(): void {
  // A state without a teardown is left to the garbage collector.
}

/**
 * Builds one state of a benchmark, checks the setup and the body are synchronous on it, hands it
 * to `use`, then tears it down and checks the teardown is synchronous.
 *
 * Every `try` of the shared-state lifecycle lives here, so `use` holds none above its timed calls.
 * The state stays alive while the caller waits at a collection `use` yields.
 *
 * @param benchmark - The benchmark whose `setup`, `fn` and `teardown` run.
 * @param use - Its steps run on the state once the body's first call has returned without a thenable.
 * @yields Each collection `use` yields.
 * @returns What `use` returned.
 * @throws MeasureError in phase `setup` when `setup` throws, before anything else runs.
 * @throws MeasureError in phase `setup` when `setup` returns a thenable or a value whose `then` read
 *   throws, and in phase `fn` when the body throws or its first call returns either, after teardown
 *   ran; a teardown error, thenable or `then` read error then is attached to the error as its
 *   `teardownError`.
 * @throws MeasureError in phase `calibration` when `use` throws a `CalibrationError`, in phase
 *   `child` when it throws a `SampleStoreError`, in the phase of any `MeasureError` it throws,
 *   otherwise in phase `fn`, after teardown ran; a teardown error, thenable or `then` read error then
 *   is attached to the error as its `teardownError`.
 * @throws MeasureError in phase `teardown` when `teardown` throws, returns a thenable or returns a
 *   value whose `then` read throws, and the body succeeded.
 */
function* withCaseState<State, Result>(
  benchmark: Case<State>,
  use: (state: State) => SamplerSteps<Result>,
): SamplerSteps<Result> {
  const { setup, fn } = benchmark;
  const teardown = benchmark.teardown ?? keep;
  let state: State;
  try {
    state = setup();
  } catch (error) {
    throw new MeasureError("setup", error);
  }
  let result: Result;
  try {
    requireSynchronous(state, "setup");
    requireSynchronous(fn(state), "fn");
    result = yield* use(state);
  } catch (error) {
    throw failedIn("fn", error, tearDownCatching(teardown, state));
  }
  const teardownFailure = tearDownCatching(teardown, state);
  if (teardownFailure !== null) throw teardownFailure;
  return result;
}

function* noSteps(): SamplerSteps<void> {
  // The state's first body call is all its caller asks for.
}

/**
 * Runs a benchmark's callbacks once each on one state, with no timing, and checks each is
 * synchronous.
 *
 * @param benchmark - The benchmark whose `setup`, `fn` and `teardown` run.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback throws, returns a
 *   thenable or returns a value whose `then` read throws, after the state, if built, is torn down; a
 *   failure of that teardown is attached to the error as its `teardownError`.
 */
export function runCaseOnce<State>(benchmark: Case<State>): void {
  withCaseState(benchmark, noSteps).next();
}

/**
 * Runs a shared-state benchmark: builds one state, checks the setup and the body are synchronous,
 * samples it, then tears the state down and checks the teardown is synchronous.
 *
 * @param benchmark - The benchmark.
 * @param sampling - The clock, its resolution, the forced GC, the fixed count if one was given, the
 *   `minTime` and `minSamples` the timing attempts must pass, the growth of a calibrating count, and
 *   the loop warmup's length.
 * @param timing - Receives the start of each timing attempt's samples, after the forced GC and any
 *   loop warmup, and their end, before the sampler checks the run.
 * @returns The run's steps, which yield each collection that answers later and return what the body's
 *   sampler returned. They throw what follows.
 * @throws MeasureError in phase `setup` when `setup` throws, before anything else runs.
 * @throws MeasureError in phase `setup` when `setup` returns a thenable or a value whose `then` read
 *   throws, and in phase `fn` when the body throws or its first call returns either, after teardown
 *   ran; a teardown error, thenable or `then` read error then is attached to the error as its
 *   `teardownError`.
 * @throws MeasureError in phase `calibration` when the sampler refuses a count or a fourth run, and
 *   in phase `child` when the forced GC throws or answers with a failure, or the runtime cannot
 *   allocate the sample store, after teardown ran; a teardown error, thenable or `then` read error
 *   then is attached to the error as its `teardownError`.
 * @throws MeasureError in phase `teardown` when `teardown` throws, returns a thenable or returns a
 *   value whose `then` read throws, and the body succeeded.
 */
function measureSharedState<State>(
  benchmark: Case<State>,
  sampling: SharedStateSampling,
  timing: TimingWindow,
): SamplerSteps {
  return withCaseState(benchmark, (state) =>
    sampleSharedState({
      ...sampling,
      fn: benchmark.fn,
      state,
      beforeTiming: () => {
        timing.startMs = performance.now();
      },
      afterTiming: () => {
        timing.endMs = performance.now();
      },
    }),
  );
}

/**
 * Runs a per-call benchmark's callbacks once on one state and checks each is synchronous.
 *
 * It is a function of its own so that its frame, the last reference to the state, is gone before
 * sampling: a local of {@link measurePerCall} would keep the state reachable through the whole run.
 *
 * @param benchmark - The benchmark whose `setup` and `fn` run.
 * @param teardown - The teardown to run, in place of the benchmark's own.
 * @param inFlight - Holds the state from its setup until its teardown returned.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback returns a thenable or a
 *   value whose `then` read throws; otherwise whatever a callback throws.
 */
function checkFirstCalls<State>(
  benchmark: Pick<Case<State>, "setup" | "fn">,
  teardown: (state: State) => unknown,
  inFlight: InFlight<State>,
): void {
  const { setup, fn } = benchmark;
  const state = setup();
  holdInFlight(inFlight, state);
  requireSynchronous(state, "setup");
  requireSynchronous(fn(state), "fn");
  const returned: unknown = teardown(state);
  releaseInFlight(inFlight);
  requireSynchronous(returned, "teardown");
}

/**
 * Runs a per-call benchmark: checks the setup, the body and the teardown are synchronous on one
 * built state, then samples it, tearing down the state left alive when anything throws. Only that
 * first call of each is checked: the sampled calls reach the sampler unchanged.
 *
 * @param benchmark - The benchmark.
 * @param sampling - The clock, its resolution, the forced GC, the fixed count if one was given, the
 *   `minTime` and `minSamples` the timing attempt must pass, and warmup's floor of wall time.
 * @param timing - Receives the start of the timed samples, once the forced GC's state is torn down,
 *   and their end.
 * @yields The forced GC, when it answers later.
 * @returns What the body's sampler returned.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback throws or its first
 *   call returns a thenable or a value whose `then` read throws, `calibration` when the sampler
 *   refuses a count, and `child` when the forced GC throws or answers with a failure, or the
 *   runtime cannot allocate the sample store, after the state built and not torn down, if any, is
 *   torn down, save one whose teardown threw or returned either; a teardown error, thenable or
 *   `then` read error during that cleanup is attached to the error as its `teardownError`.
 */
function* measurePerCall<State>(
  benchmark: Case<State>,
  sampling: PerCallSampling,
  timing: TimingWindow,
): SamplerSteps {
  const { setup, fn, teardown: caseTeardown } = benchmark;
  // Set only while the case's teardown runs: a throw that leaves it set came from the teardown.
  // The wrapper holds no `try` and keeps no reference to the state, and runs outside every body
  // call's pair of clock reads: only the wall time warmup and timing count includes it.
  let tearingDown = false;
  const trackedTeardown =
    caseTeardown === undefined
      ? keep
      : (state: State): unknown => {
          tearingDown = true;
          const returned = caseTeardown(state);
          tearingDown = false;
          return returned;
        };
  const inFlight: InFlight<State> = { held: false, state: undefined };
  try {
    checkFirstCalls(benchmark, trackedTeardown, inFlight);
    const run = yield* samplePerCall({
      ...sampling,
      beforeTiming: () => {
        timing.startMs = performance.now();
      },
      setup,
      fn,
      teardown: trackedTeardown,
      inFlight,
    });
    timing.endMs = performance.now();
    return run;
  } catch (error) {
    // The phase from the sampler's state when the error reached here, for `failedIn` to fall back
    // to (it maps the sampler's own error classes itself): `setup` with no state in flight,
    // `teardown` while one was being torn down, and `fn` for the rest.
    let phase: Phase = "fn";
    if (!inFlight.held) phase = "setup";
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- `trackedTeardown`'s closure sets the flag, which TypeScript does not track, and a throwing teardown leaves it set.
    else if (tearingDown) phase = "teardown";
    // A state whose teardown threw is left alone rather than torn down a second time.
    const teardownError =
      holds(inFlight) && phase !== "teardown"
        ? tearDownCatching(trackedTeardown, inFlight.state)
        : null;
    throw failedIn(phase, error, teardownError);
  }
}

/** A case callback whose first call `measure` checks for a thenable. */
type Callback = "setup" | "fn" | "teardown";

/**
 * Fails a callback whose call returned a thenable: the samplers time calls, not settled promises,
 * and a setup or teardown that settles later would run on the clock.
 *
 * @param returned - What the callback's call returned.
 * @param callback - The callback that returned it, which is also the phase it fails in.
 * @throws MeasureError in phase `callback` when `returned` has a callable `then`, or when reading
 *   its `then` throws, with the read's error as cause.
 */
export function requireSynchronous(returned: unknown, callback: Callback): void {
  const failure = thenableFailure(returned, callback);
  if (failure !== null) throw failure;
}

/**
 * Checks a callback's return value for a thenable.
 *
 * Before failing, it settles the thenable into a promise whose rejection is handled, so that a
 * rejected thenable raises no unhandled rejection, which on Node ends the measuring process before
 * it reports the failure.
 *
 * @param returned - What the callback's call returned.
 * @param callback - The callback that returned it, which is also the phase it fails in.
 * @returns A `MeasureError` in phase `callback` when `returned` has a callable `then`, or with the
 *   read's error as cause when reading its `then` throws (a getter or a proxy trap); `null`
 *   otherwise. It never throws, so a cleanup that calls it keeps the error already in flight.
 */
function thenableFailure(returned: unknown, callback: Callback): MeasureError | null {
  if ((typeof returned !== "object" && typeof returned !== "function") || returned === null) {
    return null;
  }
  let then: unknown;
  try {
    then = Reflect.get(returned, "then");
  } catch (error) {
    return new MeasureError(callback, error);
  }
  if (typeof then !== "function") return null;
  // A promise's resolve function never throws: a `then` getter or call that throws rejects the
  // new promise instead, so the thenable failure below is the one that surfaces.
  new Promise((resolve) => {
    resolve(returned);
  }).catch(() => undefined);
  return new MeasureError(
    callback,
    new Error(`benchmark ${callback} must be synchronous: it returned a thenable`),
  );
}

/**
 * Tears `state` down and hands back its failure instead of throwing it. On the success path the
 * caller throws that failure; while an error is already in flight, that error wins, so the caller
 * attaches the teardown's failure to it rather than letting it replace the error, which a `finally`
 * would do.
 *
 * @param teardown - The benchmark's teardown.
 * @param state - The state to release.
 * @returns A `MeasureError` in phase `teardown` with the teardown's thrown value as cause, whatever
 *   that value, `null` included, or for a teardown that returned a thenable or a value whose `then`
 *   read throws; `null` when the teardown returned anything else.
 */
export function tearDownCatching<State>(
  teardown: (state: State) => unknown,
  state: State,
): MeasureError | null {
  let returned: unknown;
  try {
    returned = teardown(state);
  } catch (error) {
    return new MeasureError("teardown", error);
  }
  return thenableFailure(returned, "teardown");
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/**
 * Formats a per-call time for an error message, to at most three decimals.
 *
 * @param ns - The time, in nanoseconds.
 * @returns The time as a plain decimal.
 */
function formatNs(ns: number): string {
  return String(Number(ns.toFixed(3)));
}
