/**
 * The shared-state sampler and the contract every sampler shares: the `Sampling` options, the
 * `SamplerResult` a sampler returns, the steps it yields, and the clock, warmup and calibration code
 * `samplePerCall` and the empty run reuse. Spans are in milliseconds.
 *
 * `sampleSharedState` warms up to calibrate the calls per sample, then takes timing attempts, each
 * after a collection, every sample on the caller's single state. When the caller asks for a loop
 * warmup, it runs the timing loop itself for that long between the first collection and the first
 * attempt, since the warmup before the collection runs a loop of its own and leaves that one cold.
 *
 * A sampler is a generator, so that its caller can wait at a collection that answers later (see
 * {@link SamplerSteps}); {@link finishSampling} is that caller's wait. Its loops, and every function
 * they call down to the body, are plain synchronous code: no `try`, `catch`, `finally`, `async`
 * function, generator or Promise lies between the sampler and the timed calls (VISION #1), since any
 * of those changes how the engine compiles the loop. A sampler never yields while a loop runs. Error
 * handling and teardown belong to the caller.
 *
 * The module imports only the generic helpers and reads no Node builtin, so it loads in a browser
 * page.
 *
 * Why each rule and constant here is what it is, and when to measure it again:
 * `docs/design/timing.md`.
 */

import { valueAt } from "../utils.js";

/** Every sample spans at least this many multiples of the timer resolution once warmup calibrates its count. */
const MIN_RESOLUTIONS_PER_SAMPLE = 200;

/** A warmup sample that read no clock change multiplies its count by this: a zero span gives no ratio. */
const ZERO_STEP_GROWTH = 100;

/**
 * The shortest body, in milliseconds (0.01 ns), whose sample of {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution the cap keeps reachable.
 *
 * It must stay below what the shared-state empty body reads on every runtime, or every shared-state
 * case at a calibrated count fails there. It must also keep the cap under 2^31 at every runtime's
 * clock step, so a loop's counter fits an int32.
 */
const SHORTEST_BODY_MS = 1e-8;

/** The least time, on the sampler's clock, the shared-state and empty runs' warmups take. */
export const WARMUP_MIN_MS = 250;

/** The fewest warmup samples either sampler runs. */
export const WARMUP_MIN_SAMPLES = 16;

/** What each round of the loop warmup passes before its count is checked: about 20 ms of samples. */
const LOOP_WARMUP_ROUND: TimedMinimums = { minTime: 20, minSamples: 1 };

/** The most timing attempts a calibrated count takes before the sampler gives up. */
const MAX_TIMING_ATTEMPTS = 3;

// ---------------------------------------------------------------------------
// Sampler contract
// ---------------------------------------------------------------------------

/**
 * A sampler's refusal to time a body within its calibration: a count past the cap, or a third timing attempt
 * discarded too. `measure` tells it from an error the body throws by its class, never its message.
 */
export class CalibrationError extends Error {
  override name = "CalibrationError";
}

/**
 * A sample store the runtime cannot allocate, since `minTime` or `minSamples` asks for too many
 * samples. `measure` tells it from an error the body throws by its class, never its message.
 */
export class SampleStoreError extends Error {
  override name = "SampleStoreError";
}

/** What a forced GC returns: a promise when the collection answers later, nothing when it has run. */
export type CollectionAnswer = void | Promise<unknown>;

/**
 * A sampler's steps: they yield each collection that answers later, are resumed once it has answered,
 * and return what the sampler read. A collection that answers at once yields nothing, so the sampler
 * goes straight on, with no turn of the event loop in between.
 *
 * A caller whose collection fails hands the error to the steps' `throw`, which throws it from the
 * sampler. Steps left unfinished tear nothing down.
 */
export type SamplerSteps<Result = SamplerResult> = Generator<Promise<unknown>, Result, void>;

/**
 * Runs a sampler's steps to their end, waiting at each collection that answers later. The steps run
 * without a turn of the event loop up to the first such collection, so to their end when there is none.
 *
 * @param steps - The sampler's steps.
 * @returns What the steps returned.
 * @throws What the steps throw, a failed collection's error included, once the steps have handled it.
 */
