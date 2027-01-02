/**
 * The timing loop variants probe's process: takes one reading of one body of
 * `timing-loop-variants.bench.ts` under one variant of one measure, and writes it, as
 * `timing-loop-variants.ts` reads it, to a file.
 *
 *   <runtime> <repset's child flags> timing-loop-variants-child.ts <measure> <body> <variant>
 *     <reading file>
 *
 * It runs the body as `measure` does, through the built package: the body run of the body's kind,
 * with the collector, the inlining guard, the clock and the collection observer `measure` sets up,
 * at the default `minTime` and `minSamples`. On Node every shared-state run through the timing loop
 * gets repset's loop warmup, unless its variant says otherwise. The variants:
 *
 * - `collection`, `repset`: the body run, with repset's collection before each timing attempt, a
 *   minor one then a full one. `full-only`: the same run with a full collection alone.
 * - `empty`, `repset`: after the body run, repset's own empty run of the body's kind.
 *   `after-body`: after the body run, the empty function through the shared-state sampler's loop,
 *   which has already run the body.
 * - `order`, `repset`: the body run alone, repset's collection before each timing attempt.
 *   `empty-first`: repset's own empty run of the body's kind, then the same body run.
 *   `collection-first`: repset's collection before the body's `setup`, then the same body run.
 * - `growth`, a whole number above 1: the body run with the sampler's `zeroStepGrowth` set to it.
 * - `loop-warmup`, `repset`: the body run, whose first collection comes before the loop warmup.
 *   `cold-loop`: the same run with no loop warmup. `collect-after`: the same run with the first
 *   collection between the loop warmup and the first timing attempt.
 * - `per-call-warmup`, `repset`: the body run of a per-call body. `samples-only`: the same run with no
 *   floor of wall time under its warmup, which its samples alone then stop.
 *
 * It writes the run's median time per call in nanoseconds, the empty function's for `empty` and the
 * body's for every other measure: `{"reading": <number>}`. A `growth` process also writes what its
 * warmup did (see {@link GrowthWarmup}), and a `loop-warmup` one its mean and its timing attempts (see
 * {@link BodyRun}). When the run fails, or the measure, body or variant is not known, it writes
 * `{"error": "<phase>: <message>"}` and exits 1.
 *
 * It imports only the built `measure` modules, `bench` and `utils`, and `node:fs`, as repset's own
 * child does: under Bun, module code a child loads moves the timed calls.
 */
import { writeFileSync } from "node:fs";

import { registeredCases } from "../../../dist/bench.js";
import { performanceNow, timerResolutionMs } from "../../../dist/measure/clock.js";
import type { TimingWindow } from "../../../dist/measure/collections.js";
import { empty, sampleEmpty } from "../../../dist/measure/empty-run.js";
import {
  type Case,
  collectGarbage,
  type Collector,
  DEFAULT_MIN_SAMPLES,
  DEFAULT_MIN_TIME,
  failedIn,
  observedBodyRun,
  readiedCollector,
} from "../../../dist/measure/measure.js";
import { finishSampling, type SamplerResult } from "../../../dist/measure/sampler.js";
import { NS_PER_MS, summarize } from "../../../dist/measure/statistics.js";

/**
 * The sampling every run of a process shares: the clock, its resolution and the timing minimums, then
 * what a variant sets, each repset's own when absent.
 */
interface Sampling {
  readonly now: () => number;
  readonly resolutionMs: number;
  readonly callsPerSample: undefined;
  readonly minTime: number;
  readonly minSamples: number;
  readonly zeroStepGrowth?: number;
  readonly loopWarmupMs?: number;
  readonly warmupFloorMs?: number;
}

