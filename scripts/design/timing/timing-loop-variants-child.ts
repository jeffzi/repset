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
 * at the default `minTime` and `minSamples`. The variants:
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
 *
 * It writes the run's median time per call in nanoseconds, the body's for `collection`, `order` and
 * `growth` and the empty function's for `empty`: `{"reading": <number>}`. A `growth` process also
 * writes what its warmup did (see {@link GrowthWarmup}). When the run fails, or the measure, body or
 * variant is not known, it writes `{"error": "<phase>: <message>"}` and exits 1.
 *
 * It imports only the built `measure` modules, `bench` and `utils`, and `node:fs`, as repset's own
 * child does: under Bun, module code a child loads moves the timed calls.
 */
import { writeFileSync } from "node:fs";

import { registeredCases } from "../../../dist/bench.js";
import { observeCollections, type TimingWindow } from "../../../dist/measure/collections.js";
import { empty, sampleEmpty } from "../../../dist/measure/empty-run.js";
import {
  type Case,
  collectGarbage,
  DEFAULT_MIN_SAMPLES,
  DEFAULT_MIN_TIME,
  exposedGc,
  failedIn,
  measurePerCall,
  measureSharedState,
  runtimeNoInline,
  summarize,
} from "../../../dist/measure/measure.js";
import { type SamplerResult, sampleSharedState } from "../../../dist/measure/sampler.js";
import { timerResolutionMs } from "../../../dist/utils.js";

type Collector = NonNullable<typeof globalThis.gc>;

/** The sampling every run of a process shares: the clock, its resolution and the timing minimums. */
interface Sampling {
  readonly now: () => number;
  readonly resolutionMs: number;
  readonly callsPerSample: undefined;
  readonly minTime: number;
  readonly minSamples: number;
  readonly zeroStepGrowth?: number;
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
interface GrowthWarmup {
  /** The clock step, in nanoseconds. */
  readonly stepNs: number;
  readonly applied: boolean;
  /** The samples run before the kept timing attempt, warmup's and every discarded attempt's. */
  readonly warmupSamples: number;
  /** The calls each sample of the kept timing attempt ran. */
  readonly callsPerSample: number;
  /** From the warmup's first clock read to the collection before the kept timing attempt. */
  readonly warmupMs: number;
}

/** What a process writes: its reading, in nanoseconds per call, and a `growth` process's warmup. */
type Written = { readonly reading: number } | ({ readonly reading: number } & GrowthWarmup);

/** The clock reads up to the end of the shared-state warmup's first sample (see {@link GrowthWarmup}). */
const FIRST_SAMPLE_READS = 3;

const NS_PER_MS = 1e6;

/** The variants of `order`, each a body run after what its name says comes first. */
const ORDERS: ReadonlySet<string> = new Set(["repset", "empty-first", "collection-first"]);

/** The clock `measure` reads, called on `performance` since an unbound `now` throws on Node. */
function now(): number {
  return performance.now();
}

/**
 * The same clock, keeping its first {@link FIRST_SAMPLE_READS} reads. Every read past them pays one
 * comparison more than {@link now}'s, the same in every `growth` process whatever its factor.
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

/** The median time per call, in nanoseconds, of a run's stored samples. */
function medianOf(run: Pick<SamplerResult, "spans" | "sampleCount" | "callsPerSample">): number {
  return summarize(run.spans, run.sampleCount, run.callsPerSample).median;
}

/**
 * Runs the body of its kind under the collection observer, as `measure` does.
 *
 * @param benchmark - The body's case.
 * @param sampling - The clock, its resolution and the timing minimums.
 * @param collect - The collection before each timing attempt.
 * @returns What the body's sampler returned.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
async function bodyRun(
  benchmark: Case<unknown>,
  sampling: Sampling,
  collect: () => void,
): Promise<SamplerResult> {
  const timing: TimingWindow = { startMs: 0, endMs: 0 };
  const timed = {
    ...sampling,
    collect: () => {
      collect();
      timing.startMs = performance.now();
    },
  };
  const observer = observeCollections();
  try {
    const run =
      benchmark.kind === "sharedState"
        ? measureSharedState(benchmark, timed, timing)
        : measurePerCall(benchmark, timed, timing);
    if (observer !== undefined) await observer.during(timing);
    return run;
  } finally {
    observer?.disconnect();
  }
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
 * @throws MeasureError from the runs, as `measure` throws it, and CalibrationError from the empty
 *   run when its count would pass the sampler's cap, or, for `after-body`, when its third timing
 *   attempt is discarded too.
 */
export async function emptyReading(runs: Runs, variant: string): Promise<Written> {
  const { benchmark, sampling, collect } = runs;
  await bodyRun(benchmark, sampling, collect);
  const emptyRun =
    variant === "repset"
      ? sampleEmpty({ kind: benchmark.kind, ...sampling, collect })
      : sampleSharedState({ ...sampling, fn: empty, state: undefined, collect });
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
  if (variant === "empty-first") sampleEmpty({ kind: benchmark.kind, ...sampling, collect });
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
async function growthReading(runs: Runs, factor: number): Promise<Written> {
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
  const collection = variant === "repset" ? collect : fullCollection(gc);
  return { reading: medianOf(await bodyRun(benchmark, sampling, collection)) };
}

/** A full collection alone, without the minor one repset makes first. */
function fullCollection(gc: Collector): () => void {
  return () => {
    gc();
  };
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
      accepts: (variant) => variant === "repset" || variant === "full-only",
      read: collectionReading,
    },
  ],
  [
    "empty",
    { accepts: (variant) => variant === "repset" || variant === "after-body", read: emptyReading },
  ],
  ["order", { accepts: (variant) => ORDERS.has(variant), read: orderReading }],
  ["growth", { accepts: isFactor, read: (runs, variant) => growthReading(runs, Number(variant)) }],
]);

/**
 * Readies the runtime for a body as `measure` does: reads the collector, and under Bun keeps the
 * engine from inlining the body and the empty body.
 *
 * @param benchmark - The body's case.
 * @returns The collector.
 * @throws MeasureError in phase `child` when no collector is exposed, or when Bun is running but
 *   `bun:jsc` cannot be loaded.
 */
// fallow-ignore-next-line code-duplication -- empty-body-ratio-child.ts readies the same way; a child loads only built modules, so neither can import the other's copy
async function readiedCollector(
  benchmark: Case<unknown>,
): Promise<NonNullable<typeof globalThis.gc>> {
  const gc = exposedGc();
  const noInline = await runtimeNoInline();
  noInline?.(benchmark.fn);
  noInline?.(empty);
  return gc;
}

/**
 * Takes one variant's reading of one body.
 *
 * @param measure - `collection`, `empty`, `order` or `growth`.
 * @param variant - The variant of the measure.
 * @param benchmark - The body's case.
 * @returns The reading, in nanoseconds per call, and for `growth` what the warmup did.
 * @throws Error naming the measure and variant when either is not known.
 * @throws MeasureError from the runs, as `measure` throws it.
 */
async function readingOf(
  measure: string,
  variant: string,
  benchmark: Case<unknown>,
): Promise<Written> {
  const gc = await readiedCollector(benchmark);
  const sampling: Sampling = {
    now,
    resolutionMs: timerResolutionMs(now),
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