export async function finishSampling<Result>(steps: SamplerSteps<Result>): Promise<Result> {
  let step = steps.next();
  while (step.done !== true) {
    try {
      await step.value;
    } catch (error) {
      step = steps.throw(error);
      continue;
    }
    step = steps.next();
  }
  return step.value;
}

/** What every sampler is handed beyond the body: the clock, its resolution, the forced GC, a fixed count. */
export interface Sampling {
  /** The clock, in milliseconds. */
  readonly now: () => number;
  readonly resolutionMs: number;
  /**
   * Runs before every timing attempt, once the count is calibrated: once for a sampler that takes one
   * run, and again after each run the shared-state sampler discards. The shared-state sampler's loop
   * warmup runs between the first collection and the first attempt.
   *
   * It returns a promise when the collection answers later, and nothing when it has already run.
   */
  readonly collect: () => CollectionAnswer;
  /**
   * Calls per sample to run instead of calibrating one; bypasses the cap, and the shared-state
   * sampler's run check. Absent or `undefined` calibrates.
   */
  readonly callsPerSample?: number | undefined;
}

/**
 * What a body sampler's timing attempt must pass before it stops: both, unless the sample buffer fills
 * first. The empty run takes neither.
 */
export interface TimedMinimums {
  /**
   * The time, in milliseconds, the timed samples span at least: on the sampler's clock for the
   * shared-state sampler, in wall time with every setup and teardown for the per-call one.
   */
  readonly minTime: number;
  /** The fewest timed samples; each sample runs `callsPerSample` calls. */
  readonly minSamples: number;
}

/** What the shared-state sampler is handed beyond the body, its state and its callbacks. */
export interface SharedStateSampling extends Sampling, TimedMinimums {
  /**
   * What a calibrating count is multiplied by after a sample that read no clock change. Absent or
   * `undefined` takes {@link ZERO_STEP_GROWTH}.
   */
  readonly zeroStepGrowth?: number | undefined;
  /**
   * The least time, in milliseconds on the sampler's clock, the body runs in the timing loop after the
   * first collection and before the first timing attempt, at a calibrated count. Absent, `undefined`
   * or 0 runs none, and so does a fixed count.
   */
  readonly loopWarmupMs?: number | undefined;
}

interface SharedStateOptions<State> extends SharedStateSampling {
  readonly fn: (state: State) => unknown;
  /** The one state every sample runs on; the caller builds and tears it down. */
  readonly state: State;
  /** Runs right before every timing attempt's first sample, after the collection and any loop warmup. */
  readonly beforeTiming?: () => void;
  /** Runs after every timing attempt's last sample, before the run is checked. */
  readonly afterTiming?: () => void;
}

export interface SamplerResult {
  /** The kept run's spans, in milliseconds, one per sample it took. */
  readonly spans: Float64Array;
  /** The count every sample of the kept run ran, or the fixed count when one was given. */
  readonly callsPerSample: number;
  /** How many timing attempts were taken, the kept one included. */
  readonly timingAttemptCount: number;
  /**
   * The samples run before the kept run: warmup's, the loop warmup's included, plus every sample of
   * each discarded timing attempt. A call outside any clock read, such as the per-call sampler's
   * collection run, is not a sample.
   */
  readonly warmupSampleCount: number;
  /**
   * The kept run's length on the sampler's clock, in milliseconds, from the start of its first
   * sample to the end of its last; for the per-call sampler, every setup and teardown in between
   * included.
   */
  readonly timingMs: number;
}

export type WarmupResult = Pick<SamplerResult, "callsPerSample" | "warmupSampleCount">;

// ---------------------------------------------------------------------------
// Count calibration
// ---------------------------------------------------------------------------

/**
 * The span, in milliseconds, of a sample at the {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution a calibrated count reaches.
 *
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @returns {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution, in milliseconds.
 */
export function calibratedSampleMs(resolutionMs: number): number {
  return MIN_RESOLUTIONS_PER_SAMPLE * resolutionMs;
}