/**
 * What a `growth` process writes beside its reading.
 *
 * `applied` says whether the warmup read a sample with no clock change, so that its count grew by
 * the factor. The sampler exposes no warmup span, so the child reads it off the clock it hands the
 * sampler: the shared-state warmup reads the clock once at its start and twice around each sample,
 * and reads it nowhere else before its 16th sample, so the second and third reads bracket the
 * first sample, which runs one call. Only that sample can read no change: once a sample reads a
 * step, the next count spans 200 steps and a count never shrinks.
 */
export interface GrowthWarmup {
  /** The clock step, in nanoseconds. */
  readonly stepNs: number;
  readonly applied: boolean;
  /**
   * The samples run before the kept timing attempt: warmup's, the loop warmup's on Node, and every
   * discarded attempt's.
   */
  readonly warmupSamples: number;
  /** The calls each sample of the kept timing attempt ran. */
  readonly callsPerSample: number;
  /**
   * From the warmup's first clock read to the collection before the kept timing attempt, which on Node
   * comes before the loop warmup when the first attempt is kept.
   */
  readonly warmupMs: number;
}

/** What a `loop-warmup` process writes beside its reading. */
export interface BodyRun {
  /** The body's mean time per call, in nanoseconds. */
  readonly mean: number;
  /** The timing attempts taken, the kept one included: above 1 when any was discarded. */
  readonly timingAttemptCount: number;
}

/** What a process writes: its reading, in nanoseconds per call, and what its measure adds to it. */
type Written =
  | { readonly reading: number }
  | ({ readonly reading: number } & GrowthWarmup)
  | ({ readonly reading: number } & BodyRun);

/** The clock reads up to the end of the shared-state warmup's first sample (see {@link GrowthWarmup}). */
const FIRST_SAMPLE_READS = 3;

/**
 * Repset's own variant of every measure whose variants are not growth factors, which every other
 * variant is compared with.
 */
export const REPSET = "repset";

/** The variants of `order`, each a body run after what its name says comes first. */
const ORDERS: ReadonlySet<string> = new Set([REPSET, "empty-first", "collection-first"]);

/** The variants of `loop-warmup`, each a body run whose loop warmup and first collection differ. */
const LOOP_WARMUPS: ReadonlySet<string> = new Set([REPSET, "cold-loop", "collect-after"]);

/**
 * The same clock, keeping its first {@link FIRST_SAMPLE_READS} reads. Every read past them pays one
 * comparison more than {@link performanceNow}'s, the same in every `growth` process whatever its factor.
 *
 * @returns The clock, and the reads it kept, in the order taken.
 */
function firstReadsClock(): { readonly now: () => number; readonly reads: Float64Array } {
  const reads = new Float64Array(FIRST_SAMPLE_READS);
  let taken = 0;
  return {
    now: () => {
      const time = performance.now();
      if (taken < FIRST_SAMPLE_READS) {
        reads[taken] = time;
        taken += 1;
      }
      return time;
    },
    reads,
  };
}

/** The median time per call, in nanoseconds, of a run's samples. */
function medianOf(run: Pick<SamplerResult, "spans" | "callsPerSample">): number {
  return summarize(run.spans, run.callsPerSample).median;
}

/**
 * Runs the body of its kind under the collection observer, with `collect` before each timing
 * attempt, as `measure` does.
 *
 * @param benchmark - The body's case.
 * @param sampling - The clock, its resolution, the timing minimums and what the variant sets.
 * @param collect - The collection before each timing attempt.
 * @param timing - Receives the bounds of the kept timing attempt.
 * @returns What the body's sampler returned.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
async function bodyRun(
  benchmark: Case<unknown>,
  sampling: Sampling,
  collect: () => void,
  timing: TimingWindow = { startMs: 0, endMs: 0 },
): Promise<SamplerResult> {
  const { run } = await observedBodyRun(benchmark, { ...sampling, collect }, timing);
  return run;
}

/** What every run of a process takes: the body's case, the sampling, and repset's collection. */
interface Runs {
  readonly benchmark: Case<unknown>;
  readonly sampling: Sampling;
  readonly collect: () => void;
}

