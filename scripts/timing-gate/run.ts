/**
 * The timing gate's bench command: run inside a revision's checkout, it times the gate's bodies
 * with that checkout's built repset and prints one repset JSON report on stdout, the table going to
 * stderr.
 *
 *   TIMING_GATE_HEAD_CHECKOUT=<head checkout> node --import tsx <head checkout>/scripts/timing-gate/run.ts
 *
 * Both revisions time the same bodies: the head checkout's `gate.bench.ts` and the `bodies.ts` it
 * imports, copied into a temporary directory inside the working directory, so the base revision
 * needs no `scripts/timing-gate/` of its own. There, `gate.bench.ts` imports `repset` by name,
 * which resolves to the working directory's package and so to its build in `dist/`.
 *
 * `REPSET_CALLS_PER_SAMPLE` fixes the count for a whole run, so repset runs once per count mode,
 * Node then Bun, and the command merges both runs' results into one report.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

import { howItEnded } from "../../src/children.js";
import { OUTPUT_STDOUT } from "../../src/command-line.js";
import { firstFailedResult, isReport, type Report } from "../../src/report.js";
import { thrownMessage } from "../../src/utils.js";
import { repsetEnv, throwSpawnError } from "../check-timing-accuracy.js";
import type { CountMode } from "../check-timing-accuracy/bodies.js";

/** The environment variable naming the head checkout, whose copy of the bodies both revisions time. */
export const HEAD_CHECKOUT_VAR = "TIMING_GATE_HEAD_CHECKOUT";

/** How one child process ended and what it printed on stdout. */
export interface ChildRun {
  readonly status: number | null;
  /** The signal that killed the run, if any. */
  readonly signal?: NodeJS.Signals | null;
  readonly stdout: string;
}

/** Runs the repset command over the bench file at `benchFile` on the cases of `countMode`. */
export type RunRepset = (benchFile: string, countMode: CountMode) => ChildRun;

/** What {@link gateReport} reads and runs. */
export interface GateReportInput {
  /** The head checkout, whose bench file and bodies are copied. */
  readonly headCheckout: string;
  /** The checkout whose build is timed, where the copy goes. */
  readonly cwd: string;
  readonly runRepset: RunRepset;
}

const BENCH_FILE = join("scripts", "timing-gate", "gate.bench.ts");

/** The bench file and everything it imports, relative to a checkout's root, `repset` aside. */
const GATE_FILES = [BENCH_FILE, join("scripts", "check-timing-accuracy", "bodies.ts")];

/**
 * Says how a child run ended, as a sentence.
 *
 * @param subject - What ran, as a sentence's subject.
 * @param run - How the run ended.
 * @returns The sentence naming `subject` and the run's exit status or signal.
 */
export function runEnded(subject: string, run: ChildRun): string {
  return howItEnded(subject, { kind: "exit", code: run.status, signal: run.signal ?? null });
}

/** The subject naming the repset run of `countMode` in a sentence. */
function runSubject(countMode: CountMode): string {
  return `the ${countMode} run`;
}

/**
 * Reads the report one count mode's run printed, refusing a run that failed.
 *
 * @param countMode - The run's count mode, which every error names.
 * @param run - How the run ended and what it printed.
 * @returns The report the run printed.
 * @throws Error naming the count mode and how the run ended when it ended otherwise than with
 *   status 0.
 * @throws Error naming the count mode when its stdout is not JSON, or not a report.
 * @throws Error naming the count mode, the runtime and the case when a case failed.
 */
function runReport(countMode: CountMode, run: ChildRun): Report {
  const name = runSubject(countMode);
  if (run.status !== 0) throw new Error(runEnded(name, run));
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout);
  } catch (error) {
    throw new Error(`${name} printed no JSON: ${thrownMessage(error)}`, { cause: error });
  }
  if (!isReport(parsed)) throw new Error(`${name} printed no report`);
  const failed = firstFailedResult(parsed);
  if (failed !== undefined) {
    throw new Error(
      `${name}: on ${failed.runtime.name}, ${failed.id} failed in phase ${failed.error.phase}: ${failed.error.message}`,
    );
  }
  return parsed;
}

/**
 * Times the gate's bodies once per count mode, on a copy of the head checkout's bench file placed
 * in a temporary directory inside `cwd`, which it removes afterwards.
 *
 * @param input - The head checkout, the working directory and the repset runner.
 * @returns The calibrated run's report, holding both runs' results and contests, calibrated first.
 * @throws Error naming the count mode when a run ended otherwise than with status 0, printed no
 *   JSON or no report, or reports a failed case (see {@link runReport}).
 * @throws The filesystem error from copying the files or creating or removing the directory.
 */
export function gateReport({ headCheckout, cwd, runRepset }: GateReportInput): Report {
  const stage = mkdtempSync(join(cwd, ".timing-gate-"));
  try {
    for (const file of GATE_FILES) cpSync(join(headCheckout, file), join(stage, file));
    const benchFile = join(stage, BENCH_FILE);
    const calibrated = runReport("calibrated", runRepset(benchFile, "calibrated"));
    const oneCall = runReport("one-call", runRepset(benchFile, "one-call"));
    return {
      ...calibrated,
      results: [...calibrated.results, ...oneCall.results],
      contests: [...calibrated.contests, ...oneCall.contests],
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
 * @throws Error naming `subject` when the command cannot start.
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
 * Runs the built repset command in `cwd` under the driver's own Node, on Node then Bun, over the
 * cases of `countMode`, with `--node-import tsx` and the report on stdout. The table goes to the
 * command's stderr.
 *
 * `REPSET_CALLS_PER_SAMPLE` is set to 1 for the one-call run and removed for the calibrated one.
 *
 * @param cwd - The checkout whose build runs.
 * @param benchFile - The bench file to run.
 * @param countMode - The count mode whose cases run.
 * @returns How the run ended and what it printed on stdout.
 * @throws Error naming the count mode when the command cannot start.
 */
function spawnRepset(cwd: string, benchFile: string, countMode: CountMode): ChildRun {
  return spawnChild(
    runSubject(countMode),
    process.execPath,
    [
      join("dist", "cli.js"),
      relative(cwd, benchFile),
      "--runtime",
      "node,bun",
      "--filter",
      `/${countMode}$`,
      "--node-import",
      "tsx",
      "--output",
      OUTPUT_STDOUT,
    ],
    { cwd, env: repsetEnv(countMode === "one-call" ? 1 : undefined) },
  );
}

if (import.meta.main) {
  const headCheckout = process.env[HEAD_CHECKOUT_VAR];
  if (headCheckout === undefined || headCheckout === "") {
    throw new Error(`${HEAD_CHECKOUT_VAR} must name the head checkout's directory`);
  }
  const cwd = process.cwd();
  const report = gateReport({
    headCheckout,
    cwd,
    runRepset: (benchFile, countMode) => spawnRepset(cwd, benchFile, countMode),
  });
  process.stdout.write(`${JSON.stringify(report)}\n`);
}