/**
 * Allocates a sample buffer that holds `minTime` filled with samples of `sampleMs`, rounded up, plus
 * `minSamples`, so a run whose samples span `sampleMs` or more passes both minimums before it fills.
 *
 * @param minimums - The timed time and sample minimums.
 * @param sampleMs - The span, in milliseconds, each sample is expected to reach.
 * @returns The zeroed store.
 * @throws SampleStoreError when the runtime cannot allocate that many samples, naming both minimums
 *   and the samples they ask for, with the runtime's error as cause.
 */
export function sampleBuffer(minimums: TimedMinimums, sampleMs: number): Float64Array {
  const { minTime, minSamples } = minimums;
  const capacity = Math.ceil(minTime / sampleMs) + minSamples;
  try {
    return new Float64Array(capacity);
  } catch (error) {
    throw new SampleStoreError(
      `a minimum time of ${String(minTime)} ms and a minimum of ${String(minSamples)} samples need room for ${String(capacity)} samples, more than the runtime can allocate`,
      { cause: error },
    );
  }
}

/**
 * How many multiples of the timer resolution a span covers, rounded to the nearest: warmup, the run check and the count
 * growth all count multiples this way, so they agree.
 *
 * @param spanMs - The span, in milliseconds.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @returns The span's whole multiples of the resolution.
 */
function resolutionsIn(spanMs: number, resolutionMs: number): number {
  return Math.round(spanMs / resolutionMs);
}

/**
 * The shortest span that read a clock change, so far: a span that read none never counts.
 *
 * @param shortest - The shortest span so far, or 0 when none has read a clock change.
 * @param spanMs - The span to consider, in milliseconds.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @returns `spanMs` when it read a clock change and is shorter than `shortest`, or `shortest` is 0;
 *   otherwise `shortest`.
 */
function shortestReadingStep(shortest: number, spanMs: number, resolutionMs: number): number {
  const readStep = resolutionsIn(spanMs, resolutionMs) > 0;
  return readStep && (shortest === 0 || spanMs < shortest) ? spanMs : shortest;
}

/**
 * The count the next warmup sample runs, from the span of the sample that just ended.
 *
 * @param count - The count that sample ran.
 * @param spanMs - That sample's span, in milliseconds.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @param growth - What `count` is multiplied by when the span read no clock change.
 * @returns `count` when the span reached {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution; otherwise the count scaled up to reach {@link MIN_RESOLUTIONS_PER_SAMPLE}
 *   times the resolution, rounded up, or `growth` times `count` when the span read no clock change.
 */
function calibratedCount(
  count: number,
  spanMs: number,
  resolutionMs: number,
  growth: number,
): number {
  const multiples = resolutionsIn(spanMs, resolutionMs);
  if (multiples >= MIN_RESOLUTIONS_PER_SAMPLE) {
    return count;
  }
  if (multiples === 0) {
    return count * growth;
  }
  return Math.ceil((count * MIN_RESOLUTIONS_PER_SAMPLE) / multiples);
}

/**
 * Refuses a count that passes `ceil(MIN_RESOLUTIONS_PER_SAMPLE × resolution / SHORTEST_BODY_MS)`.
 *
 * @param next - The count asked for.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @returns `next`.
 * @throws CalibrationError when `next` passes the cap, naming the count asked for and the cap.
 */
function withinCap(next: number, resolutionMs: number): number {
  const cap = Math.ceil(calibratedSampleMs(resolutionMs) / SHORTEST_BODY_MS);
  if (next > cap) {
    throw new CalibrationError(
      `warmup asked for ${String(next)} calls per sample, above the cap of ${String(cap)}`,
    );
  }
  return next;
}

// ---------------------------------------------------------------------------
// Warmup bookkeeping
// ---------------------------------------------------------------------------

/**
 * Either sampler's warmup bookkeeping between samples. Each sampler keeps its own loop, stop rule
 * and call to its own sample function, so no sampling loop runs another sampler's body.
 */
