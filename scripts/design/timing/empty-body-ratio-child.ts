/**
 * The empty-body ratio probe's process: takes one reading of one body of `empty-body-ratio.bench.ts`
 * and writes it, as `measure-empty-body-ratio.ts` reads it, to a file.
 *
 *   <runtime> <repset's child flags> empty-body-ratio-child.ts <body> <reading file>
 *     [<calls per sample>]
 *
 * It does what `measure` does up to the empty-body check, through the built package: the body run
 * of the body's kind, then the empty run of that kind, with the collector, the inlining guard, the
 * clock and the collection observer `measure` sets up, at the default `minTime` and `minSamples`.
 * Both runs take the calls per sample it is given, or each calibrates its own without one. It never
 * applies the check. For each run it writes the per-call mean, median, quartiles, lowest value and
 * sample standard deviation in nanoseconds, with the calls per sample, and the clock step in
 * nanoseconds:
 *
 *   {"measured": <side>, "empty": <side>, "clockStepNs": <number>}
 *
 * When the body cannot be read, it writes `{"error": "<phase>: <message>"}` and exits 1.
 *
 * It imports only the built `measure` modules, `bench` and `utils`, and `node:fs`, as repset's own
 * child does: under Bun, module code a child loads moves the timed calls. `empty-body-ratio-page.ts`
 * takes its reading in a browser page from this module, so `node:fs`, which a page cannot load,
 * loads only in the block that runs when this module is the process's entry: the page server
 * refuses a static import of it, and a dynamic one only once it runs.
 */
import { registeredCases } from "../../../dist/bench.js";
import { performanceNow, timerResolutionMs } from "../../../dist/measure/clock.js";
import type { TimingWindow } from "../../../dist/measure/collections.js";
import { sampleEmpty } from "../../../dist/measure/empty-run.js";
import {
  type Case,
  DEFAULT_MIN_SAMPLES,
  DEFAULT_MIN_TIME,
  failedIn,
  forceCollection,
  observedBodyRun,
  readiedCollector,
} from "../../../dist/measure/measure.js";
import { finishSampling } from "../../../dist/measure/sampler.js";
import { NS_PER_MS, summarize } from "../../../dist/measure/statistics.js";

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
 * @param spansMs - The run's spans in milliseconds, 2 or more.
 * @param callsPerSample - How many calls each span timed.
 * @returns The readings in nanoseconds per call.
 */
export function sideOf(spansMs: Float64Array, callsPerSample: number): Side {
  const { min, p25, median, p75, mean } = summarize(spansMs, callsPerSample);
  let squares = 0;
  for (const spanMs of spansMs) {
    squares += ((spanMs / callsPerSample) * NS_PER_MS - mean) ** 2;
  }
  return {
    min,
    p25,
    median,
    p75,
    mean,
    sd: Math.sqrt(squares / (spansMs.length - 1)),
    callsPerSample,
  };
}

/**
 * Reads one body: its run, then the empty run of its kind, as `measure` runs them.
 *
 * @param benchmark - The body's case.
 * @param callsPerSample - The calls each sample of both runs times; each run calibrates its own
 *   count when `undefined`.
 * @returns The reading.
 * @throws MeasureError in phase `child` when no collector is exposed, Bun's inlining guard cannot load
 *   or a forced collection fails, and from the body's run, as `measure` throws it.
 * @throws CalibrationError when the empty run's warmup count would pass its cap.
 */
export async function readingOf(
  benchmark: Case<unknown>,
  callsPerSample?: number,
): Promise<Reading> {
  const gc = await readiedCollector(benchmark);
  const resolutionMs = timerResolutionMs(performanceNow);
  const timing: TimingWindow = { startMs: 0, endMs: 0 };
  const sampling = {
    now: performanceNow,
    resolutionMs,
    callsPerSample,
    collect: () => forceCollection(gc),
  };
  const minimums = { minTime: DEFAULT_MIN_TIME, minSamples: DEFAULT_MIN_SAMPLES };
  const { run } = await observedBodyRun(benchmark, { ...sampling, ...minimums }, timing);
  const emptyRun = await finishSampling(sampleEmpty({ kind: benchmark.kind, ...sampling }));
  return {
    measured: sideOf(run.spans, run.callsPerSample),
    empty: sideOf(emptyRun.spans, emptyRun.callsPerSample),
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
export function caseOf(body: string): Case<unknown> {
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
  const [body = "", readingPath = "", count] = process.argv.slice(2);
  const callsPerSample = count === undefined ? undefined : Number(count);
  const { writeFileSync } = await import("node:fs");
  try {
    await import("./empty-body-ratio.bench.js");
    writeFileSync(readingPath, JSON.stringify(await readingOf(caseOf(body), callsPerSample)));
  } catch (error) {
    writeFileSync(readingPath, JSON.stringify({ error: failureOf(error) }));
    process.exitCode = 1;
  }
}
