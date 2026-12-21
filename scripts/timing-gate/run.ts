/**
 * The timing gate's bench command: run inside a revision's checkout, it times the gate's bodies
 * with that checkout's built repset and prints one repset JSON report on stdout, the table going to
 * stderr.
 *
 *   TIMING_GATE_HEAD_CHECKOUT=<head checkout> node --import tsx <head checkout>/scripts/timing-gate/run.ts
 *
 * Both revisions time the same bodies: the head checkout's `gate.bench.ts` and the
 * `timing-checks/accuracy-bodies.ts` it imports, copied into a temporary directory inside the
 * working directory, so the base revision needs no `scripts/timing-gate/` of its own. There,
 * `gate.bench.ts` imports `repset` by name, which resolves to the working directory's package and
 * so to its build in `dist/`.
 *
 * `REPSET_CALLS_PER_SAMPLE` fixes the count for a whole run, so repset runs at least once per
 * count mode, and the command merges every run's results into one report. The calibrated cases run
 * on Node, then on Bun without `inlined8`, and the one-call cases on Node then Bun. When
 * `TIMING_GATE_CHROMIUM` names a Chromium runtime entry, such as `chromium@152`, the calibrated
 * cases run on it after Node; the gate sets it to the build both revisions list, or to empty to
 * leave Chromium out.
 *
 * The head checkout's runner also drives the base revision's build: it checks the base build's
 * report with the head's `isReport`, which reads the `schema` number and the `results` and
 * `contests` arrays, and passes the head's flag names and the head's name for
 * `REPSET_CALLS_PER_SAMPLE`. A pull request that raises `schema`, renames `results` or `contests`,
 * or renames a flag this command passes, gets no verdict: the base run fails, the gate exits 2, and
 * the required `Timing checks` job fails. Any other change to the report's keys passes the check. A
 * pull request that renames `REPSET_CALLS_PER_SAMPLE` fails nothing: the base build ignores the new
 * name and calibrates its one-call run, so the one-call metrics compare a calibrated base with a
 * one-call head. Nothing overrides the base or the runner.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

import { OUTPUT_STDOUT } from "../../src/cli/command-line.js";
import { isReport, type Report } from "../../src/report.js";
import { howRunEnded, type RunEnd, throwSpawnError } from "../command-run.js";
import { parsedJson } from "../read-report.js";
import type { CountMode } from "../timing-checks/accuracy-bodies.js";
import { repsetArgs, repsetEnv } from "../timing-checks/repset-run.js";

/** The environment variable naming the head checkout, whose copy of the bodies both revisions time. */
export const HEAD_CHECKOUT_VAR = "TIMING_GATE_HEAD_CHECKOUT";

/**
 * The environment variable naming the Chromium runtime entry the calibrated run times besides Node
 * and Bun, such as `chromium@152`; unset or empty to time Node and Bun only.
 */
export const CHROMIUM_VAR = "TIMING_GATE_CHROMIUM";

/** How one child process ended and what it printed on stdout. */
export interface ChildRun extends RunEnd {
  readonly stdout: string;
}

/**
 * Runs the repset command over the gate's bench file once.
 *
 * @param benchFile - The bench file to run.
 * @param run - The count mode the run times in, the runtime entries to run on, in order, and the
 *   regular expression the ids of the cases to run match.
 * @returns How the run ended and what it printed on stdout.
 * @throws Error naming the run when the command cannot start.
 */
export type RunRepset = (benchFile: string, run: GateRun) => ChildRun;

/** What {@link gateReport} reads and runs. */
export interface GateReportInput {
  /** The head checkout, whose bench file and bodies are copied. */
  readonly headCheckout: string;
  /** The checkout whose build is timed, where the copy goes. */
  readonly cwd: string;
  readonly runRepset: RunRepset;
  /** The Chromium runtime entry the calibrated run times besides Node and Bun; unset or empty for none. */
  readonly chromium?: string | undefined;
}

/** One repset run of the gate: the cases of a count mode that `filter` matches, on `runtimes`. */
export interface GateRun {
  readonly countMode: CountMode;
  readonly runtimes: readonly string[];
  readonly filter: string;
}

const BENCH_FILE = join("scripts", "timing-gate", "gate.bench.ts");

/** The bench file and everything it imports, relative to a checkout's root, `repset` aside. */
const GATE_FILES = [BENCH_FILE, join("scripts", "timing-checks", "accuracy-bodies.ts")];

/** The cases of `countMode`: every id ends with its count mode. */
function countModeFilter(countMode: CountMode): string {
  return `/${countMode}$`;
}

/**
 * The repset runs the gate makes, calibrated first.
 *
 * Bun leaves `inlined8` out: repset's optimized-away check cannot tell so short a body from the
 * empty one there, and failed it on unchanged code. A run lists its cases on its first runtime, so
 * Bun's calibrated cases run on their own.
 *
 * @param chromium - The Chromium runtime entry the calibrated cases run on as well, if any; empty,
 *   as the gate hands a run that leaves Chromium out, means none.
 * @returns The calibrated cases on Node and `chromium` when given, then on Bun without `inlined8`,
 *   then the one-call cases on Node and Bun.
 */
