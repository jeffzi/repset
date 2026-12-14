/**
 * The memory pass: the samples it takes of a case, in which order, and the readings it makes of
 * them. {@link heapPass} yields one sample request at a time, so a Node child answers each with the
 * synchronous samplers below, and a browser page can answer across awaits.
 *
 * The pass reads the bytes a sample of body calls allocates, and those of a sample of as many calls
 * of a function that does nothing, in the case's own lifecycle: the paired difference cancels the
 * bytes the pass itself allocates per sample. Nothing inside a sample may allocate beyond what the
 * empty sample allocates alike: the readings go into a buffer allocated before the first sample,
 * per-call states are built before the sample starts, and the calls run in an indexed loop. Each
 * sample runs between two of the pass's steps, never across one.
 *
 * Why each rule and constant of the pass is what it is, and when to measure it again:
 * `docs/design/memory.md`.
 */
import type {
  Measured,
  MeasuredBytes,
  MeasuredRetained,
  MeasureRequest,
} from "../child-protocol.js";
import { valueAt } from "../utils.js";
import {
  type Case,
  type Collector,
  failedIn,
  keep,
  MeasureError,
  type Phase,
  requireSynchronous,
  statisticsOfSorted,
  tearDownCatching,
  withCaseState,
} from "./measure.js";

/** The calls per sample the pass starts at, before any halving. */
export const PASS_CALLS = 64;

/**
 * The bytes one sample may read. The profiler costs time and native memory per recorded
 * allocation, and no allocation it records is smaller than 16 bytes, so this holds a sample of a
 * body whose bytes per call are steady to at most 1 000 000 recorded allocations.
 */
export const SAMPLE_BYTES = 16_000_000;

/**
 * The clean pairs the pass keeps at one count, the extra pairs it may take at one call, and the
 * retained readings it takes; see the retained record in docs/design/memory.md.
 */
const PASS_PAIRS = 21;

// ---------------------------------------------------------------------------
// The pass's steps
// ---------------------------------------------------------------------------

/** One sample the pass asks for: which sampler takes it, of what, and at how many calls. */
export interface SampleRequest<Sampler> {
  readonly sampler: Sampler;
  /** A sample of the case's body, or of a function that does nothing. */
  readonly sample: "body" | "empty";
  readonly calls: number;
}

/** What a sample read. */
export interface SampleAnswer {
  readonly bytes: number;
  /** Whether a collection landed inside the sample; `false` where the reading needs no such check. */
  readonly flagged: boolean;
}

/**
 * Steps that yield each sample request, are resumed with its answer, and return what they read.
 *
 * A host whose sample throws hands the thrown value to the steps' `throw`, so the pass tears down
 * the states it left alive and throws the failure. Steps left unfinished tear nothing down.
 */
export type SampleSteps<Sampler, Result> = Generator<SampleRequest<Sampler>, Result, SampleAnswer>;

/** The samplers a host takes the pass's samples with, whatever it calls one. */
export interface HeapSamplers<Sampler> {
  readonly allocated: Sampler;
  /** Reads the bytes alive at a sample's end; `null` when the pass reads no retained bytes. */
  readonly retained: Sampler | null;
}

/** The states a pass samples on: the one a shared-state case built, or those a per-call case's run holds. */
export type PassStates<State> =
  | { readonly kind: "sharedState"; readonly state: State }
  | {
      readonly kind: "perCall";
      /** The case's teardown, or one that keeps the state. */
      readonly teardown: (state: State) => unknown;
      readonly run: PassRun<State>;
    };

/** What bounds the calls the pass's doubling reaches. */
export interface PassLimits {
  /** The most calls per sample the pass starts at, before any halving: a whole number of 1 or more. */
  readonly startCalls: number;
  /** The bytes one sample may read; when infinite, the pass takes no doubling sample. */
  readonly budget: number;
}

/** What a heap pass reads once its doubling samples are taken, each taken when its steps run. */
export interface HeapReadings<Sampler> {
  /** Takes the pairs, starting at the calls the doubling allows. */
  readonly pairs: () => SampleSteps<Sampler, MeasuredBytes>;
  /**
   * Takes the retained readings at half the calls the doubling allows, at least one, or returns
   * `null` when the pass reads no retained bytes.
   */
  readonly retained: () => SampleSteps<Sampler, MeasuredRetained | null>;
}