interface WarmupProgress {
  /** The calls the next warmup sample runs. */
  count: number;
  /** The warmup samples recorded so far. */
  samples: number;
  readonly resolutionMs: number;
  /** The fixed calls per sample, or `undefined` when warmup calibrates the count. */
  readonly fixed: number | undefined;
  /** What the count is multiplied by after a sample that read no clock change. */
  readonly growth: number;
}

/**
 * Creates the warmup state a sampler's loop passes to `recordWarmup`, one sample at a time.
 *
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @param fixed - The fixed calls per sample, or `undefined` to calibrate one.
 * @param growth - What the count is multiplied by after a sample that read no clock change.
 * @returns Progress with no sample recorded, whose count is `fixed`, or 1 when calibrating.
 */
export function startWarmup(
  resolutionMs: number,
  fixed: number | undefined,
  growth: number = ZERO_STEP_GROWTH,
): WarmupProgress {
  return { count: fixed ?? 1, samples: 0, resolutionMs, fixed, growth };
}

/**
 * Records a warmup sample: the count the next sample runs is calibrated again unless it was fixed.
 *
 * @param progress - The warmup's bookkeeping, updated in place.
 * @param spanMs - The span of the sample that just ran `progress.count` calls, in milliseconds.
 * @throws CalibrationError when the next count passes `ceil(MIN_RESOLUTIONS_PER_SAMPLE × resolution / SHORTEST_BODY_MS)`, naming the count
 *   asked for and the cap, before any sample runs it.
 */
export function recordWarmup(progress: WarmupProgress, spanMs: number): void {
  progress.samples += 1;
  if (progress.fixed === undefined) {
    progress.count = withinCap(
      calibratedCount(progress.count, spanMs, progress.resolutionMs, progress.growth),
      progress.resolutionMs,
    );
  }
}

/**
 * Reads the count to time at and the warmup samples taken off a finished warmup.
 *
 * @param progress - The warmup's bookkeeping after its last sample.
 * @returns The count warmup ended on, and the samples it recorded.
 */
export function warmedUp(progress: WarmupProgress): WarmupResult {
  return { callsPerSample: progress.count, warmupSampleCount: progress.samples };
}

// ---------------------------------------------------------------------------
// Shared-state timing loop
// ---------------------------------------------------------------------------

type Timed<State> = Pick<SharedStateOptions<State>, "now" | "fn" | "state">;

/**
 * Holds what the last sample's last call returned, so the engine cannot treat the body's result as
 * dead. One store per sample, after the clock read: a store on every call costs about 2 ns per call
 * on Node and hides a deleted body from the empty-body check.
 */
const consumed: { value: unknown } = { value: undefined };

/**
 * Times `count` consecutive calls of the body on its state between one pair of clock reads, then
 * keeps what the last call returned until the next sample replaces it.
 *
 * @param timed - The clock, the body, and its state.
 * @param count - Calls in this sample.
 * @returns The span, in milliseconds.
 * @throws Whatever the body throws.
 */
function sharedStateSample<State>(timed: Timed<State>, count: number): number {
  const { now, fn, state } = timed;
  let last: unknown;
  const started = now();
  for (let call = 0; call < count; call++) {
    last = fn(state);
  }
  const spanMs = now() - started;
  consumed.value = last;
  return spanMs;
}

/** What the shared-state warmup settles: its count, and the span a fixed count sizes the store by. */
interface SharedStateWarmup extends WarmupResult {
  /**
   * The shortest warmup sample that read a clock change, or one resolution when none did, in
   * milliseconds.
   */
  readonly shortestMs: number;
}

/**
 * Runs warmup samples until both {@link WARMUP_MIN_MS} ms and
 * {@link WARMUP_MIN_SAMPLES} samples have passed, calibrating the count unless
 * one was fixed.
 *
 * @param timed - The clock, the body, and its state.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @param fixed - The fixed calls per sample, or `undefined` to calibrate one.
 * @param growth - What the count is multiplied by after a sample that read no clock change.
 * @returns The count warmup ended on, the samples it ran, and its shortest sample that read a clock change.
 * @throws Whatever the body throws, and CalibrationError when the count would pass the cap, before any
 *   sample runs it.
 */
