/**
 * Runs the built repset command once on a benchmark file and reads its report, refusing a run the
 * timing checks cannot trust.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CALLS_PER_SAMPLE } from "../../src/cli/command-line.js";
import type { SamplingReport } from "../../src/measure/measure.js";
import {
  type FailedResult,
  firstFailedResult,
  type MeasuredResult,
  type Report,
} from "../../src/report.js";
import { howRunEnded, type RunEnd, throwSpawnError } from "../command-run.js";
import { readReport } from "../read-report.js";

/** What one run of repset reports about its one process. */
export interface RepsetReading {
  /** Nanoseconds per call. */
  readonly median: number;
  readonly callsPerSample: number;
  readonly sampleCount: number;
  readonly timerResolutionNs: number;
  readonly timingMs: number;
  /** The report's `minTime`, which a calibrated reading's timing must last at least. */
  readonly minTime: number;
}

export const CLI = join("dist", "cli.js");
export const TS_LOADER = "tsx";
const TEMP_DIR_PREFIX = "repset-run-";

/**
 * Reads the failed result a run that exited 1 left in its report.
 *
 * @param name - What the run read.
 * @param reportPath - The file the command wrote its report to.
 * @returns The report's first failed result, or `undefined` when the file is missing, unreadable,
 *   not a report, or holds no failed result.
 */
function failedResult(name: string, reportPath: string): FailedResult | undefined {
  let report: Report;
  try {
    report = readReport(name, reportPath);
  } catch {
    return undefined;
  }
  return firstFailedResult(report);
}

/** The line saying `subject` failed in the phase and with the message `error` holds. */
export function failedInPhase(
  subject: string,
  error: { readonly phase: string; readonly message: string },
): string {
  return `${subject} failed in phase ${error.phase}: ${error.message}`;
}

/** The error line of a case that failed: `name`, then the phase it failed in and its message. */
export function caseFailure(name: string, failed: FailedResult): string {
  return failedInPhase(`${name}: the case`, failed.error);
}

/**
 * Says why a run of the repset command did not end cleanly.
 *
 * @param name - What the run read, which the line names.
 * @param end - The command's exit status and the signal that killed it.
 * @param reportPath - The file the command wrote its report to.
 * @returns The case's failure (see {@link caseFailure}) when the command exited 1 and its report
 *   holds a failed result, otherwise how the command ended (see {@link howRunEnded}).
 */
export function unfinishedRun(name: string, end: RunEnd, reportPath: string): string {
  // repset exits 1 when a case fails, and its report then says why.
  const failed = end.status === 1 ? failedResult(name, reportPath) : undefined;
  return failed === undefined ? howRunEnded(`${name}: repset`, end) : caseFailure(name, failed);
}

/**
 * Reads the report one run of the repset command wrote, and its one result.
 *
 * @param name - The scenario's name.
 * @param reportPath - The file the command wrote its report to.
 * @returns The report and the one result it holds.
 * @throws Error naming the scenario when the report is missing, unreadable or not a report holding
 *   exactly one result.
 */
function onlyResult(
  name: string,
  reportPath: string,
): { readonly report: Report; readonly result: Report["results"][number] } {
  const report = readReport(name, reportPath);
  const [result, ...others] = report.results;
  if (result === undefined || others.length > 0) {
    throw new Error(`${name}: ${reportPath} holds ${String(report.results.length)} results, not 1`);
  }
  return { report, result };
}

/**
 * Turns one run of the repset command into a reading, refusing one the check cannot trust.
 *
 * @param name - What the run read, which every error names.
 * @param end - The command's exit status and the signal that killed it.
 * @param reportPath - The file the command wrote its report to.
 * @param check - The caller's own check of the measured result and how its time was sampled, run
 *   once the report holds a time.
 * @returns The result's process: its median, counts, timer resolution and timing length, with the
 *   report's `minTime`.
 * @throws Error naming `name` when the case failed, naming its phase and message: the command
 *   exited 1 and its report holds a failed result, or exited 0 with a failed result.
 * @throws Error naming `name` and how the command ended when it ended otherwise than with status 0.
 * @throws Error naming `name` when the report of a run that exited 0 is missing, unreadable or not
 *   a report holding exactly one result, or its measurement holds no time.
 * @throws Whatever `check` throws.
 */