/** Which of the memory pass's blocks a request asks for. */
export type HeapAsked = Pick<MeasureRequest, "memory" | "retained">;

/** The memory pass's blocks of the report's measurement entry, `null` for one that was not asked. */
export type HeapBlocks = Pick<Measured, "memory" | "retained">;

/**
 * Runs the heap pass on a case: checks that its callbacks are synchronous, takes the doubling
 * samples, then takes what `read` asks, and tears down every state it built.
 *
 * It keeps the rules of `withCaseState`, which cannot hold a state alive across a host's awaits. A
 * shared-state case's one state lives through every sample; a per-call case's states are built and
 * torn down around each.
 *
 * @param benchmark - The case to read.
 * @param samplersOn - Builds the host's samplers on the case's states, before the first sample.
 * @param limits - What bounds the calls the doubling reaches.
 * @param read - The steps that take what the caller asks of the pass.
 * @yields Each sample request of the pass.
 * @returns What `read` returned.
 * @throws MeasureError in phase `setup`, `fn` or `teardown` when that callback throws or its first
 *   call returns a thenable or a value whose `then` read throws, and in the phase of a
 *   `MeasureError` the host's sample threw, after every state left alive is torn down; a cleanup
 *   teardown's failure is attached as its `teardownError`.
 */
export function* heapPass<State, Sampler, Result>(
  benchmark: Case<State>,
  samplersOn: (states: PassStates<State>) => HeapSamplers<Sampler>,
  limits: PassLimits,
  read: (readings: HeapReadings<Sampler>) => SampleSteps<Sampler, Result>,
): SampleSteps<Sampler, Result> {
  const teardown = benchmark.teardown ?? keep;
  const run: PassRun<State> = { slots: [], built: 0, phase: "setup" };
  try {
    if (benchmark.kind === "perCall") {
      withCaseState(benchmark, keep);
      return yield* passSteps(samplersOn({ kind: "perCall", teardown, run }), limits, read);
    }
    const state = sharedState(benchmark, run);
    const result = yield* passSteps(samplersOn({ kind: "sharedState", state }), limits, read);
    tearDownStates(teardown, run);
    return result;
  } catch (error) {
    const phase = run.phase;
    throw failedIn(phase, error, tearDownStates(teardown, run, false));
  }
}

/**
 * Builds a shared-state case's one state and checks its setup and body are synchronous on it.
 *
 * @param benchmark - The case.
 * @param run - Holds the state and the callback running, for the caller's cleanup.
 * @returns The state, once the body's first call has returned without a thenable.
 * @throws MeasureError in phase `setup` or `fn` when that callback returned a thenable or a value
 *   whose `then` read throws.
 * @throws The value `setup` or `fn` threw, with `run.phase` naming the one that threw it.
 */
function sharedState<State>({ setup, fn }: Case<State>, run: PassRun<State>): State {
  buildStates(setup, run, 1);
  const state = stateAt(run, 0);
  requireSynchronous(state, "setup");
  run.phase = "fn";
  requireSynchronous(fn(state), "fn");
  return state;
}

/**
 * Takes the blocks a request asks for.
 *
 * @param asked - Whether to take the pairs; the retained readings are taken whenever the pass reads
 *   retained bytes.
 * @returns The steps {@link heapPass} reads with.
 */
export function readBlocks(
  asked: HeapAsked,
): <Sampler>(readings: HeapReadings<Sampler>) => SampleSteps<Sampler, HeapBlocks> {
  return function* blocks(readings) {
    return {
      memory: asked.memory ? yield* readings.pairs() : null,
      retained: yield* readings.retained(),
    };
  };
}

/**
 * Takes the doubling samples, then what `read` asks.
 *
 * @param samplers - The host's samplers.
 * @param limits - What bounds the doubling.
 * @param read - The steps that take what the caller asks of the pass.
 * @yields The doubling samples' requests, then those of `read`.
 * @returns What `read` returned.
 * @throws What a sample throws.
 */
