/**
 * The memory pass's samples: a body sample and an empty sample per pair, each between a forced
 * collection and the detector's and the reading's stops, the pairs taken until enough are clean, and
 * the retained readings taken at two counts.
 */
import type { MeasuredMemory } from "../child-protocol.js";
import type { CollectionDetector, SampleReading } from "../child.js";
import { valueAt } from "../utils.js";
import {
  type Case,
  MeasureError,
  type Phase,
  statisticsOfSorted,
  tearDownCatching,
} from "./measure.js";

/**
 * The clean pairs the pass keeps at one count, the extra pairs it may take at one call, and the
 * retained readings it takes.
 */
const PASS_PAIRS = 21;

/** The exposed collector, which the pass requires and hands to its forced collection. */
export type Collector = NonNullable<typeof globalThis.gc>;

/**
 * What the pass's samples share: the collector and the forced collection before each sample, the
 * reading and the detector, and the current sample's readings.
 */
export interface PassWindow {
  readonly gc: Collector;
  readonly collect: (gc: Collector) => void;
  readonly reading: SampleReading;
  readonly detector: CollectionDetector;
  /** The last sample's bytes. */
  readonly readings: Float64Array;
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

/**
 * Takes pairs of a body sample and an empty sample until {@link PASS_PAIRS} are clean. A flagged
 * pair halves the calls per sample and starts the count again; at one call, it is taken again, up to
 * {@link PASS_PAIRS} extra pairs.
 *
 * @param sampler - Takes the case's samples.
 * @param window - Holds each sample's readings.
 * @param startCalls - The calls per sample the first pair takes, as {@link doubledCalls} gives them.
 * @returns The `memory` block of the pairs kept at the final calls per sample.
 * @throws What a sample throws.
 */
export function takePairs(
  sampler: PassSampler,
  window: PassWindow,
  startCalls: number,
): MeasuredMemory {
  const differences = new Float64Array(PASS_PAIRS);
  let calls = startCalls;
  let kept = 0;
  let extras = 0;
  while (kept < PASS_PAIRS) {
    const bodyFlagged = sampler.body(calls);
    const bodyDelta = sampleBytes(window);
    const emptyFlagged = sampler.empty(calls);
    if (!bodyFlagged && !emptyFlagged) {
      differences[kept] = (bodyDelta - sampleBytes(window)) / calls;
      kept++;
    } else if (calls > 1) {
      calls = Math.floor(calls / 2);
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

/**
 * Takes {@link PASS_PAIRS} retained readings at `calls` calls per sample. Each takes a body sample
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
export function takeRetained(
  sampler: PassSampler,
  window: PassWindow,
  calls: number,
): MeasuredMemory {
  const readings = new Float64Array(PASS_PAIRS);
  for (let index = 0; index < PASS_PAIRS; index++) {
    const once = retainedDifference(sampler, window, calls);
    readings[index] = (retainedDifference(sampler, window, 2 * calls) - once) / calls;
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
  const body = sampleBytes(window);
  sampler.empty(calls);
  return body - sampleBytes(window);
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
export function doubledCalls(
  sampler: PassSampler,
  window: PassWindow,
  mostCalls: number,
  budget: number,
): number {
  if (budget === Number.POSITIVE_INFINITY) return mostCalls;
  let calls = 1;
  for (;;) {
    const flagged = sampler.body(calls);
    const bytes = sampleBytes(window);
    if (flagged || bytes >= budget) return Math.max(1, Math.floor(calls / 2));
    if (calls >= mostCalls || 2 * bytes >= budget) return calls;
    calls = Math.min(2 * calls, mostCalls);
  }
}

function sampleBytes(window: PassWindow): number {
  return valueAt(window.readings, 0);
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
 * @param window - The reading, the detector and the readings.
 * @returns Whether the detector counted a collection inside the sample.
 * @throws MeasureError in phase `child` when the reading or the detector throws.
 */
function closeSample(window: PassWindow): boolean {
  try {
    const collections = window.detector.stop();
    window.readings[0] = window.reading.stop();
    return collections > 0;
  } catch (error) {
    throw new MeasureError("child", error);
  }
}

/**
 * Samples a shared-state case on its one state.
 *
 * @param fn - The body.
 * @param state - The state every call runs on.
 * @param window - The collector, the reading, the detector and the readings.
 * @returns The sampler.
 */
export function sharedStateSampler<State>(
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
 * The states a per-call pass has built and not torn down, and the callback running. Each state sits
 * in a slot of its own, so a state that is `undefined` reads back as one.
 */
export interface PerCallRun<State> {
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
 * @param window - The collector, the reading, the detector and the readings.
 * @returns The sampler.
 */
export function perCallSampler<State>(
  benchmark: Case<State>,
  teardown: (state: State) => unknown,
  run: PerCallRun<State>,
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
function stateAt<State>(run: PerCallRun<State>, index: number): State {
  return valueAt(run.slots, index).state;
}

/** Builds `calls` states into `run`, counting each as built once its setup returns. */
function buildStates<State>(setup: () => State, run: PerCallRun<State>, calls: number): void {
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
export function tearDownStates<State>(
  teardown: (state: State) => unknown,
  run: PerCallRun<State>,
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
