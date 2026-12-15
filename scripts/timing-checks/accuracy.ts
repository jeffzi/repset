/**
 * The timing accuracy check: for each scenario, one per runtime, count mode and body, it pairs one
 * run of the built repset command with one run of the baseline loop, back to back, and judges the
 * pairs with `verdict.ts`. The baseline is the body's bare loop, registered
 * as its own case in `accuracy.bench.ts` and run inside repset's own
 * child entry, `dist/child.js`, started with repset's runtime flags.
 *
 * Both sides load the same file, but their processes differ in more than the code around the timed
 * body call:
 *
 * - Request: repset's child gets a `measure` request; the baseline gets a `once` request.
 * - Before the loop: repset probes the timer resolution and, where the runtime reports collections
 *   as on Node, starts a collection observer; under Bun it also awaits an import of `bun:jsc`. The
 *   baseline probes nothing, starts no observer, and under Bun reads `bun:jsc` through
 *   `process.getBuiltinModule`.
 * - Sample buffer: repset allocates it before the timing attempt, sized to capacity. The baseline
 *   allocates it after the collection, sized to the sample count.
 * - Warmup count: in calibrated scenarios, repset's grows from 1 call. The baseline warms up at the
 *   final count from the start.
 * - Timed function: repset calls `sharedStateSample` once per sample and keeps `fn`'s return value.
 *   The baseline calls `timeBare` once, with both loops inline.
 * - Who starts the process: repset's parent starts repset's child, after a separate listing child.
 *   This check starts the baseline with `spawnSync`.
 *
 * The code both sides share cancels out of the comparison: the helpers the baseline imports from
 * `dist/`, repset's calls per sample and sample count, the runtime flags, and the child entry's
 * startup. A regression there moves both sides alike, so the check cannot see it.
 *
 *   node --import tsx scripts/timing-checks/accuracy.ts
 *
 * Every significant difference that a confirmation round repeats fails a scenario, at no margin:
 * a shared runner's noise can tip that strict verdict, so do not add a margin to quiet it. The
 * check is the quiet-machine audit of whether repset's readings match a bare loop at all.
 *
 * Run it from the repository root, as the Taskfile does: every path it hands a child is relative to
 * the current directory. It reads `dist/`, so build first. Nothing in it runs two children at once:
 * the check is a measurement, and a second process would move both readings.
 */
