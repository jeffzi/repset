/**
 * The per-call sampler, for a body that consumes its state, so every call runs on a fresh one. Each
 * call builds a state, runs the body once on it between a pair of clock reads, then tears it down; a
 * sample's span is the sum of its calls' spans, so no setup or teardown lands inside one. It takes a
 * single timing attempt, so its `collect` runs once, and it has no loop warmup. Spans are in
 * milliseconds.
 *
 * `samplePerCall` is a generator, so that its caller can wait at a collection that answers later.
 * Its loops, and every function they call down to the body, are plain synchronous code: no `try`,
 * `catch`, `finally`, `async` function, generator or Promise lies between the sampler and the timed
 * calls (VISION #1), since any of those changes how the engine compiles the loop. Error handling
 * belongs to the caller, which finds the state in flight in `inFlight`.
 *
 * The module reads no Node builtin, so it loads in a browser page.
 *
 * Why each rule and constant here is what it is, and when to measure it again:
 * `docs/design/timing.md`.
 */

import {
  calibratedSampleMs,
  type CollectionAnswer,
  recordWarmup,
  sampleBuffer,
  type SamplerResult,
  type SamplerSteps,
  type Sampling,
  startWarmup,
  type TimedMinimums,
  WARMUP_MIN_SAMPLES,
  warmedUp,
  type WarmupResult,
} from "./sampler.js";

/** The samples a per-call warmup runs before it stops, once its floor of wall time has passed too. */
const PER_CALL_WARMUP_SAMPLES = 1000;

/** The least wall time, in milliseconds, a per-call warmup of short samples takes unless given one. */
const PER_CALL_WARMUP_FLOOR_MS = 500;

/** The wall time, in milliseconds, that stops a per-call warmup of long samples before its samples have run. */
const PER_CALL_WARMUP_LIMIT_MS = 3000;

/** What the per-call sampler is handed beyond the lifecycle and the holder of the state in flight. */
export interface PerCallSampling extends Sampling, TimedMinimums {
  /**
   * The least wall time, in milliseconds, warmup takes before its samples alone can stop it. Absent
   * or `undefined` takes {@link PER_CALL_WARMUP_FLOOR_MS}.
   */
  readonly warmupFloorMs?: number | undefined;
}

/**
 * The state a per-call run built and has not torn down. The sampler sets `state` and then `held`
 * on setup, and clears both once its teardown returned, so a caller that catches a throw from the
 * sampler can tear down the state left in flight. `held`, not `state`, says whether one is: a
 * setup may return `undefined`.
 */
export interface InFlight<State> {
  /** Whether a state was built and not yet torn down; while it is, `state` is that state. */
  held: boolean;
  state: State | undefined;
}

/**
 * Records a state built and not yet torn down: `state` first, then `held`.
 *
 * @param inFlight - The holder to write.
 * @param state - The state just built.
 */
export function holdInFlight<State>(inFlight: InFlight<State>, state: State): void {
  inFlight.state = state;
  inFlight.held = true;
}

/**
 * Records that the state in flight was torn down: `held` first, then `state`.
 *
 * @param inFlight - The holder to clear.
 */
export function releaseInFlight<State>(inFlight: InFlight<State>): void {
  inFlight.held = false;
  inFlight.state = undefined;
}

/**
 * Whether `inFlight` holds a state, narrowing `state` to it: while `held` is set, the sampler
 * keeps `state` the one in flight, whatever its value.
 *
 * @param inFlight - The holder to read.
 * @returns `held`.
 */
export function holds<State>(inFlight: InFlight<State>): inFlight is { held: true; state: State } {
  return inFlight.held;
}

interface PerCallOptions<State> extends PerCallSampling {
  /** Builds the fresh state one body call consumes. */
  readonly setup: () => State;
  /** The benchmark body; every call receives a state built for it alone. */
  readonly fn: (state: State) => void;
  /** Tears down a state once its body call returned. */
  readonly teardown: (state: State) => void;
  /** Receives the state in flight; no two states are ever alive at once. */
  readonly inFlight: InFlight<State>;
  /** Runs right before the first timed sample, once the forced GC's state is torn down. */
  readonly beforeTiming?: () => void;
}

type PerCall<State> = Pick<PerCallOptions<State>, "now" | "setup" | "fn" | "teardown" | "inFlight">;