function sharedStateWarmup<State>(
  timed: Timed<State>,
  resolutionMs: number,
  fixed: number | undefined,
  growth: number,
): SharedStateWarmup {
  const { now } = timed;
  const progress = startWarmup(resolutionMs, fixed, growth);
  let shortestMs = 0;
  const started = now();
  while (progress.samples < WARMUP_MIN_SAMPLES || now() - started < WARMUP_MIN_MS) {
    const spanMs = sharedStateSample(timed, progress.count);
    shortestMs = shortestReadingStep(shortestMs, spanMs, resolutionMs);
    recordWarmup(progress, spanMs);
  }
  return { ...warmedUp(progress), shortestMs: shortestMs === 0 ? resolutionMs : shortestMs };
}

/** How a timing attempt ended. */
interface TimedAttempt {
  /** How many entries of the sample buffer the run filled. */
  readonly stored: number;
  /** Whether the store filled before both `minTime` and `minSamples` had passed. */
  readonly cutShort: boolean;
  /** The run's length on the sampler's clock, in milliseconds. */
  readonly lengthMs: number;
}

/**
 * Fills `spans` with timed samples until both `minTime` and `minSamples` have passed, or `spans` is
 * full, then reads the run's length once, after its last sample, so the loop takes no extra read.
 *
 * @param timed - The clock, the body, and its state.
 * @param count - Calls per sample.
 * @param spans - Preallocated storage for the spans, in milliseconds.
 * @param minimums - The time, on the sampler's clock, and the samples the run must pass.
 * @returns How many entries of `spans` were filled, whether the store filled first, and the run's
 *   length.
 * @throws Whatever the body throws.
 */
function timeSharedStateSamples<State>(
  timed: Timed<State>,
  count: number,
  spans: Float64Array,
  minimums: TimedMinimums,
): TimedAttempt {
  const { now } = timed;
  const { minTime, minSamples } = minimums;
  let stored = 0;
  let cutShort = false;
  const started = now();
  while (stored < minSamples || now() - started < minTime) {
    if (stored === spans.length) {
      cutShort = true;
      break;
    }
    spans[stored] = sharedStateSample(timed, count);
    stored += 1;
  }
  return { stored, cutShort, lengthMs: now() - started };
}

/**
 * Runs one timing attempt: the before-timing callback, the timed samples, then the after-timing
 * callback.
 *
 * @param timed - The clock, the body, and its state.
 * @param count - Calls per sample.
 * @param spans - Preallocated storage for the spans, in milliseconds.
 * @param options - The `beforeTiming` callback that runs before the first sample, the `afterTiming`
 *   callback that runs after the last one, before the run is checked (either absent means nothing),
 *   and the `minTime` and `minSamples` the run must pass.
 * @returns How many entries of `spans` were filled, whether the store filled first, and the run's
 *   length.
 * @throws Whatever the body, `beforeTiming` or `afterTiming` throws.
 */
function timingAttempt<State>(
  timed: Timed<State>,
  count: number,
  spans: Float64Array,
  options: Pick<
    SharedStateOptions<State>,
    "beforeTiming" | "afterTiming" | "minTime" | "minSamples"
  >,
): TimedAttempt {
  const { minTime, minSamples } = options;
  options.beforeTiming?.();
  // An object of the same shape as LOOP_WARMUP_ROUND: V8 discards the loop code the loop warmup
  // compiled when the attempt hands it an object of another shape, such as `options`.
  const run = timeSharedStateSamples(timed, count, spans, { minTime, minSamples });
  options.afterTiming?.();
  return run;
}

/**
 * Whether the median of a run's samples (the upper median for an even count) spans at least
 * {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution, counted as warmup counts them.
 *
 * @param spans - The run's spans alone, in milliseconds.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @returns `true` when the median sample is long enough, `false` when it falls short.
 * @throws {RangeError} When `spans` is empty.
 */
function medianReachesMinimum(spans: Float64Array, resolutionMs: number): boolean {
  const median = valueAt(spans.toSorted(), spans.length >> 1);
  return resolutionsIn(median, resolutionMs) >= MIN_RESOLUTIONS_PER_SAMPLE;
}