import { type ChildProcess, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus as realCpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { OnceRequest } from "../../src/child-protocol.js";
import { readResult } from "../../src/child-result.js";
import { childRuntimeFlags, findRuntime, howItEnded } from "../../src/children.js";
import { CALLS_PER_SAMPLE } from "../../src/cli/command-line.js";
import type { SamplingReport } from "../../src/measure/measure.js";
import { PROCESS_RUNTIMES, type ProcessRuntime } from "../../src/measure/runtime.js";
import { DEFAULT_TIMEOUT } from "../../src/options.js";
import {
  type FailedResult,
  firstFailedResult,
  type MeasuredResult,
  type Report,
} from "../../src/report.js";
import { RESULT_FD } from "../../src/result-fd.js";
import { cpuModel } from "../../src/run.js";
import { property } from "../../src/utils.js";
import { readReport } from "../read-report.js";
import {
  BASELINE_CALLS_VAR,
  BASELINE_SAMPLES_VAR,
  BODY_NAMES,
  type BodyName,
  baselineName,
  benchName,
  COUNT_MODES,
  type CountMode,
} from "./accuracy-bodies.js";
import { pairPlace, roundLines, scenarioLine, type SideLabels } from "./round-lines.js";
import { type JudgedRound, judgeScenario, type Pairs, type ScenarioVerdict } from "./verdict.js";

// ---------------------------------------------------------------------------
// Scenarios, readings and constants
// ---------------------------------------------------------------------------

/** One scenario: a runtime, how its count is chosen, and the body both sides time. */
export interface Scenario {
  readonly runtime: ProcessRuntime;
  readonly countMode: CountMode;
  readonly body: BodyName;
}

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

/** The counts a baseline reading runs at, taken from a repset reading. */
type BaselineCounts = Pick<RepsetReading, "callsPerSample" | "sampleCount">;

/** The two sides of a pair: each takes one reading of a scenario. */
export interface Readers {
  readonly repset: (scenario: Scenario) => RepsetReading;
  /** Returns the baseline loop's median in nanoseconds per call. */
  readonly baseline: (scenario: Scenario, counts: BaselineCounts) => number;
}

/** How a run ended: its exit status, and the signal that killed it, absent or `null` if none. */
export interface RunEnd {
  readonly status: number | null;
  readonly signal?: NodeJS.Signals | null;
}

/** How a command ended and what it printed to each stream. */
export interface CommandRun extends RunEnd {
  readonly stdout: string;
  readonly stderr: string;
}

/** How one run of a baseline case ended and what it wrote. */
export interface BaselineRun extends CommandRun {
  /** What the child wrote on its result file descriptor. */
  readonly written: string;
}

/** What starts one run of a baseline case on repset's child entry. */
export interface BaselineSpawn {
  readonly request: OnceRequest;
  readonly env: NodeJS.ProcessEnv;
}

/** One round of a scenario: its pairs, and the repset readings behind them in pair order. */
interface Round extends Pairs {
  readonly readings: readonly RepsetReading[];
}

export const CLI = join("dist", "cli.js");
const BENCH_FILE = join("scripts", "timing-checks", "accuracy.bench.ts");
export const TS_LOADER = "tsx";
const CHILD_ENTRY = join("dist", "child.js");

/** The pairs one round of a timing check takes. */
export const PAIRS = 12;

const SCENARIOS: readonly Scenario[] = PROCESS_RUNTIMES.flatMap((runtime) =>
  COUNT_MODES.flatMap((countMode) => BODY_NAMES.map((body) => ({ runtime, countMode, body }))),
);

function scenarioName(scenario: Scenario): string {
  return `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
}

// ---------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------

/**
 * Refuses any command-line argument: the check takes none.
 *
 * @param args - The arguments after the script's path.
 * @throws TypeError naming the argument when `args` holds any.
 */
export function refuseArguments(args: readonly string[]): void {
  parseArgs({ args: [...args], options: {} });
}

// ---------------------------------------------------------------------------
// Reading repset and the baseline
// ---------------------------------------------------------------------------

/**
 * Says how a run that did not end cleanly ended.
 *
 * @param subject - What ran, as the sentence's subject.
 * @param end - The run's exit status and signal.
 * @returns `<subject> was killed by <signal>`, or `<subject> exited with status <status>`.
 */
export function howRunEnded(subject: string, end: RunEnd): string {
  return howItEnded(subject, { kind: "exit", code: end.status, signal: end.signal ?? null });
}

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

/** The error line of a case that failed: `name`, then the phase it failed in and its message. */
export function caseFailure(name: string, failed: FailedResult): string {
  return `${name}: the case failed in phase ${failed.error.phase}: ${failed.error.message}`;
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
 * Checks a process's count against its scenario: fixed at 1 for a one-call scenario, calibrated
 * otherwise.
 *
 * @param name - The scenario's name.
 * @param scenario - The scenario the process read.
 * @param sampling - How the process sampled.
 * @throws Error naming the scenario when the count does not match.
 */
export function checkCount(name: string, scenario: Scenario, sampling: SamplingReport): void {
  const fixed = sampling.callsPerSampleFixed;
  const reported = `${String(sampling.callsPerSample)} ${fixed ? "fixed" : "calibrated"}`;
  if (scenario.countMode === "one-call" && (!fixed || sampling.callsPerSample !== 1)) {
    throw new Error(`${name}: expected a count fixed at 1, the process reports ${reported}`);
  }
  if (scenario.countMode === "calibrated" && fixed) {
    throw new Error(`${name}: expected a calibrated count, the process reports ${reported}`);
  }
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
 * Reads the median from a baseline child's `{"median": <ns per call>}` line.
 *
 * @param name - What the run read, which the error names first.
 * @param stdout - What the child printed.
 * @returns The median, in nanoseconds per call.
 * @throws Error naming `name` when `stdout` is not JSON or holds no finite numeric median.
 */
function printedMedian(name: string, stdout: string): number {
  let printed: unknown;
  try {
    printed = JSON.parse(stdout);
  } catch {
    printed = undefined;
  }
  const median = property(printed, "median");
  if (typeof median !== "number" || !Number.isFinite(median)) {
    throw new Error(`${name}: the baseline child printed no finite median`);
  }
  return median;
}

/**
 * Builds what starts one run of `body`'s baseline case: the `once` request for its case in the
 * bench file, and this process's environment with the counts the case reads.
 *
 * @param body - The body the case times.
 * @param counts - The calls per sample and sample count to run at.
 * @returns The request and the environment.
 */
export function baselineSpawn(body: BodyName, counts: BaselineCounts): BaselineSpawn {
  return {
    request: { mode: "once", file: resolve(BENCH_FILE), id: baselineName(body) },
    env: {
      ...process.env,
      [BASELINE_CALLS_VAR]: String(counts.callsPerSample),
      [BASELINE_SAMPLES_VAR]: String(counts.sampleCount),
    },
  };
}

/**
 * Checks one run of a baseline case and reads the median from its `{"median": <ns per call>}`
 * line on stdout.
 *
 * @param name - What the run read, which every error names first.
 * @param run - How the child ended and what it wrote.
 * @param request - The request the child ran, which sets the shape its result line must have.
 * @returns The median the case printed, in nanoseconds per call.
 * @throws Error naming `name`, how the child ended and its stderr when it exited non-zero or a
 *   signal killed it.
 * @throws Error naming `name` and the case's failure when its result line is a failure, or what
 *   was wrong when the line is not an ok result.
 * @throws Error naming `name` when stdout is not JSON or holds no finite numeric median.
 */
export function baselineMedian(name: string, run: BaselineRun, request: OnceRequest): number {
  if (run.status !== 0) {
    throw new Error(
      `${howRunEnded(`${name}: the baseline child`, run)}. Its stderr:\n${run.stderr}`,
    );
  }
  const result = readResult(run.written, request);
  if (typeof result === "string") {
    throw new Error(`${name}: the baseline child wrote no usable result: ${result}`);
  }
  if (result.status === "failed") {
    throw new Error(
      `${name}: the baseline case failed in phase ${result.error.phase}: ${result.error.message}`,
    );
  }
  return printedMedian(name, run.stdout);
}

/**
 * Throws a spawn failure as an error naming what failed: a command that cannot start, such as a
 * missing executable, or one `spawnSync` stopped because it printed more than its buffer holds.
 *
 * @param subject - What the spawn runs, as a sentence's subject.
 * @param error - The error `spawnSync` reported, if any.
 * @throws Error naming `subject` when `error` is set, saying the command printed past the buffer
 *   when `error`'s code is `ENOBUFS`, and that it cannot start otherwise.
 */
export function throwSpawnError(subject: string, error: Error | undefined): void {
  if (error === undefined) return;
  if (property(error, "code") === "ENOBUFS") {
    throw new Error(`${subject} printed more than spawnSync's buffer holds and was stopped`, {
      cause: error,
    });
  }
  throw new Error(`${subject} cannot start: ${error.message}`, { cause: error });
}