export function repsetReading(
  name: string,
  end: RunEnd,
  reportPath: string,
  check: (result: MeasuredResult, sampling: SamplingReport) => void,
): RepsetReading {
  if (end.status !== 0) throw new Error(unfinishedRun(name, end, reportPath));
  const { report, result } = onlyResult(name, reportPath);
  if (result.status === "failed") throw new Error(caseFailure(name, result));
  const { time } = result.measurements[0];
  if (time === null) throw new Error(`${name}: repset's report holds no time`);
  const { stats, sampling } = time;
  check(result, sampling);
  return {
    median: stats.median,
    callsPerSample: sampling.callsPerSample,
    sampleCount: stats.sampleCount,
    timerResolutionNs: sampling.timerResolutionNs,
    timingMs: sampling.timingMs,
    minTime: report.options.minTime,
  };
}

/**
 * Builds the arguments that run the built repset command on TypeScript benchmark files.
 *
 * @param args - The benchmark file, then the options that pick the runtime, the cases and what to
 *   measure.
 * @param output - Where the report goes: a file, or `-` for stdout.
 * @returns The arguments to pass to the driver's own Node: `dist/cli.js`, `args`,
 *   `--node-import tsx` and `--output`.
 */
export function repsetArgs(args: readonly string[], output: string): string[] {
  return [CLI, ...args, "--node-import", TS_LOADER, "--output", output];
}

/**
 * The environment a repset run gets: the inherited one without `REPSET_CALLS_PER_SAMPLE`, so warmup
 * calibrates the count, unless `fixedCallsPerSample` sets it.
 *
 * @param fixedCallsPerSample - The count to fix through `REPSET_CALLS_PER_SAMPLE`, if any.
 * @returns The environment to run the repset command with.
 */
export function repsetEnv(fixedCallsPerSample?: number): NodeJS.ProcessEnv {
  const { [CALLS_PER_SAMPLE]: _inherited, ...env } = process.env;
  return fixedCallsPerSample === undefined
    ? env
    : { ...env, [CALLS_PER_SAMPLE]: String(fixedCallsPerSample) };
}

/**
 * Runs the built repset command once under the driver's own Node, with `--node-import tsx` and an
 * `--output` file in a temporary directory it removes afterwards, and reads that report.
 *
 * `REPSET_CALLS_PER_SAMPLE` is removed from the run's environment, so warmup calibrates the count,
 * unless `fixedCallsPerSample` sets it.
 *
 * @param name - What the run reads, which every error names.
 * @param args - The arguments between `dist/cli.js` and `--node-import`: the benchmark file and the
 *   options that pick the case and what to measure.
 * @param check - The caller's own check of the measured result (see {@link repsetReading}).
 * @param fixedCallsPerSample - The count to fix through `REPSET_CALLS_PER_SAMPLE`, if any.
 * @returns The reading of the run's one result.
 * @throws Error naming `name` when the command cannot start or its run cannot be trusted (see
 *   {@link repsetReading}).
 * @throws Whatever `check` throws.
 * @throws The filesystem error from creating or removing the temporary directory.
 */
export function readRepsetRun(
  name: string,
  args: readonly string[],
  check: (result: MeasuredResult, sampling: SamplingReport) => void,
  fixedCallsPerSample?: number,
): RepsetReading {
  const dir = mkdtempSync(join(tmpdir(), TEMP_DIR_PREFIX));
  try {
    const outPath = join(dir, "report.json");
    const run = spawnSync(process.execPath, repsetArgs(args, outPath), {
      env: repsetEnv(fixedCallsPerSample),
      stdio: ["ignore", "ignore", "inherit"],
    });
    throwSpawnError(name, run.error);
    return repsetReading(name, run, outPath, check);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
