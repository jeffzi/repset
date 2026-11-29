/**
 * The timing accuracy check: for each scenario, one per runtime, count mode and body, it pairs one
 * run of the built repset command with one run of the baseline loop, back to back, and judges the
 * pairs with `check-timing-accuracy/verdict.ts`. The baseline is the body's bare loop, registered
 * as its own case in `check-timing-accuracy/timing-accuracy.bench.ts` and run inside repset's own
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
 *   node --import tsx scripts/check-timing-accuracy.ts [--ci]
 *
 * With no argument, every scenario is judged at margin 0. `--ci` judges Bun scenarios at a margin
 * sized for shared CI runners; see `BUN_CI_MARGIN`.
 *
 * Run it from the repository root, as the Taskfile does: every path it hands a child is relative to
 * the current directory. It reads `dist/`, so build first. Nothing in it runs two children at once:
 * the check is a measurement, and a second process would move both readings.
 */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus as realCpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { OnceRequest } from "../src/child-protocol.js";
import { readResult } from "../src/child-result.js";
import { childRuntimeFlags, findRuntime, howItEnded } from "../src/children.js";
import { CALLS_PER_SAMPLE } from "../src/command-line.js";
import type { SamplingReport } from "../src/measure/measure.js";
import { RUNTIMES, type Runtime } from "../src/measure/runtime.js";
import { DEFAULT_TIMEOUT } from "../src/options.js";
import type { FailedResult, MeasuredResult, Report } from "../src/report.js";
import { RESULT_FD } from "../src/result-fd.js";
import { isRecord, property, thrownMessage } from "../src/utils.js";
import {
  BASELINE_CALLS_VAR,
  BASELINE_SAMPLES_VAR,
  BODY_NAMES,
  type BodyName,
  baselineName,
  benchName,
} from "./check-timing-accuracy/bodies.js";
import {
  pairPlace,
  roundLines,
  scenarioLine,
  type SideLabels,
} from "./check-timing-accuracy/round-lines.js";
import {
  judgeScenario,
  type Pairs,
  type ScenarioVerdict,
} from "./check-timing-accuracy/verdict.js";

// ---------------------------------------------------------------------------
// Scenarios, readings and constants
// ---------------------------------------------------------------------------