/**
 * Waits for a child started without blocking the event loop, so a signal is heard while it runs.
 *
 * @param subject - What the child runs, as a sentence's subject.
 * @param child - The child just spawned.
 * @returns How the child ended, once it ends and its streams close.
 * @throws Error naming `subject` when the child cannot start.
 */
export function runEndOf(subject: string, child: ChildProcess): Promise<RunEnd> {
  return new Promise((resolveEnd, reject) => {
    child.once("error", (error) => {
      reject(new Error(`${subject} cannot start: ${error.message}`, { cause: error }));
    });
    child.once("close", (status, signal) => {
      resolveEnd({ status, signal });
    });
  });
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
  const dir = mkdtempSync(join(tmpdir(), "check-timing-accuracy-"));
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

/**
 * Runs the repset command once on `scenario` under the driver's own Node, with
 * `REPSET_CALLS_PER_SAMPLE=1` for a one-call scenario and the variable removed for a calibrated
 * one.
 *
 * @param scenario - The scenario to read.
 * @returns The reading of the scenario's one result.
 * @throws Error naming the scenario when the command cannot start, its run cannot be trusted (see
 *   {@link repsetReading}), or its count does not match the scenario's.
 * @throws The filesystem error from creating or removing the temporary directory.
 */
function readRepset(scenario: Scenario): RepsetReading {
  const name = scenarioName(scenario);
  return readRepsetRun(
    name,
    [BENCH_FILE, "--runtime", scenario.runtime, "--filter", `^${benchName(scenario.body)}$`],
    (_result, sampling) => {
      checkCount(name, scenario, sampling);
    },
    scenario.countMode === "one-call" ? 1 : undefined,
  );
}

/** The executable each runtime's children start on. */
type Executables = Readonly<Record<ProcessRuntime, string>>;

/**
 * Finds each runtime's executable with repset's own lookup, so the baseline child of a scenario
 * runs on the executable repset's children run on.
 *
 * @returns Each runtime's executable.
 * @throws The `ConfigError` `findRuntime` throws when a runtime's executable is not on `PATH` or
 *   its version probe fails or runs past the default timeout a repset run gets.
 * @throws Error When `process.versions` holds no version for the runtime this process runs on.
 */
async function findExecutables(): Promise<Executables> {
  const lookup = { timeout: DEFAULT_TIMEOUT };
  const [node, bun] = await Promise.all([findRuntime("node", lookup), findRuntime("bun", lookup)]);
  return { node: node.executable, bun: bun.executable };
}

/**
 * Runs `scenario`'s baseline case once, as repset's parent starts its child: `dist/child.js` on the
 * scenario's runtime executable, with the flags repset's own children start with (Node loading tsx
 * to run TypeScript), a `once` request for the case, the counts in the environment, and stdout,
 * stderr and the result file descriptor piped. It reads the median the case printed.
 *
 * @param executables - Each runtime's executable.
 * @param scenario - The scenario to read.
 * @param counts - The calls per sample and sample count to run at.
 * @returns The median the case printed, in nanoseconds per call.
 * @throws Error naming the scenario when the child cannot start, ends badly, writes a result line
 *   other than an ok one, or prints no finite median.
 */
function readBaseline(
  executables: Executables,
  scenario: Scenario,
  counts: BaselineCounts,
): number {
  const { request, env } = baselineSpawn(scenario.body, counts);
  const args = [
    ...childRuntimeFlags(scenario.runtime, TS_LOADER),
    resolve(CHILD_ENTRY),
    JSON.stringify(request),
  ];
  const run = spawnSync(executables[scenario.runtime], args, {
    encoding: "utf8",
    env,
    // `stdio` is positional: the result descriptor exists in the child only when every slot below
    // it is filled.
    stdio: ["ignore", ...Array.from({ length: RESULT_FD }, () => "pipe" as const)],
  });
  const name = scenarioName(scenario);
  throwSpawnError(name, run.error);
  return baselineMedian(
    name,
    {
      status: run.status,
      signal: run.signal,
      written: run.output[RESULT_FD] ?? "",
      stdout: run.stdout,
      stderr: run.stderr,
    },
    request,
  );
}

// ---------------------------------------------------------------------------
// Rounds
// ---------------------------------------------------------------------------

/**
 * Takes one round of a scenario: {@link PAIRS} pairs, back to back.
 *
 * The first pair runs repset first and the pairs then alternate. A pair that runs the baseline
 * loop first runs it at the previous pair's repset counts, the latest there are.
 *
 * A pair's per-call resolution is its repset reading's timer resolution divided by the fewer calls
 * per sample of its two readings: the coarser of the two sides' per-call resolutions, so a tie on
 * either side stays a tie.
 *
 * @param scenario - The scenario to read.
 * @param readers - The two sides' readers.
 * @returns The round's pairs, `baseline[i]`, `repset[i]` and `perCallResolutions[i]` from pair
 *   `i`, and its repset readings.
 * @throws Whatever a reader throws.
 */
function takeRound(scenario: Scenario, readers: Readers): Round {
  const baseline: number[] = [];
  const perCallResolutions: number[] = [];
  const readings: RepsetReading[] = [];
  let latest: RepsetReading | undefined;
  for (let pair = 0; pair < PAIRS; pair += 1) {
    // Pair 0 is even, so `latest` is unset only where repset reads first anyway.
    const repsetFirst = pair % 2 === 0;
    if (repsetFirst || latest === undefined) latest = readers.repset(scenario);
    const baselineCounts: BaselineCounts = latest;
    baseline.push(readers.baseline(scenario, baselineCounts));
    if (!repsetFirst) latest = readers.repset(scenario);
    readings.push(latest);
    perCallResolutions.push(
      latest.timerResolutionNs / Math.min(latest.callsPerSample, baselineCounts.callsPerSample),
    );
  }
  return {
    baseline,
    repset: readings.map((reading) => reading.median),
    perCallResolutions,
    readings,
  };
}

// ---------------------------------------------------------------------------
// Report layout
// ---------------------------------------------------------------------------

const CHECK_SIDES: SideLabels = { baseline: "baseline", repset: "repset" };

/**
 * Lists the readings of a calibrated scenario whose timing lasted under `minTime`.
 *
 * The sampler already keeps a calibrated run only when its upper median sample, rounded to whole
 * resolutions, reaches the span floor, and fails the case otherwise, so the check does not judge
 * that floor again: the report's interpolated median cannot reproduce the value the sampler judged.
 *
 * @param name - The scenario's name.
 * @param rounds - The verdict's rounds: the first, then the confirmation one when it was taken.
 * @returns One line per reading under `minTime`, naming the round, the pair's number in it and the
 *   value.
 */
function floorBreaks(name: string, rounds: readonly JudgedRound<Round>[]): string[] {
  return rounds.flatMap(({ round }, roundIndex) =>
    round.readings.flatMap((reading, index) =>
      reading.timingMs < reading.minTime
        ? [
            `${pairPlace(name, roundIndex, index)} timing lasted ${reading.timingMs.toFixed(1)} ms, under minTime ${String(reading.minTime)} ms`,
          ]
        : [],
    ),
  );
}

/**
 * Lays out what the check prints for one judged scenario.
 *
 * @param scenario - The scenario.
 * @param verdict - The scenario's verdict.
 * @param cpu - The CPU the scenario ran on, as its outcome line names it.
 * @returns The lines to print, and the lines of calibrated readings whose timing lasted under
 *   `minTime`.
 */
function scenarioReport(
  scenario: Scenario,
  { passed, rounds }: ScenarioVerdict<Round>,
  cpu: string,
): { readonly lines: readonly string[]; readonly floorBreaks: readonly string[] } {
  const name = scenarioName(scenario);
  const lines = roundLines(name, rounds, CHECK_SIDES);
  const outcome = scenarioLine(name, `cpu ${cpu}  ${passed ? "pass" : "FAIL"}`);
  if (scenario.countMode === "one-call") {
    lines.push(outcome);
    return { lines, floorBreaks: [] };
  }
  const readings = rounds.flatMap(({ round }) => round.readings);
  const shortestTiming = Math.min(...readings.map((reading) => reading.timingMs));
  lines.push(scenarioLine(name, `shortest timing ${shortestTiming.toFixed(1)} ms`));
  const breaks = floorBreaks(name, rounds);
  lines.push(...breaks, outcome);
  return { lines, floorBreaks: breaks };
}

// ---------------------------------------------------------------------------
// Running the check
// ---------------------------------------------------------------------------

/** Lists the host's logical CPUs, as `os.cpus` does. */
type CpuLister = () => readonly { readonly model: string }[];

/**
 * Names the host's CPU for the outcome lines.
 *
 * @param cpus - Lists the host's logical CPUs.
 * @returns The first CPU's model, trimmed with each run of whitespace collapsed to one space;
 *   `unknown` when `cpus` lists none or that model is blank.
 * @throws Whatever `cpus` throws.
 */
export function cpuName(cpus: CpuLister): string {
  return cpuModel(cpus()) ?? "unknown";
}

/**
 * Runs the timing accuracy check over every scenario, one reading at a time, printing each once
 * judged.
 *
 * @param readers - The two sides' readers; the real ones run `dist/cli.js` and the baseline case in
 *   `dist/child.js`.
 * @param print - Where each scenario's lines go.
 * @param cpus - Lists the host's logical CPUs; each outcome line names the first one's model.
 * @returns 1 when any scenario failed or any calibrated reading's timing lasted under `minTime`, 0
 *   otherwise.
 * @throws Error naming the scenario when a reading cannot be trusted; the real repset reader's
 *   filesystem errors from creating or removing its temporary directory, which name no scenario;
 *   whatever a caller-supplied reader throws; whatever a caller-supplied `cpus` throws; and
 *   whatever `print` throws.
 * @throws RangeError when a round's arrays are empty or differ in length.
 */
export function runCheck(
  readers: Readers,
  print: (text: string) => void,
  cpus: CpuLister = realCpus,
): 0 | 1 {
  const cpu = cpuName(cpus);
  let failed = false;
  for (const scenario of SCENARIOS) {
    const verdict = judgeScenario(takeRound(scenario, readers), () => takeRound(scenario, readers));
    const printed = scenarioReport(scenario, verdict, cpu);
    failed ||= !verdict.passed || printed.floorBreaks.length > 0;
    print(printed.lines.join("\n"));
  }
  return failed ? 1 : 0;
}

if (import.meta.main) {
  refuseArguments(process.argv.slice(2));
  const executables = await findExecutables();
  process.exitCode = runCheck(
    {
      repset: readRepset,
      baseline: (scenario, counts) => readBaseline(executables, scenario, counts),
    },
    console.log,
  );
}