/**
 * Times `count` body calls, each on a state built just before its clock reads and torn down
 * just after.
 *
 * @param perCall - The clock, the lifecycle, and the holder of the state in flight.
 * @param count - Calls in this sample.
 * @returns The sum of the calls' spans, in milliseconds.
 * @throws Whatever `setup`, `fn` or `teardown` throws, leaving the state in flight in
 *   `perCall.inFlight`.
 */
function perCallSample<State>(perCall: PerCall<State>, count: number): number {
  const { now, setup, fn, teardown, inFlight } = perCall;
  let summed = 0;
  for (let call = 0; call < count; call++) {
    const state = setup();
    holdInFlight(inFlight, state);
    const started = now();
    fn(state);
    summed += now() - started;
    teardown(state);
    releaseInFlight(inFlight);
  }
  return summed;
}

/**
 * Runs warmup samples until both {@link PER_CALL_WARMUP_SAMPLES} samples and `floorMs` of wall time
 * have passed, or until both {@link PER_CALL_WARMUP_LIMIT_MS} ms of wall time and
 * {@link WARMUP_MIN_SAMPLES} samples have, whichever comes first, calibrating the count unless one was
 * fixed. The wall time includes every setup and teardown.
 *
 * @param perCall - The clock, the lifecycle, and the holder of the state in flight.
 * @param resolutionMs - The timer resolution, in milliseconds.
 * @param fixed - The fixed calls per sample, or `undefined` to calibrate one.
 * @param floorMs - The least wall time, in milliseconds, before the samples alone can stop warmup.
 * @returns The count warmup ended on, and the samples it ran.
 * @throws Whatever `setup`, `fn` or `teardown` throws, and CalibrationError when the calibrated count
 *   would pass `ceil(MIN_RESOLUTIONS_PER_SAMPLE × resolution / SHORTEST_BODY_MS)`, naming the count asked for and the cap, before any
 *   sample runs it.
 */
function perCallWarmup<State>(
  perCall: PerCall<State>,
  resolutionMs: number,
  fixed: number | undefined,
  floorMs: number,
): WarmupResult {
  const { now } = perCall;
  const progress = startWarmup(resolutionMs, fixed);
  const started = now();
  let elapsedMs = 0;
  while (
    (progress.samples < PER_CALL_WARMUP_SAMPLES || elapsedMs < floorMs) &&
    (progress.samples < WARMUP_MIN_SAMPLES || elapsedMs < PER_CALL_WARMUP_LIMIT_MS)
  ) {
    const spanMs = perCallSample(perCall, progress.count);
    elapsedMs = now() - started;
    recordWarmup(progress, spanMs);
  }
  return warmedUp(progress);
}

/**
 * Fills `spans` with timed samples until it is full, or until both `minTime` of wall time, every
 * setup and teardown included, and `minSamples` have passed.
 *
 * @param perCall - The clock, the lifecycle, and the holder of the state in flight.
 * @param count - Calls per sample.
 * @param spans - Preallocated storage for the spans, in milliseconds.
 * @param minimums - The wall time and the samples the run must pass.
 * @returns The filled part of `spans`, and the run's wall time from before its first sample's first
 *   setup to after its last sample's last teardown.
 * @throws Whatever `setup`, `fn` or `teardown` throws.
 */
function timePerCallSamples<State>(
  perCall: PerCall<State>,
  count: number,
  spans: Float64Array,
  minimums: TimedMinimums,
): Pick<SamplerResult, "spans" | "timingMs"> {
  const { now } = perCall;
  const { minTime, minSamples } = minimums;
  const capacity = spans.length;
  let stored = 0;
  const started = now();
  let elapsedMs = 0;
  while (stored < capacity && (stored < minSamples || elapsedMs < minTime)) {
    spans[stored] = perCallSample(perCall, count);
    elapsedMs = now() - started;
    stored += 1;
  }
  return { spans: spans.subarray(0, stored), timingMs: elapsedMs };
}