/**
 * Takes an `empty` reading: the body run, then the variant's empty run.
 *
 * @param runs - The body, the sampling and repset's collection.
 * @param variant - `repset`, repset's own empty run, or `after-body`, the empty function through the
 *   shared-state sampler's loop.
 * @returns The empty run's reading.
 * @throws MeasureError from the runs, as `measure` throws it, `after-body`'s empty function included,
 *   and CalibrationError from repset's own empty run when its count would pass the sampler's cap.
 */
export async function emptyReading(runs: Runs, variant: string): Promise<Written> {
  const { benchmark, sampling, collect } = runs;
  await bodyRun(benchmark, sampling, collect);
  const emptyCase: Case<unknown> = { kind: "sharedState", setup: () => undefined, fn: empty };
  const emptyRun =
    variant === REPSET
      ? await finishSampling(sampleEmpty({ kind: benchmark.kind, ...sampling, collect }))
      : await bodyRun(emptyCase, sampling, collect);
  return { reading: medianOf(emptyRun) };
}

/**
 * Takes an `order` reading: what the variant runs first, then the body run.
 *
 * @param runs - The body, the sampling and repset's collection.
 * @param variant - `repset`, nothing first, `empty-first`, repset's own empty run, or
 *   `collection-first`, repset's collection.
 * @returns The body run's reading.
 * @throws MeasureError from the runs or the collection, as `measure` throws it, and
 *   CalibrationError from `empty-first`'s empty run when its count would pass the sampler's cap.
 */
export async function orderReading(runs: Runs, variant: string): Promise<Written> {
  const { benchmark, sampling, collect } = runs;
  if (variant === "empty-first") {
    await finishSampling(sampleEmpty({ kind: benchmark.kind, ...sampling, collect }));
  }
  if (variant === "collection-first") collect();
  return { reading: medianOf(await bodyRun(benchmark, sampling, collect)) };
}

/**
 * Runs the body with its count's growth after a sample that read no clock change set to `factor`,
 * and reads what its warmup did.
 *
 * @param runs - The body, the sampling, whose clock is replaced, and repset's collection.
 * @param factor - The sampler's `zeroStepGrowth`.
 * @returns The reading and the warmup.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
export async function growthReading(runs: Runs, factor: number): Promise<Written> {
  const { benchmark, sampling, collect } = runs;
  const clock = firstReadsClock();
  let lastCollectMs = Number.NaN;
  const run = await bodyRun(
    benchmark,
    { ...sampling, now: clock.now, zeroStepGrowth: factor },
    () => {
      lastCollectMs = performance.now();
      collect();
    },
  );
  const [startMs = Number.NaN] = clock.reads;
  return {
    reading: medianOf(run),
    stepNs: sampling.resolutionMs * NS_PER_MS,
    applied: firstSampleReadNoChange(clock.reads, sampling.resolutionMs),
    warmupSamples: run.warmupSampleCount,
    callsPerSample: run.callsPerSample,
    warmupMs: lastCollectMs - startMs,
  };
}

/**
 * Whether the shared-state warmup's first sample read no clock change (see {@link GrowthWarmup}).
 *
 * @param reads - The clock's first {@link FIRST_SAMPLE_READS} reads, in milliseconds, in the order
 *   taken.
 * @param resolutionMs - The clock's resolution, in milliseconds.
 * @returns Whether the second and third reads lie under half a resolution apart.
 */
export function firstSampleReadNoChange(reads: Float64Array, resolutionMs: number): boolean {
  const [, sampleStartMs = Number.NaN, sampleEndMs = Number.NaN] = reads;
  return Math.round((sampleEndMs - sampleStartMs) / resolutionMs) === 0;
}