/** One scenario: a runtime, how its count is chosen, and the body both sides time. */
export interface Scenario {
  readonly runtime: Runtime;
  /** `calibrated` lets warmup choose the count; `one-call` fixes it at one call per sample. */
  readonly countMode: "calibrated" | "one-call";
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

/** How one spawned run ended: its exit status, or the signal that killed it. */
type RunEnd = Pick<SpawnSyncReturns<string>, "status" | "signal">;

/** How one run of a baseline case ended and what it wrote. */
export interface BaselineRun extends RunEnd {
  /** What the child wrote on its result file descriptor. */
  readonly written: string;
  readonly stdout: string;
  readonly stderr: string;
}

/** What starts one run of a baseline case on repset's child entry. */
export interface BaselineSpawn {
  readonly request: OnceRequest;
  readonly env: NodeJS.ProcessEnv;
}

/** One round of a scenario: its pairs, and the repset readings behind them in pair order. */
interface Round {
  readonly pairs: Pairs;
  readonly readings: readonly RepsetReading[];
}

const CLI = join("dist", "cli.js");
const BENCH_FILE = join("scripts", "check-timing-accuracy", "timing-accuracy.bench.ts");
const TS_LOADER = "tsx";
const CHILD_ENTRY = join("dist", "child.js");

/** The pairs one round of a timing check takes. */
export const PAIRS = 12;

const REPORT_SCHEMA: Report["schema"] = 1;

const COUNT_MODES: readonly Scenario["countMode"][] = ["calibrated", "one-call"];

const SCENARIOS: readonly Scenario[] = RUNTIMES.flatMap((runtime) =>
  COUNT_MODES.flatMap((countMode) => BODY_NAMES.map((body) => ({ runtime, countMode, body }))),
);

function scenarioName(scenario: Scenario): string {
  return `${scenario.runtime} ${scenario.countMode} ${scenario.body}`;
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/** The verdict rule the command line selects: a label to print and each runtime's margin. */
export interface CheckRule {
  /** What the run prints before the scenarios to name the rule. */
  readonly label: string;
  /** Each runtime's margin, as a fraction of the baseline median; see `judgeScenario`. */
  readonly margins: Readonly<Record<Runtime, number>>;
}

/**
 * The margin `--ci` judges Bun scenarios at.
 *
 * A scenario that fails the strict rule passes once the margin reaches the smaller of its two
 * rounds' relative means (mean paired difference over baseline median). Call that value the
 * scenario's need.
 *
 * The margin was sized on the eight saved logs of GitHub-hosted Linux runners taken before the
 * runner matrix. In them, the largest need among Bun scenarios that fail the strict rule on
 * unchanged code is 2.78%. The margin is the smallest whole percent at or above it, plus one point.
 *
 * The 24-runner matrix ran after the margin was frozen. In its logs the largest need is 3.01%
 * (`unchanged-07`, on an AMD EPYC 7763), which leaves the margin 0.99 point of headroom. Single
 * rounds there reach 4.15%. Every such Bun failure whose log names its CPU ran on an AMD EPYC 7763,
 * 9V74 or 9V45. A runner type that fails Bun scenarios beyond this margin on unchanged code needs
 * the margin sized again.
 *
 * What the margin costs: under `--ci`, the smallest Bun slowdown that makes a first round both
 * significant and beyond the margin ranges from 0 to about 7.7%, depending on the runner's CPU and
 * the body. A scenario fails only when its confirmation round agrees too, so a slowdown above 7.7%
 * can still pass. On an AMD EPYC 9V45, a 7% slowdown of the `inlined` body passes; on an EPYC 7763,
 * unchanged code can fail.
 *
 * Node has no CI margin: no saved Node scenario fails the strict rule on unchanged code.
 */
const BUN_CI_MARGIN = 0.04;

const STRICT_RULE: CheckRule = { label: "strict", margins: { node: 0, bun: 0 } };

const CI_RULE: CheckRule = {
  label: `CI, Bun margin ${String(BUN_CI_MARGIN * 100)}%`,
  margins: { node: 0, bun: BUN_CI_MARGIN },
};

/**
 * Reads the check's command-line arguments into the rule it judges by.
 *
 * @param args - The arguments after the script's path.
 * @returns The CI rule when `args` holds `--ci`, the strict rule when it is empty.
 * @throws TypeError naming the argument when `args` holds anything but `--ci`.
 */
export function readArguments(args: readonly string[]): CheckRule {
  const { values } = parseArgs({
    args: [...args],
    options: { ci: { type: "boolean" } },
  });
  return values.ci === true ? CI_RULE : STRICT_RULE;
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
function howRunEnded(subject: string, end: RunEnd): string {
  return howItEnded(subject, { kind: "exit", code: end.status, signal: end.signal });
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
  return report.results.find((result): result is FailedResult => result.status === "failed");
}

/**
 * Reads the report one run of the repset command wrote.
 *
 * @param name - What the run read, which every error names first.
 * @param reportPath - The file the command wrote its report to.
 * @returns The report.
 * @throws Error naming `name` and `reportPath` when the file is missing, unreadable, not JSON, or
 *   not a report.
 */
function readReport(name: string, reportPath: string): Report {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch (error) {
    throw new Error(`${name}: cannot read the report ${reportPath}: ${thrownMessage(error)}`, {
      cause: error,
    });
  }
  if (!isReport(parsed)) throw new Error(`${name}: ${reportPath} is not a report`);
  return parsed;
}

function caseFailure(name: string, failed: FailedResult): string {
  return `${name}: the case failed in phase ${failed.error.phase}: ${failed.error.message}`;
}

/**
 * Checks that `value` is a report, trusting the rest of its shape once `schema` names the format
 * repset writes.
 *
 * @param value - The parsed report file.
 * @returns Whether `value` has repset's `schema` and a `results` array, which narrows it to
 *   `Report`.
 */
function isReport(value: unknown): value is Report {
  return isRecord(value) && value["schema"] === REPORT_SCHEMA && Array.isArray(value["results"]);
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
function checkCount(name: string, scenario: Scenario, sampling: SamplingReport): void {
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
function repsetReading(
  name: string,
  end: RunEnd,
  reportPath: string,
  check: (result: MeasuredResult, sampling: SamplingReport) => void,
): RepsetReading {
  if (end.status !== 0) {
    // repset exits 1 when a case fails, and its report then says why.
    const failed = end.status === 1 ? failedResult(name, reportPath) : undefined;
    throw new Error(
      failed === undefined ? howRunEnded(`${name}: repset`, end) : caseFailure(name, failed),
    );
  }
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

/** A once request for reading a baseline case's result line, whose shape only the mode decides. */
const BASELINE_RESULT_REQUEST: OnceRequest = { mode: "once", file: resolve(BENCH_FILE), id: "" };

/**
 * Checks one run of a baseline case and reads the median from its `{"median": <ns per call>}`
 * line on stdout.
 *
 * @param name - What the run read, which every error names first.
 * @param run - How the child ended and what it wrote.
 * @returns The median the case printed, in nanoseconds per call.
 * @throws Error naming `name`, how the child ended and its stderr when it exited non-zero or a
 *   signal killed it.
 * @throws Error naming `name` and the case's failure when its result line is a failure, or what
 *   was wrong when the line is not an ok result.
 * @throws Error naming `name` when stdout is not JSON or holds no finite numeric median.
 */
export function baselineMedian(name: string, run: BaselineRun): number {
  if (run.status !== 0) {
    throw new Error(
      `${howRunEnded(`${name}: the baseline child`, run)}. Its stderr:\n${run.stderr}`,
    );
  }
  const result = readResult(run.written, BASELINE_RESULT_REQUEST);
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
 * Throws a spawn failure, such as a missing executable, as an error naming what the run read.
 *
 * @param name - What the run read.
 * @param error - The error `spawnSync` reported, if any.
 * @throws Error naming `name` when `error` is set.
 */
function throwSpawnError(name: string, error: Error | undefined): void {
  if (error !== undefined) {
    throw new Error(`${name}: cannot start the child: ${error.message}`, { cause: error });
  }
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
    const { [CALLS_PER_SAMPLE]: _inherited, ...env } = process.env;
    const run = spawnSync(
      process.execPath,
      [CLI, ...args, "--node-import", TS_LOADER, "--output", outPath],
      {
        env:
          fixedCallsPerSample === undefined
            ? env
            : { ...env, [CALLS_PER_SAMPLE]: String(fixedCallsPerSample) },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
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
type Executables = Readonly<Record<Runtime, string>>;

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
  return baselineMedian(name, {
    status: run.status,
    signal: run.signal,
    written: run.output[RESULT_FD] ?? "",
    stdout: run.stdout,
    stderr: run.stderr,
  });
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
    pairs: { baseline, repset: readings.map((reading) => reading.median), perCallResolutions },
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
 * @param rounds - The scenario's rounds: the first, then the confirmation one when it was taken.
 * @returns One line per reading under `minTime`, naming the round, the pair's number in it and the
 *   value.
 */
function floorBreaks(name: string, rounds: readonly Round[]): string[] {
  return rounds.flatMap((round, roundIndex) =>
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
 * @param rounds - The scenario's rounds: the first, then the confirmation one when it was taken.
 * @param cpu - The CPU the scenario ran on, as its outcome line names it.
 * @returns The lines to print, and the lines of calibrated readings whose timing lasted under
 *   `minTime`.
 * @throws Error when a confirmation round was taken but the verdict holds no confirmation summary,
 *   and RangeError when a round holds fewer repset medians than baseline ones.
 */
function scenarioReport(
  scenario: Scenario,
  verdict: ScenarioVerdict,
  rounds: readonly Round[],
  cpu: string,
): { readonly lines: readonly string[]; readonly floorBreaks: readonly string[] } {
  const name = scenarioName(scenario);
  const lines = roundLines(
    name,
    verdict,
    rounds.map((round) => round.pairs),
    CHECK_SIDES,
  );
  const outcome = scenarioLine(name, `cpu ${cpu}  ${verdict.passed ? "pass" : "FAIL"}`);
  if (scenario.countMode === "one-call") {
    lines.push(outcome);
    return { lines, floorBreaks: [] };
  }
  const readings = rounds.flatMap((round) => round.readings);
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
function cpuName(cpus: CpuLister): string {
  const model = cpus()[0]?.model.trim().replaceAll(/\s+/gu, " ") ?? "";
  return model === "" ? "unknown" : model;
}

/**
 * Runs the timing accuracy check over every scenario, one reading at a time, printing each once
 * judged.
 *
 * @param readers - The two sides' readers; the real ones run `dist/cli.js` and the baseline case in
 *   `dist/child.js`.
 * @param print - Where the rule's line, then each scenario's lines go.
 * @param rule - The margin each runtime's scenarios are judged at, and the line that names it.
 * @param cpus - Lists the host's logical CPUs; each outcome line names the first one's model.
 * @returns 1 when any scenario failed or any calibrated reading's timing lasted under `minTime`, 0
 *   otherwise.
 * @throws Error naming the scenario when a reading cannot be trusted; the real repset reader's
 *   filesystem errors from creating or removing its temporary directory, which name no scenario;
 *   whatever a caller-supplied reader throws; whatever a caller-supplied `cpus` throws; and
 *   whatever `print` throws.
 * @throws RangeError when a round's arrays are empty or differ in length, or a round holds fewer
 *   repset medians than baseline ones.
 * @throws Error when a confirmation round was taken but the verdict holds no confirmation summary.
 */
export function runCheck(
  readers: Readers,
  print: (text: string) => void,
  rule: CheckRule,
  cpus: CpuLister = realCpus,
): 0 | 1 {
  print(`rule: ${rule.label}`);
  const cpu = cpuName(cpus);
  let failed = false;
  for (const scenario of SCENARIOS) {
    const first = takeRound(scenario, readers);
    const rounds = [first];
    const verdict = judgeScenario(
      first.pairs,
      () => {
        const confirmation = takeRound(scenario, readers);
        rounds.push(confirmation);
        return confirmation.pairs;
      },
      rule.margins[scenario.runtime],
    );
    const printed = scenarioReport(scenario, verdict, rounds, cpu);
    failed ||= !verdict.passed || printed.floorBreaks.length > 0;
    print(printed.lines.join("\n"));
  }
  return failed ? 1 : 0;
}

if (import.meta.main) {
  const rule = readArguments(process.argv.slice(2));
  const executables = await findExecutables();
  process.exitCode = runCheck(
    {
      repset: readRepset,
      baseline: (scenario, counts) => readBaseline(executables, scenario, counts),
    },
    console.log,
    rule,
  );
}
