/**
 * The empty-body ratio probe's process: takes one reading of one body of `empty-body-ratio.bench.ts`
 * and writes it, as `measure-empty-body-ratio.ts` reads it, to a file.
 *
 *   <runtime> <repset's child flags> empty-body-ratio-child.ts <body> <reading file>
 *
 * It does what `measure` does up to the empty-body check, through the built package: the body run
 * of the body's kind, then the empty run of that kind, with the collector, the inlining guard, the
 * clock and the collection observer `measure` sets up, at the default `minTime` and `minSamples`. It
 * never applies the check. For each run it writes the per-call mean, median, quartiles, lowest
 * value and sample standard deviation in nanoseconds, with the calls per sample, and the clock step
 * in nanoseconds:
 *
 *   {"measured": <side>, "empty": <side>, "clockStepNs": <number>}
 *
 * When the body cannot be read, it writes `{"error": "<phase>: <message>"}` and exits 1.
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
import { timerResolutionMs } from "../../../dist/utils.js";

const NS_PER_MS = 1_000_000;

/** The clock `measure` reads, called on `performance` since an unbound `now` throws on Node. */
function now(): number {
  return performance.now();
}

/** One run's per-call readings in nanoseconds, and the calls each sample ran. */
export interface Side {
  readonly min: number;
  readonly p25: number;
  readonly median: number;
  readonly p75: number;
  readonly mean: number;
  /** The sample standard deviation of the per-call readings. */
  readonly sd: number;
  readonly callsPerSample: number;
}

/** What one process reads: the body's run, the empty run of its kind, and the clock step. */
interface Reading {
  readonly measured: Side;
  readonly empty: Side;
  readonly clockStepNs: number;
}

/**
 * Summarizes one run's spans as per-call readings.
 *
 * @param spansMs - The run's spans in milliseconds; only the first `stored` are read.
 * @param stored - How many spans the run stored, 2 or more.
 * @param callsPerSample - How many calls each span timed.
 * @returns The readings in nanoseconds per call.
 */
export function sideOf(spansMs: Float64Array, stored: number, callsPerSample: number): Side {
  const { min, p25, median, p75, mean } = summarize(spansMs, stored, callsPerSample);
  let squares = 0;
  for (const spanMs of spansMs.subarray(0, stored)) {
    squares += ((spanMs / callsPerSample) * NS_PER_MS - mean) ** 2;
  }
  return { min, p25, median, p75, mean, sd: Math.sqrt(squares / (stored - 1)), callsPerSample };
}

/**
 * Readies the runtime for a body as `measure` does: reads the collector, and under Bun keeps the
 * engine from inlining the body and the empty body.
 *
 * @param benchmark - The body's case.
 * @returns The collector.
 * @throws MeasureError in phase `child` when no collector is exposed, or when Bun is running but
 *   `bun:jsc` cannot be loaded.
 */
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
 * Runs the body of its kind under the collection observer, as `measure` does.
 *
 * @param benchmark - The body's case.
 * @param sampling - The clock, its resolution, the forced collection and the timing minimums.
 * @param timing - Receives the bounds of the body's timed samples.
 * @returns What the body's sampler returned.
 * @throws MeasureError from the body run, as `measure` throws it.
 */
async function bodyRun(
  benchmark: Case<unknown>,
  sampling: Parameters<typeof measureSharedState>[1],
  timing: TimingWindow,
): Promise<ReturnType<typeof measureSharedState>> {
  const observer = observeCollections();
  try {
    const run =
      benchmark.kind === "sharedState"
        ? measureSharedState(benchmark, sampling, timing)
        : measurePerCall(benchmark, sampling, timing);
    if (observer !== undefined) await observer.during(timing);
    return run;
  } finally {
    observer?.disconnect();
  }
}

/**
 * Reads one body: its run, then the empty run of its kind, as `measure` runs them.
 *
 * @param benchmark - The body's case.
 * @returns The reading.
 * @throws MeasureError from the runs, as `measure` throws it before its check.
 */
async function readingOf(benchmark: Case<unknown>): Promise<Reading> {
  const gc = await readiedCollector(benchmark);
  const resolutionMs = timerResolutionMs(now);
  const timing: TimingWindow = { startMs: 0, endMs: 0 };
  const sampling = {
    now,
    resolutionMs,
    callsPerSample: undefined,
    collect: () => {
      collectGarbage(gc);
      timing.startMs = performance.now();
    },
  };
  const minimums = { minTime: DEFAULT_MIN_TIME, minSamples: DEFAULT_MIN_SAMPLES };
  const run = await bodyRun(benchmark, { ...sampling, ...minimums }, timing);
  const emptyRun = sampleEmpty({
    kind: benchmark.kind,
    ...sampling,
    collect: () => {
      collectGarbage(gc);
    },
  });
  return {
    measured: sideOf(run.spans, run.sampleCount, run.callsPerSample),
    empty: sideOf(emptyRun.spans, emptyRun.sampleCount, emptyRun.callsPerSample),
    clockStepNs: resolutionMs * NS_PER_MS,
  };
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
  if (found === undefined) throw new Error(`empty-body-ratio.bench.ts registers no body ${body}`);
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
   cannot see it. tests/scripts/design-measure-empty-body-ratio.test.ts runs this script that way. */
if (import.meta.main) {
  const [body = "", readingPath = ""] = process.argv.slice(2);
  try {
    await import("./empty-body-ratio.bench.js");
    writeFileSync(readingPath, JSON.stringify(await readingOf(caseOf(body))));
  } catch (error) {
    writeFileSync(readingPath, JSON.stringify({ error: failureOf(error) }));
    process.exitCode = 1;
  }
}