/**
 * Takes a `collection` reading: the body run with the variant's collection before each timing
 * attempt.
 *
 * @param runs - The body, the sampling and repset's collection.
 * @param variant - `repset`, repset's collection, or `full-only`, a full collection alone.
 * @param gc - The exposed collector, which `full-only` calls alone.
 * @returns The body run's reading.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
export async function collectionReading(
  runs: Runs,
  variant: string,
  gc: Collector,
): Promise<Written> {
  const { benchmark, sampling, collect } = runs;
  // Any other variant makes a full collection alone, without the minor one repset makes first.
  const collection =
    variant === REPSET
      ? collect
      : () => {
          gc();
        };
  return { reading: medianOf(await bodyRun(benchmark, sampling, collection)) };
}

/**
 * Moves a body run's first collection from before its loop warmup to right before its first timing
 * attempt, leaving the collection before each later attempt where it is.
 *
 * The run calls `collect`, warms its loop, then writes the attempt's start to its timing window right
 * before the first timed sample. So the first `collect` does nothing, and the window's first write
 * collects, then takes the start again, for the window to open after the collection.
 *
 * @param collect - The collection to move.
 * @returns The `collect` and the timing window to hand the body run.
 */
function collectingAfterWarmup(collect: () => void): {
  readonly collect: () => void;
  readonly timing: TimingWindow;
} {
  let collected = false;
  let attemptStartMs = 0;
  return {
    collect: () => {
      if (collected) collect();
    },
    timing: {
      get startMs() {
        return attemptStartMs;
      },
      set startMs(startMs) {
        attemptStartMs = startMs;
        if (collected) return;
        collected = true;
        collect();
        attemptStartMs = performance.now();
      },
      endMs: 0,
    },
  };
}

/**
 * Runs the body with the variant's loop warmup and first collection.
 *
 * @param runs - The body, the sampling and repset's collection.
 * @param variant - `repset`, `cold-loop`, no loop warmup, or `collect-after`, the first collection
 *   after the loop warmup.
 * @returns What the body's sampler returned.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
function loopWarmupRun(runs: Runs, variant: string): Promise<SamplerResult> {
  const { benchmark, sampling, collect } = runs;
  if (variant === "cold-loop") {
    return bodyRun(benchmark, { ...sampling, loopWarmupMs: 0 }, collect);
  }
  if (variant === "collect-after") {
    const moved = collectingAfterWarmup(collect);
    return bodyRun(benchmark, sampling, moved.collect, moved.timing);
  }
  return bodyRun(benchmark, sampling, collect);
}

/**
 * Takes a `loop-warmup` reading: the body run with the variant's loop warmup and first collection.
 *
 * @param runs - The body, the sampling and repset's collection.
 * @param variant - `repset`, `cold-loop`, no loop warmup, or `collect-after`, the first collection
 *   after the loop warmup.
 * @returns The body run's reading, its mean and its timing attempts.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
export async function loopWarmupReading(runs: Runs, variant: string): Promise<Written> {
  const run = await loopWarmupRun(runs, variant);
  const { median, mean } = summarize(run.spans, run.callsPerSample);
  return { reading: median, mean, timingAttemptCount: run.timingAttemptCount };
}

/**
 * Takes a `per-call-warmup` reading: the body run with the variant's floor under its warmup.
 *
 * @param runs - The per-call body, the sampling and repset's collection.
 * @param variant - `repset`, repset's floor of wall time, or `samples-only`, no floor.
 * @returns The body run's reading.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
export async function perCallWarmupReading(runs: Runs, variant: string): Promise<Written> {
  const { benchmark, sampling, collect } = runs;
  const warmed = variant === "samples-only" ? { ...sampling, warmupFloorMs: 0 } : sampling;
  return { reading: medianOf(await bodyRun(benchmark, warmed, collect)) };
}

/** Whether `variant` names a factor `growth` takes: a whole number above 1. */
function isFactor(variant: string): boolean {
  const factor = Number(variant);
  return Number.isSafeInteger(factor) && factor > 1;
}

