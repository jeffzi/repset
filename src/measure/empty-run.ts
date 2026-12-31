/**
 * The empty run: times a body that does nothing, in a benchmark's own lifecycle, so `measure` can
 * tell a body from the loop around it. Spans are in milliseconds.
 *
 * Its loops are functions of their own, never `sampleSharedState` or `samplePerCall`: on Node, a
 * sampling loop that has already run the body reads the empty body about nine times slow (timing
 * record 12). The loops keep the shape of the body's samplers, so they time what the body's loops
 * cost: each is plain synchronous code, and `sampleEmpty`, a generator as the samplers are, yields
 * between two of them alone, at a collection that answers later.
 */

import {
  recordWarmup,
  startWarmup,
  WARMUP_MIN_MS,
  WARMUP_MIN_SAMPLES,
  type SamplerResult,
  type SamplerSteps,
  type Sampling,
} from "./sampler.js";

/** The empty run's timed samples, whatever `minTime` and `minSamples` the body ran on. */
const TIMED_SAMPLES = 64;

/** The empty body the body's reading is compared against. */
export function empty(): void {
  // Times the sampling loop alone.
}

export type EmptyResult = Pick<SamplerResult, "spans" | "callsPerSample">;

/** How a benchmark builds the state its body runs on: one shared by every call, or one per call. */
export type Lifecycle = "sharedState" | "perCall";

interface EmptyOptions extends Sampling {
  /** `sharedState` times batched calls between one pair of clock reads; `perCall` sums per-call spans. */
  readonly kind: Lifecycle;
}

/**
 * The empty body is reached through `fn`, as the samplers reach theirs, so these loops compile as
 * theirs do.
 */
interface Timed {
  readonly now: () => number;
  readonly fn: () => unknown;
}

type TakeSample = (timed: Timed, count: number) => number;

/** Holds what the batched loop's last empty call returned, as the shared-state sampler does. */
const consumed: { value: unknown } = { value: undefined };

/**
 * Times `count` consecutive empty calls between one pair of clock reads, then keeps what the last
 * call returned, as a shared-state sample does.
 *
 * @param timed - The clock and the empty body.
 * @param count - Calls in this sample.
 * @returns The span, in milliseconds.
 */
function batched(timed: Timed, count: number): number {
  const { now, fn } = timed;
  let last: unknown;
  const started = now();
  for (let call = 0; call < count; call++) {
    last = fn();
  }
  const spanMs = now() - started;
  consumed.value = last;
  return spanMs;
}

/**
 * Times each of `count` empty calls between its own pair of clock reads and sums the spans, as a
 * per-call sample does.
 *
 * @param timed - The clock and the empty body.
 * @param count - Calls in this sample.
 * @returns The summed span, in milliseconds.
 */
function summed(timed: Timed, count: number): number {
  const { now, fn } = timed;
  let total = 0;
  for (let call = 0; call < count; call++) {
    const started = now();
    fn();
    total += now() - started;
  }
  return total;
}

/**
 * Runs warmup samples until both {@link WARMUP_MIN_MS} ms on the clock and {@link WARMUP_MIN_SAMPLES}
 * samples have passed, calibrating the count unless one is fixed.
 *
 * @param takeSample - Takes one sample, in the lifecycle's way.
 * @param timed - The clock and the empty body.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @param fixed - The fixed calls per sample, or `undefined` to calibrate one.
 * @returns The count warmup ended on.
 * @throws CalibrationError when the count would pass the sampler's cap, naming the count asked for and
 *   the cap.
 */
function emptyWarmup(
  takeSample: TakeSample,
  timed: Timed,
  resolutionMs: number,
  fixed: number | undefined,
): number {
  const { now } = timed;
  const progress = startWarmup(resolutionMs, fixed);
  const started = now();
  while (progress.samples < WARMUP_MIN_SAMPLES || now() - started < WARMUP_MIN_MS) {
    recordWarmup(progress, takeSample(timed, progress.count));
  }
  return progress.count;
}

/**
 * Fills `spans` with timed samples.
 *
 * @param takeSample - Takes one sample, in the lifecycle's way.
 * @param timed - The clock and the empty body.
 * @param count - Calls per sample.
 * @param spans - Preallocated storage for the spans, in milliseconds.
 */
function timeEmptySamples(
  takeSample: TakeSample,
  timed: Timed,
  count: number,
  spans: Float64Array,
): void {
  for (let stored = 0; stored < spans.length; stored++) {
    spans[stored] = takeSample(timed, count);
  }
}

/**
 * Times the empty body: warmup samples until both {@link WARMUP_MIN_MS} ms on the clock and
 * {@link WARMUP_MIN_SAMPLES} samples have passed, calibrating the count unless one is fixed, then
 * one collection, then {@link TIMED_SAMPLES} timed samples.
 *
 * The time minimum keeps the timed samples on the code the engine settles on: Bun can compile the
 * empty loop partway through a shorter warmup, and the timed samples then read two speeds.
 *
 * @param options - The lifecycle to time it in, the clock, its resolution, the forced GC, and the
 *   fixed count if one was given.
 * @yields The collection, when it answers later, before the first timed sample.
 * @returns The {@link TIMED_SAMPLES} timed spans and the calls per sample they ran.
 * @throws Whatever `collect` throws or the yielded collection fails with, and CalibrationError when
 *   warmup's count would pass the sampler's cap on a calibrated count, naming the count asked for and
 *   the cap.
 */
export function* sampleEmpty(options: EmptyOptions): SamplerSteps<EmptyResult> {
  const { kind, now, resolutionMs, collect, callsPerSample } = options;
  const takeSample = kind === "sharedState" ? batched : summed;
  const timed: Timed = { now, fn: empty };
  const count = emptyWarmup(takeSample, timed, resolutionMs, callsPerSample);
  const spans = new Float64Array(TIMED_SAMPLES);
  const collected = collect();
  if (typeof collected === "object") yield collected;
  timeEmptySamples(takeSample, timed, count, spans);
  return { spans, callsPerSample: count };
}