/**
 * Builds one state, runs the body on it outside any clock read, then calls `collect` while it is
 * alive, and leaves it in flight.
 *
 * It is a function of its own, and hands nothing back but the collection's answer, so that no frame
 * refers to the state once it returned: {@link samplePerCall} waits for the answer with the state
 * reachable from `perCall.inFlight` alone, and {@link tearDownInFlight} clears that before timing.
 *
 * @param perCall - The lifecycle, and the holder of the state in flight.
 * @param collect - The forced GC.
 * @returns What `collect` returned.
 * @throws Whatever `setup`, `fn` or `collect` throws, leaving the state in flight in
 *   `perCall.inFlight`.
 */
function collectOnFreshState<State>(
  perCall: PerCall<State>,
  collect: () => CollectionAnswer,
): CollectionAnswer {
  const { setup, fn, inFlight } = perCall;
  const state = setup();
  holdInFlight(inFlight, state);
  fn(state);
  return collect();
}

/**
 * Tears down the state {@link collectOnFreshState} left in flight.
 *
 * It is a function of its own so that its frame, the last reference to the state, is gone before
 * timing: a local of {@link samplePerCall} would keep the state reachable through every timed sample.
 *
 * @param perCall - The lifecycle, and the holder of the state in flight.
 * @throws Whatever `teardown` throws, leaving the state in flight in `perCall.inFlight`.
 */
function tearDownInFlight<State>({ teardown, inFlight }: PerCall<State>): void {
  if (!holds(inFlight)) return;
  teardown(inFlight.state);
  releaseInFlight(inFlight);
}

/**
 * Warms a perCall body up, collects once, then times every sample, each call on a fresh state.
 *
 * Warmup runs {@link PER_CALL_WARMUP_SAMPLES} samples and at least `warmupFloorMs` of wall time; long
 * samples stop it sooner, at {@link PER_CALL_WARMUP_LIMIT_MS} ms and {@link WARMUP_MIN_SAMPLES} samples.
 *
 * Before timing, {@link collectOnFreshState} runs the forced GC with one state alive, which stays alive
 * until the collection has answered; {@link tearDownInFlight} then tears it down. `beforeTiming` runs
 * after that teardown. Timing takes samples until both `minTime`, in wall time with every setup and
 * teardown, and `minSamples` have passed, or the sample buffer is full; a run that fills the store is
 * returned as it is. The store holds `minTime` filled with samples of {@link calibratedSampleMs},
 * rounded up, plus `minSamples`, whether or not the count was fixed, and is allocated before the
 * forced GC, so its allocation never lands in a timed sample. No two states
 * are ever alive at once, and no torn-down state stays reachable from this function while it times.
 *
 * @param options - The lifecycle, the forced GC, the callback before timing, the holder of the state
 *   in flight, `minTime` and `minSamples`, the clock, and warmup's floor of wall time.
 * @yields The collection, when it answers later, before the first timed sample.
 * @returns The timed spans, the calls per sample, `timingAttemptCount` of 1 (this sampler never
 *   checks a timing attempt or times again), warmup's samples without the forced GC's call, and
 *   the timed run's wall time, every setup and teardown in it included.
 * @throws Whatever `setup`, `fn`, `teardown`, `collect` or `beforeTiming` throws, or the yielded
 *   collection fails with, leaving the state built and not torn down, if any, in
 *   `options.inFlight`; SampleStoreError when the runtime cannot allocate the sample buffer, before
 *   the forced GC; and CalibrationError when warmup's calibrated count would pass the sampler's cap,
 *   naming the count asked for and the cap, before any sample runs it.
 */
export function* samplePerCall<State>(options: PerCallOptions<State>): SamplerSteps {
  const { setup, fn, teardown, callsPerSample, now, resolutionMs, inFlight } = options;
  const perCall: PerCall<State> = { now, setup, fn, teardown, inFlight };
  const warmed = perCallWarmup(
    perCall,
    resolutionMs,
    callsPerSample,
    options.warmupFloorMs ?? PER_CALL_WARMUP_FLOOR_MS,
  );
  const buffer = sampleBuffer(options, calibratedSampleMs(resolutionMs));
  const collected = collectOnFreshState(perCall, options.collect);
  if (typeof collected === "object") yield collected;
  tearDownInFlight(perCall);
  options.beforeTiming?.();
  const { spans, timingMs } = timePerCallSamples(perCall, warmed.callsPerSample, buffer, options);
  return {
    spans,
    callsPerSample: warmed.callsPerSample,
    timingAttemptCount: 1,
    warmupSampleCount: warmed.warmupSampleCount,
    timingMs,
  };
}