function* passSteps<Sampler, Result>(
  { allocated, retained }: HeapSamplers<Sampler>,
  limits: PassLimits,
  read: (readings: HeapReadings<Sampler>) => SampleSteps<Sampler, Result>,
): SampleSteps<Sampler, Result> {
  const pairCalls = yield* doubledCalls(allocated, limits);
  return yield* read({
    pairs: () => takePairs(allocated, pairCalls),
    *retained() {
      return retained === null ? null : yield* takeRetained(retained, halvedCalls(pairCalls));
    },
  });
}

/**
 * The calls per sample the pairs start at, read from body samples of 1, 2, 4 and so on calls.
 *
 * The doubling goes on while the last sample had no collection inside, twice its bytes stay under
 * the budget, and its calls are under the most allowed; the pairs then start at its calls. A sample
 * that a collection lands inside, or that reads the budget or more, ends the doubling and sends the
 * pairs to half its calls, at least one. A doubling sample is not paired with an empty one, so its
 * bytes include the pass's own, which only lowers the start.
 *
 * @param sampler - Takes the case's samples.
 * @param limits - The most calls per sample, and the bytes one sample may read.
 * @yields Each doubling sample's request.
 * @returns The calls per sample the pairs start at, from 1 to the most allowed.
 * @throws What a sample throws.
 */
function* doubledCalls<Sampler>(
  sampler: Sampler,
  { startCalls, budget }: PassLimits,
): SampleSteps<Sampler, number> {
  if (budget === Number.POSITIVE_INFINITY) return startCalls;
  let calls = 1;
  for (;;) {
    const { bytes, flagged } = yield { sampler, sample: "body", calls };
    if (flagged || bytes >= budget) return halvedCalls(calls);
    if (calls >= startCalls || 2 * bytes >= budget) return calls;
    calls = Math.min(2 * calls, startCalls);
  }
}

/** Half of `calls`, rounded down, and at least one. */
function halvedCalls(calls: number): number {
  return Math.max(1, Math.floor(calls / 2));
}

/**
 * Takes {@link PASS_PAIRS} retained readings at `calls` calls per sample. Each takes a body sample
 * and an empty sample at `calls` and at twice `calls`, and reads the body's bytes less the empty's
 * at twice the count, less the same difference at the count, over `calls`: what every sample retains
 * whatever its calls, such as a state the body replaces on each call, cancels. No reading is
 * dropped, since a collection inside a sample frees nothing the reading counts.
 *
 * @param sampler - Takes the case's samples with the retained reading.
 * @param calls - The calls per sample of the smaller count: a whole number of 1 or more.
 * @yields Each retained sample's request.
 * @returns The `retained` block of the readings, in bytes per call.
 * @throws What a sample throws.
 */
function* takeRetained<Sampler>(
  sampler: Sampler,
  calls: number,
): SampleSteps<Sampler, MeasuredRetained> {
  const readings = new Float64Array(PASS_PAIRS);
  for (let index = 0; index < PASS_PAIRS; index++) {
    const atCalls = yield* pairedDifference(sampler, calls);
    const atTwiceCalls = yield* pairedDifference(sampler, 2 * calls);
    readings[index] = (atTwiceCalls.bytes - atCalls.bytes) / calls;
  }
  return {
    stats: statisticsOfSorted(readings.toSorted()),
    sampling: { callsPerSample: calls },
    rawSamples: null,
  };
}

/**
 * Takes a body sample and an empty sample of as many calls.
 *
 * @param sampler - Takes the case's samples.
 * @param calls - The calls per sample.
 * @yields The body sample's request, then the empty sample's.
 * @returns The body sample's bytes less the empty sample's, flagged when either sample is.
 * @throws What a sample throws.
 */
function* pairedDifference<Sampler>(
  sampler: Sampler,
  calls: number,
): SampleSteps<Sampler, SampleAnswer> {
  const body = yield { sampler, sample: "body", calls };
  const empty = yield { sampler, sample: "empty", calls };
  return { bytes: body.bytes - empty.bytes, flagged: body.flagged || empty.flagged };
}