/**
 * Whether a timing attempt keeps its spans: it passed `minTime` and `minSamples` before filling the store,
 * and its median sample spans at least {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution.
 *
 * @param spans - The sample buffer the run filled from its start.
 * @param run - How many entries the run filled, and whether the store filled first.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @returns `true` when the run is kept, `false` when it is discarded.
 * @throws {RangeError} When a run that was not cut short stored no sample, which a `minSamples`
 *   below 1 allows.
 */
function isKept(spans: Float64Array, run: TimedAttempt, resolutionMs: number): boolean {
  return !run.cutShort && medianReachesMinimum(spans.subarray(0, run.stored), resolutionMs);
}

/**
 * The count that follows a run whose samples fell short, a discarded timing attempt or a round of the
 * loop warmup: the smallest at which that run's shortest sample would have spanned
 * {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution, and at least one call more than it ran.
 * Samples that read no clock change are left out of the shortest.
 *
 * @param count - The count the run ran.
 * @param spans - The run's spans, in milliseconds.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @param growth - What `count` is multiplied by when no sample read a clock change.
 * @returns The next count, or `growth` times `count` when no sample read a clock change.
 * @throws CalibrationError when the next count passes `ceil(MIN_RESOLUTIONS_PER_SAMPLE × resolution / SHORTEST_BODY_MS)`, naming the count asked
 *   for and the cap.
 */
function grownCount(
  count: number,
  spans: Float64Array,
  resolutionMs: number,
  growth: number,
): number {
  let shortest = 0;
  for (const span of spans) {
    shortest = shortestReadingStep(shortest, span, resolutionMs);
  }
  return withinCap(
    Math.max(calibratedCount(count, shortest, resolutionMs, growth), count + 1),
    resolutionMs,
  );
}

/**
 * Runs the body in the timing loop, in rounds of {@link LOOP_WARMUP_ROUND}, until the rounds have
 * lasted `loopWarmupMs`, and grows the count after each round whose median sample falls short.
 *
 * The rounds go through `timeSharedStateSamples`, the function the timing attempts run, because the
 * engine compiles each loop on its own: warming any other leaves the attempts' loop cold. A round
 * that fills `spans` before its 20 ms are over is a short round, never a reason to grow the count,
 * since the caller's minimums size `spans` and can make it smaller than a round.
 *
 * @param timed - The clock, the body, and its state.
 * @param count - The calls per sample of the first round.
 * @param spans - The sample buffer; every round overwrites it from the start.
 * @param options - The timer resolution, what the count is multiplied by when no sample of a round
 *   read a clock change, and the least time the rounds last together (0 runs none).
 * @returns The count the last round left, and the samples the rounds ran.
 * @throws Whatever the body throws, and CalibrationError when a grown count would pass the cap, before
 *   any sample runs it.
 * @throws {RangeError} When a round stores no sample, which an empty `spans` causes.
 */
function loopWarmup<State>(
  timed: Timed<State>,
  count: number,
  spans: Float64Array,
  options: {
    readonly resolutionMs: number;
    readonly growth: number;
    readonly loopWarmupMs: number;
  },
): WarmupResult {
  const { resolutionMs, growth, loopWarmupMs } = options;
  let callsPerSample = count;
  let warmupSampleCount = 0;
  let warmedMs = 0;
  while (warmedMs < loopWarmupMs) {
    const round = timeSharedStateSamples(timed, callsPerSample, spans, LOOP_WARMUP_ROUND);
    const roundSpans = spans.subarray(0, round.stored);
    warmedMs += round.lengthMs;
    warmupSampleCount += round.stored;
    if (!medianReachesMinimum(roundSpans, resolutionMs)) {
      callsPerSample = grownCount(callsPerSample, roundSpans, resolutionMs, growth);
    }
  }
  return { callsPerSample, warmupSampleCount };
}