/** One measure: which variants it takes, and how it reads a body under one of them. */
interface Measure {
  readonly accepts: (variant: string) => boolean;
  readonly read: (runs: Runs, variant: string, gc: Collector) => Promise<Written>;
}

const MEASURES: ReadonlyMap<string, Measure> = new Map<string, Measure>([
  [
    "collection",
    {
      accepts: (variant) => variant === REPSET || variant === "full-only",
      read: collectionReading,
    },
  ],
  [
    "empty",
    { accepts: (variant) => variant === REPSET || variant === "after-body", read: emptyReading },
  ],
  ["order", { accepts: (variant) => ORDERS.has(variant), read: orderReading }],
  ["growth", { accepts: isFactor, read: (runs, variant) => growthReading(runs, Number(variant)) }],
  ["loop-warmup", { accepts: (variant) => LOOP_WARMUPS.has(variant), read: loopWarmupReading }],
  [
    "per-call-warmup",
    {
      accepts: (variant) => variant === REPSET || variant === "samples-only",
      read: perCallWarmupReading,
    },
  ],
]);

/**
 * Takes one variant's reading of one body.
 *
 * @param measure - The measure, a key of {@link MEASURES}.
 * @param variant - The variant of the measure.
 * @param benchmark - The body's case.
 * @returns The reading, in nanoseconds per call, and what the measure adds to it.
 * @throws Error naming the measure and variant when either is not known.
 * @throws MeasureError from {@link readiedCollector}, when no garbage collector is exposed or
 *   `bun:jsc` cannot be loaded, and from the runs, as `measure` throws it.
 * @throws CalibrationError from repset's own empty run, under `empty` and `order`, when its count
 *   would pass the sampler's cap.
 */
async function readingOf(
  measure: string,
  variant: string,
  benchmark: Case<unknown>,
): Promise<Written> {
  const gc = await readiedCollector(benchmark);
  const sampling: Sampling = {
    now: performanceNow,
    resolutionMs: timerResolutionMs(performanceNow),
    callsPerSample: undefined,
    minTime: DEFAULT_MIN_TIME,
    minSamples: DEFAULT_MIN_SAMPLES,
  };
  const runs: Runs = {
    benchmark,
    sampling,
    collect: () => {
      collectGarbage(gc);
    },
  };
  const entry = MEASURES.get(measure);
  if (entry === undefined || !entry.accepts(variant)) {
    throw new Error(`no variant ${variant} of measure ${measure}`);
  }
  return entry.read(runs, variant, gc);
}

/**
 * Finds a body among the cases the bench file registered.
 *
 * @param body - The body's name.
 * @returns Its case.
 * @throws Error naming `body` when the bench file registers no case of that name.
 */
function caseOf(body: string): Case<unknown> {
  const found = registeredCases().find(({ id }) => id === body);
  if (found === undefined) {
    throw new Error(`timing-loop-variants.bench.ts registers no body ${body}`);
  }
  return found.case;
}

/**
 * Names what failed in the phase `measure` would file it under: a run's own phase, `calibration`
 * for a sampler's refusal, `child` for anything else thrown.
 *
 * @param error - The value thrown.
 * @returns The phase and the message, as `<phase>: <message>`.
 */
export function failureOf(error: unknown): string {
  const failure = failedIn("child", error);
  return `${failure.phase}: ${failure.message}`;
}

/* istanbul ignore if -- @preserve Only a spawned process runs this block, where coverage
   cannot see it. tests/scripts/design-timing-loop-variants.test.ts runs this script that way. */
if (import.meta.main) {
  const [measure = "", body = "", variant = "", readingPath = ""] = process.argv.slice(2);
  try {
    await import("./timing-loop-variants.bench.js");
    writeFileSync(readingPath, JSON.stringify(await readingOf(measure, variant, caseOf(body))));
  } catch (error) {
    writeFileSync(readingPath, JSON.stringify({ error: failureOf(error) }));
    process.exitCode = 1;
  }
}