/**
 * Takes pairs of a body sample and an empty sample until {@link PASS_PAIRS} are clean. A flagged
 * pair halves the calls per sample and starts the count again; at one call, it is taken again, up to
 * {@link PASS_PAIRS} extra pairs.
 *
 * @param sampler - Takes the case's samples.
 * @param startCalls - The calls per sample the first pair takes.
 * @yields Each pair's body sample request, then its empty sample request.
 * @returns The `memory` block of the pairs kept at the final calls per sample.
 * @throws What a sample throws.
 */
function* takePairs<Sampler>(
  sampler: Sampler,
  startCalls: number,
): SampleSteps<Sampler, MeasuredBytes> {
  const differences = new Float64Array(PASS_PAIRS);
  let calls = startCalls;
  let kept = 0;
  let extras = 0;
  while (kept < PASS_PAIRS) {
    const pair = yield* pairedDifference(sampler, calls);
    if (!pair.flagged) {
      differences[kept] = pair.bytes / calls;
      kept++;
    } else if (calls > 1) {
      calls = halvedCalls(calls);
      kept = 0;
    } else if (extras < PASS_PAIRS) {
      extras++;
    } else {
      break;
    }
  }
  return {
    stats: kept === 0 ? null : statisticsOfSorted(differences.subarray(0, kept).toSorted()),
    sampling: { callsPerSample: calls },
    rawSamples: null,
  };
}

// ---------------------------------------------------------------------------
// The synchronous samplers
// ---------------------------------------------------------------------------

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
 * What the pass's samples share: the collector and the forced collection before each sample, the
 * reading and the detector, and the last sample's bytes.
 */
export interface PassWindow {
  readonly gc: Collector;
  readonly collect: (gc: Collector) => void;
  readonly reading: SampleReading;
  readonly detector: CollectionDetector;
  /** The last sample's bytes, in its one element. */
  readonly lastBytes: Float64Array;
}

/** Takes one body sample or one empty sample of `calls` calls; returns whether it was flagged. */
export interface PassSampler {
  readonly body: (calls: number) => boolean;
  readonly empty: (calls: number) => boolean;
}

/**
 * Holds what the last call of the latest shared-state body sample returned, so the engine cannot
 * treat the body's result as dead.
 */
const consumed: { value: unknown } = { value: undefined };

/** Stands in for `fn` in the empty sample, so its loop costs what the body sample's loop costs. */
function emptyBody(): void {
  // Calls nothing and allocates nothing.
}

/** The bytes the window's last sample read. */
export function lastSampleBytes(window: PassWindow): number {
  return valueAt(window.lastBytes, 0);
}

/**
 * Runs the forced collection, starts the detector and starts the sample's reading.
 *
 * @param window - The collector and the forced collection, the reading and the detector.
 * @throws MeasureError in phase `child` when the collection, the detector or the reading throws.
 */
function openSample(window: PassWindow): void {
  window.collect(window.gc);
  try {
    window.detector.start();
    window.reading.start();
  } catch (error) {
    throw new MeasureError("child", error);
  }
}

/**
 * Stops the detector, then the sample's reading, whose stop may run a collection of its own that
 * the detector must not count.
 *
 * @param window - The reading, the detector and the last sample's bytes.
 * @returns Whether the detector counted a collection inside the sample.
 * @throws MeasureError in phase `child` when the reading or the detector throws.
 */
function closeSample(window: PassWindow): boolean {
  try {
    const collections = window.detector.stop();
    window.lastBytes[0] = window.reading.stop();
    return collections > 0;
  } catch (error) {
    throw new MeasureError("child", error);
  }
}

/**
 * Samples a case on the states its pass holds.
 *
 * @param benchmark - The case.
 * @param states - The pass's states.
 * @param window - The collector, the reading, the detector and the last sample's bytes.
 * @returns The sampler.
 */
export function samplerOn<State>(
  benchmark: Case<State>,
  states: PassStates<State>,
  window: PassWindow,
): PassSampler {
  return states.kind === "perCall"
    ? perCallSampler(benchmark, states.teardown, states.run, window)
    : sharedStateSampler(benchmark.fn, states.state, window);
}

