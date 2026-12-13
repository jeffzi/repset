/**
 * Fakes and fixtures for tests that run a contest series through `runSeries`, and the
 * committed-project and clock fixtures the round-script tests share.
 */
import { readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { QuietClock } from "../scripts/design/contests/accepted-runs.js";
import type { Workers } from "../scripts/design/contests/busy-workers.js";
import { runSeries } from "../scripts/design/contests/run.js";
import type { CommandRun } from "../scripts/timing-checks/accuracy.js";
import type { Report } from "../src/report.js";
import { runToEnd } from "./run-to-end.js";
import { temporaryDir, temporaryProject } from "./temporary-dir.js";

/** What `runSeries` runs and where it prints. */
export type SeriesInput = Parameters<typeof runSeries>[1];

/** Printers for a series whose output the test does not read. */
export const DISCARD_OUTPUT: Pick<SeriesInput, "print" | "printError"> = {
  print: () => undefined,
  printError: () => undefined,
};

/** The report path after `-o` in a repset run's `args`; throws when `-o` is absent or last. */
function reportPathIn(args: readonly string[]): string {
  const flag = args.indexOf("-o");
  const report = flag === -1 ? undefined : args[flag + 1];
  if (report === undefined) throw new Error(`no report path after -o in ${args.join(" ")}`);
  return report;
}

/** A fake repset run, from its arguments to how it ended and what it printed. */
type FakeRepset = (args: readonly string[]) => CommandRun;

/** A repset run that writes `{}` to the report path after `-o` and exits with `status`. */
export function repsetExiting(status: number): FakeRepset {
  return (args) => {
    writeFileSync(reportPathIn(args), "{}");
    return { status, stdout: "", stderr: "" };
  };
}

/** A case's result in a fake report, as `<id>@<runtime>:<failed|ok>`. */
type FakeResult = `${string}@${string}:${"failed" | "ok"}`;

/**
 * Builds a repset run that writes a report to the path after `-o`, or lists the one case `banana`
 * when given `--list`.
 *
 * @param runtimes - The runtimes the report says it ran on.
 * @param results - The report's results.
 * @param exitStatus - The status a run that writes the report exits with.
 * @param measure - What the report says it measured.
 * @returns The run, from its arguments; it throws when they hold neither `--list` nor a path after
 *   `-o`.
 */
export function repsetReportingOne(
  runtimes: readonly string[],
  results: readonly FakeResult[],
  exitStatus = 1,
  measure: Report["options"]["measure"] = ["time"],
): FakeRepset {
  return (args) => {
    if (args.includes("--list")) return { status: 0, stdout: "banana\n", stderr: "" };
    const report = reportPathIn(args);
    const written = results.map((result) => {
      const [, id, runtime, status] = /^(.+)@(.+):(.+)$/u.exec(result) ?? [];
      return { id, runtime: { name: runtime, version: "1" }, status };
    });
    const options = { runtimes, measure };
    writeFileSync(report, JSON.stringify({ schema: 1, options, results: written, contests: [] }));
    return { status: exitStatus, stdout: "", stderr: "" };
  };
}

/** A repset run on Node of the one case `banana`, which fails or not, that exits 1. */
export function repsetExitingOne(caseFailed: boolean): FakeRepset {
  return repsetReportingOne(["node"], [`banana@node:${caseFailed ? "failed" : "ok"}`]);
}

/** A repset run that exits with `status` without writing a report, as one cut short does. */
export function repsetExitingWithoutReport(status: number): () => CommandRun {
  return () => ({ status, stdout: "", stderr: "" });
}

/** A repset run that exits 0 like `repsetExiting(0)`, pushing the arguments of each run to `runs`. */
export function recordingRepset(runs: (readonly string[])[]): FakeRepset {
  const exiting = repsetExiting(0);
  return (args) => {
    runs.push(args);
    return exiting(args);
  };
}

/** The name prefix of the temporary directories these tests make. */
export const RUN_DIR_PREFIX = "design-run-";

/** Series arguments for banana.bench.ts into a fresh output directory, then `extra`. */
export function seriesArgs(...extra: string[]): string[] {
  return ["banana.bench.ts", "--out", temporaryDir(RUN_DIR_PREFIX), ...extra];
}

/** Runs a series of `args` with `runRepset` on idle workers and a quiet clock, then `input`, returning its status and the texts it printed to each stream. */
export async function seriesStreams(
  args: readonly string[],
  runRepset: FakeRepset,
  input: Partial<SeriesInput> = {},
): Promise<{ status: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const status = await runSeries(args, {
    runRepset,
    startWorkers: idleWorkers,
    clock: fakeClock([0]).clock,
    print: (text) => {
      stdout.push(text);
    },
    printError: (text) => {
      stderr.push(text);
    },
    ...input,
  });
  return { status, stdout, stderr };
}

/** Matches the name of a run's report or header. */
export const RUN_FILE_PATTERN = /-\d+\.(?:json|txt)$/u;

/** The names in `dir` that are a run's report or header, sorted. */
export function runFilesIn(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => RUN_FILE_PATTERN.test(name))
    .toSorted();
}

/** A clock reading `loads` in turn, the last one forever, each sleep moving it on by its length. */
export function fakeClock(loads: readonly number[]): { sleeps: number[]; clock: QuietClock } {
  let now = 0;
  let reads = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      load: () => loads[Math.min(reads++, loads.length - 1)] ?? 0,
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
        await Promise.resolve();
      },
    },
  };
}

/** Busy workers that start no process. */
export function idleWorkers(): Promise<Workers> {
  return Promise.resolve({ processIds: [], stop: () => Promise.resolve() });
}

/**
 * Runs git with the user's configuration replaced by an empty file: git on Windows cannot read the
 * null device as one.
 *
 * @param dir - The directory git runs in.
 * @param args - Git's arguments.
 * @throws When git exits with a status other than 0, cannot start, or runs past its timeout.
 */
export function git(dir: string, ...args: string[]): void {
  const globalConfig = join(temporaryDir(RUN_DIR_PREFIX), "gitconfig");
  writeFileSync(globalConfig, "");
  const run = runToEnd(
    "git",
    ["-c", "user.name=banana", "-c", "user.email=banana@example.com", ...args],
    { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: globalConfig } },
  );
  if (run.status !== 0)
    throw new Error(`git ${args.join(" ")} exited ${run.status}: ${run.stderr}`);
}

const SRC_TIME = 1_700_000_000;
const DIST_TIME = SRC_TIME + 60;

/** A project with its files committed, whose `dist/` is newer than every file under `src/`. */
export function builtProject(): string {
  const root = temporaryProject(RUN_DIR_PREFIX, {
    "README.md": "banana\n",
    "src/cli/args.ts": "",
    "dist/cli.js": "",
  });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "banana");
  utimesSync(join(root, "src/cli/args.ts"), SRC_TIME, SRC_TIME);
  utimesSync(join(root, "dist/cli.js"), DIST_TIME, DIST_TIME);
  return root;
}

/** Makes a file deep under `src/` of the built project `root` newer than its `dist/`. */
export function makeDistStale(root: string): void {
  utimesSync(join(root, "src/cli/args.ts"), DIST_TIME + 60, DIST_TIME + 60);
}

/** Changes a tracked file of the built project `root` without committing it. */
export function changeTrackedFile(root: string): void {
  writeFileSync(join(root, "README.md"), "kiwi and banana\n");
}