function gateRuns(chromium: string | undefined): readonly [GateRun, ...GateRun[]] {
  const chromiumRuntimes = chromium !== undefined && chromium !== "" ? [chromium] : [];
  return [
    {
      countMode: "calibrated",
      runtimes: ["node", ...chromiumRuntimes],
      filter: countModeFilter("calibrated"),
    },
    {
      countMode: "calibrated",
      runtimes: ["bun"],
      filter: `^(?!inlined8/).*${countModeFilter("calibrated")}`,
    },
    { countMode: "one-call", runtimes: ["node", "bun"], filter: countModeFilter("one-call") },
  ];
}

/** The subject naming the repset run of `countMode` on `runtimes` in a sentence. */
function runSubject(countMode: CountMode, runtimes: readonly string[]): string {
  return `the ${countMode} run on ${runtimes.join(", ")}`;
}

/**
 * Reads the report one repset run printed, refusing a run that failed.
 *
 * @param name - The run, as a sentence's subject naming its count mode and runtimes, which every
 *   error names.
 * @param run - How the run ended and what it printed.
 * @returns The report the run printed.
 * @throws Error naming the run and how it ended when it ended otherwise than with status 0.
 * @throws Error naming the run when its stdout is not JSON, or not a report.
 */
function runReport(name: string, run: ChildRun): Report {
  if (run.status !== 0) throw new Error(howRunEnded(name, run));
  const parsed = parsedJson(run.stdout, `the stdout of ${name}`);
  if (!isReport(parsed)) throw new Error(`${name} printed no report`);
  return parsed;
}

/**
 * Times the gate's bodies in each of its repset runs, on a copy of the head checkout's bench file placed
 * in a temporary directory inside `cwd`, which it removes afterwards.
 *
 * @param input - The head checkout, the working directory, the repset runner and the Chromium
 *   runtime entry the calibrated run times as well, if any.
 * @returns The first run's report, holding every run's results and contests in the order
 *   {@link gateRuns} lists them, calibrated first.
 * @throws Error naming the run when a run ended otherwise than with status 0, or printed
 *   no JSON or no report (see {@link runReport}).
 * @throws The error `input.runRepset` throws, such as a command that cannot start.
 * @throws The filesystem error from copying the files or creating or removing the directory.
 */
export function gateReport({ headCheckout, cwd, runRepset, chromium }: GateReportInput): Report {
  const stage = mkdtempSync(join(cwd, ".timing-gate-"));
  try {
    for (const file of GATE_FILES) cpSync(join(headCheckout, file), join(stage, file));
    const benchFile = join(stage, BENCH_FILE);
    const reportOf = (run: GateRun): Report =>
      runReport(runSubject(run.countMode, run.runtimes), runRepset(benchFile, run));
    const [firstRun, ...laterRuns] = gateRuns(chromium);
    const first = reportOf(firstRun);
    const reports = [first, ...laterRuns.map(reportOf)];
    return {
      ...first,
      results: reports.flatMap((report) => report.results),
      contests: reports.flatMap((report) => report.contests),
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * Runs `command` in `cwd` with `args`, its stderr going to this process's.
 *
 * @param subject - What runs, as a sentence's subject, which the error for a command that cannot
 *   start names.
 * @param command - The executable to run.
 * @param args - The executable's arguments.
 * @param options - The working directory, and the complete environment the command runs with.
 * @returns How the run ended and what it printed on stdout.
 * @throws Error naming `subject` when the command cannot start or prints more than its output
 *   buffer holds.
 */
export function spawnChild(
  subject: string,
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): ChildRun {
  const run = spawnSync(command, args, {
    ...options,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  throwSpawnError(subject, run.error);
  return run;
}

/**
 * Runs the built repset command in `cwd` under the driver's own Node, on each of `runtimes`, over
 * the cases `filter` matches, with `--node-import tsx` and the report on stdout. The table goes to
 * the command's stderr.
 *
 * `REPSET_CALLS_PER_SAMPLE` is set to 1 for a one-call run and removed for a calibrated one.
 *
 * @param cwd - The checkout whose build runs.
 * @param benchFile - The bench file to run.
 * @param run - The count mode the run times in, the runtime entries to run on, in order, and the
 *   regular expression the ids of the cases to run match.
 * @returns How the run ended and what it printed on stdout.
 * @throws Error naming the run when the command cannot start.
 */
function spawnRepset(
  cwd: string,
  benchFile: string,
  { countMode, runtimes, filter }: GateRun,
): ChildRun {
  return spawnChild(
    runSubject(countMode, runtimes),
    process.execPath,
    repsetArgs(
      [relative(cwd, benchFile), "--runtime", runtimes.join(","), "--filter", filter],
      OUTPUT_STDOUT,
    ),
    { cwd, env: repsetEnv(countMode === "one-call" ? 1 : undefined) },
  );
}

/* istanbul ignore if -- @preserve Only a spawned process runs this block, where coverage
   cannot see it. tests/scripts/timing-gate.test.ts runs this script that way. */
if (import.meta.main) {
  const headCheckout = process.env[HEAD_CHECKOUT_VAR];
  if (headCheckout === undefined || headCheckout === "") {
    throw new Error(`${HEAD_CHECKOUT_VAR} must name the head checkout's directory`);
  }
  const cwd = process.cwd();
  const report = gateReport({
    headCheckout,
    cwd,
    runRepset: (benchFile, run) => spawnRepset(cwd, benchFile, run),
    chromium: process.env[CHROMIUM_VAR],
  });
  process.stdout.write(`${JSON.stringify(report)}\n`);
}