/**
 * Samples a shared-state case on its one state.
 *
 * @param fn - The body.
 * @param state - The state every call runs on.
 * @param window - The collector, the reading, the detector and the last sample's bytes.
 * @returns The sampler.
 */
function sharedStateSampler<State>(
  fn: (state: State) => unknown,
  state: State,
  window: PassWindow,
): PassSampler {
  return {
    body: (calls) => {
      openSample(window);
      let last: unknown;
      for (let call = 0; call < calls; call++) last = fn(state);
      const flagged = closeSample(window);
      consumed.value = last;
      return flagged;
    },
    empty: (calls) => {
      openSample(window);
      for (let call = 0; call < calls; call++) emptyBody();
      return closeSample(window);
    },
  };
}

/**
 * The states a pass has built and not torn down, and the callback running. Each state sits
 * in a slot of its own, so a state that is `undefined` reads back as one.
 */
export interface PassRun<State> {
  readonly slots: Array<{ readonly state: State }>;
  built: number;
  phase: Phase;
}

/**
 * Samples a per-call case: each sample builds its states before it starts and tears them down
 * after it stops, so it never holds more states than its calls.
 *
 * @param benchmark - The case.
 * @param teardown - The case's teardown, or one that keeps the state.
 * @param run - Holds the states and the callback running, for the caller's cleanup.
 * @param window - The collector, the reading, the detector and the last sample's bytes.
 * @returns The sampler.
 */
function perCallSampler<State>(
  benchmark: Case<State>,
  teardown: (state: State) => unknown,
  run: PassRun<State>,
  window: PassWindow,
): PassSampler {
  const { setup, fn } = benchmark;
  return {
    body: (calls) => {
      buildStates(setup, run, calls);
      openSample(window);
      run.phase = "fn";
      for (let call = 0; call < calls; call++) fn(stateAt(run, call));
      const flagged = closeSample(window);
      tearDownStates(teardown, run);
      return flagged;
    },
    empty: (calls) => {
      buildStates(setup, run, calls);
      openSample(window);
      for (let call = 0; call < calls; call++) emptyBody();
      const flagged = closeSample(window);
      tearDownStates(teardown, run);
      return flagged;
    },
  };
}

/**
 * The state `run` built at `index`.
 *
 * @param run - The built states.
 * @param index - A built state's index, below `run.built`.
 * @returns The state, whatever its value.
 * @throws RangeError when no state was built at `index`.
 */
function stateAt<State>(run: PassRun<State>, index: number): State {
  return valueAt(run.slots, index).state;
}

/**
 * Builds states into a run, counting each as built once its setup returns, and marks `setup` as the
 * callback running.
 *
 * @param setup - Builds one state.
 * @param run - Receives the states and the count built; its phase becomes `setup`.
 * @param calls - The number of states to build.
 * @throws The value `setup` threw, with the states built before it still counted in `run.built`.
 */
function buildStates<State>(setup: () => State, run: PassRun<State>, calls: number): void {
  run.phase = "setup";
  for (let call = 0; call < calls; call++) {
    run.slots[call] = { state: setup() };
    run.built = call + 1;
  }
}

/**
 * Tears down every state `run` holds, each once, whatever an earlier teardown did.
 *
 * @param teardown - The case's teardown.
 * @param run - The states built and not torn down; none are left afterwards, and its slots are
 *   emptied, those past the built count included, so no torn-down state stays reachable into a
 *   later sample, where its collection would land between that sample's readings.
 * @param throwing - Whether to throw the first teardown's failure, or hand it back.
 * @returns The first teardown's failure, or `null` when none failed.
 * @throws MeasureError in phase `teardown` when `throwing` and a teardown threw or returned a
 *   thenable.
 */
function tearDownStates<State>(
  teardown: (state: State) => unknown,
  run: PassRun<State>,
  throwing = true,
): MeasureError | null {
  const built = run.built;
  run.built = 0;
  run.phase = "teardown";
  let failure: MeasureError | null = null;
  for (let call = 0; call < built; call++) {
    const failed = tearDownCatching(teardown, stateAt(run, call));
    failure ??= failed;
  }
  run.slots.length = 0;
  if (throwing && failure !== null) throw failure;
  return failure;
}