/**
 * Warms the body up, then times samples on the caller's one state in timing attempts, collecting
 * before each.
 *
 * At a calibrated count, the first collection is followed by the loop warmup, when `loopWarmupMs` asks
 * for one: samples run through the timing loop and dropped, which grow the count when they fall short.
 * A later attempt gets its collection alone, since the attempt before it warmed the loop.
 *
 * A run takes samples until both `minTime`, on the sampler's clock, and `minSamples` have passed, or
 * the sample buffer is full. Unless the count was fixed, a run whose median sample spans under {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution,
 * or that filled the store first, is discarded: the count grows from its shortest sample and the
 * sampler times again, at most three runs in all. The check runs after `timeSharedStateSamples` returns, never
 * inside the timing loop. A fixed-count run that fills the store is returned as it is.
 *
 * The sample buffer holds `minTime` filled with samples of {@link MIN_RESOLUTIONS_PER_SAMPLE} times the resolution for a calibrated count, or of
 * warmup's shortest sample that read a clock change for a fixed one (one resolution when none did), rounded up,
 * plus `minSamples`. It is allocated before the first collection, so its allocation never lands in a
 * timed sample. Every run refills it from the start.
 *
 * @param options - The body, its state, the forced GC, the callbacks around each run, `minTime` and
 *   `minSamples`, the clock, the growth of a calibrating count, and the loop warmup's length.
 * @yields Each collection that answers later, before the samples that follow it.
 * @returns The kept run's spans and calls per sample, the timing attempts taken, the samples of both
 *   warmups plus every discarded run's, and the kept run's length on the sampler's clock.
 * @throws Whatever `fn`, `collect`, `beforeTiming` or `afterTiming` throws, or a yielded collection
 *   fails with; CalibrationError when warmup's or a grown count would pass
 *   `ceil(MIN_RESOLUTIONS_PER_SAMPLE × resolution / SHORTEST_BODY_MS)`, naming the count asked for
 *   and the cap; and CalibrationError when the third run is discarded too, naming the count a fourth
 *   would need and the runs taken.
 * @throws SampleStoreError when the runtime cannot allocate the sample buffer, before the first
 *   collection.
 * @throws {RangeError} When, at a calibrated count, `minTime` and `minSamples` of 0 leave a run or a
 *   round of the loop warmup with no sample.
 */
export function* sampleSharedState<State>(options: SharedStateOptions<State>): SamplerSteps {
  const { fn, state, callsPerSample, now, resolutionMs } = options;
  const calibrated = callsPerSample === undefined;
  const growth = options.zeroStepGrowth ?? ZERO_STEP_GROWTH;
  const timed: Timed<State> = { now, fn, state };
  const warmed = sharedStateWarmup(timed, resolutionMs, callsPerSample, growth);
  const spans = sampleBuffer(
    options,
    calibrated ? calibratedSampleMs(resolutionMs) : warmed.shortestMs,
  );
  let calls = warmed.callsPerSample;
  let warmupSampleCount = warmed.warmupSampleCount;
  let timingAttemptCount = 1;
  const collected = options.collect();
  if (typeof collected === "object") yield collected;
  if (calibrated) {
    const looped = loopWarmup(timed, calls, spans, {
      resolutionMs,
      growth,
      loopWarmupMs: options.loopWarmupMs ?? 0,
    });
    calls = looped.callsPerSample;
    warmupSampleCount += looped.warmupSampleCount;
  }
  let run = timingAttempt(timed, calls, spans, options);
  if (calibrated) {
    while (!isKept(spans, run, resolutionMs)) {
      calls = grownCount(calls, spans.subarray(0, run.stored), resolutionMs, growth);
      if (timingAttemptCount === MAX_TIMING_ATTEMPTS) {
        throw new CalibrationError(
          `${String(timingAttemptCount)} timing attempts were discarded; the next would need ${String(calls)} calls per sample`,
        );
      }
      warmupSampleCount += run.stored;
      const collectedAgain = options.collect();
      if (typeof collectedAgain === "object") yield collectedAgain;
      run = timingAttempt(timed, calls, spans, options);
      timingAttemptCount += 1;
    }
  }
  return {
    spans: spans.subarray(0, run.stored),
    callsPerSample: calls,
    timingAttemptCount,
    warmupSampleCount,
    timingMs: run.lengthMs,
  };
}
