/** Fakes and fixtures for tests that run a contest series through `runSeries`. */
import { spawnSync } from "node:child_process";
import { readdirSync, utimesSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";

import type { QuietClock } from "../../scripts/design/contests/accepted-runs.js";
import { runSeries, startWorkers } from "../../scripts/design/contests/run.js";
import type { RepsetRun, Workers } from "../../scripts/design/contests/run.js";
import { temporaryDir, temporaryProject } from "./temporary-dir.js";

/** What `runSeries` runs and where it prints. */
export type SeriesInput = Parameters<typeof runSeries>[1];

/** Printers for a series whose output the test does not read. */
export const DISCARD_OUTPUT: Pick<SeriesInput, "print" | "printError"> = {
  print: () => undefined,
  printError: () => undefined,
};

/** A repset run that writes `{}` to the report path after `-o` and exits with `status`. */
export function repsetExiting(status: number): (args: readonly string[]) => RepsetRun {
  return (args) => {
    const flag = args.indexOf("-o");
    const report = flag === -1 ? undefined : args[flag + 1];
    if (report === undefined) throw new Error(`no report path after -o in ${args.join(" ")}`);
    writeFileSync(report, "{}");
    return { status, output: "" };
  };
}

/** A repset run that exits 0 like `repsetExiting(0)`, pushing the arguments of each run to `runs`. */
export function recordingRepset(
  runs: (readonly string[])[],
): (args: readonly string[]) => RepsetRun {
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

/** Runs a series of `args` with `runRepset`, then `input`, returning its status and the texts it printed to each stream. */
export async function seriesStreams(
  args: readonly string[],
  runRepset: (args: readonly string[]) => RepsetRun,
  input: Partial<SeriesInput> = {},
): Promise<{ status: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const status = await runSeries(args, {
    runRepset,
    startWorkers,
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

/** Runs git with `args` in `dir` without the user's configuration, throwing unless it exits 0. */
export function git(dir: string, ...args: string[]): void {
  const run = spawnSync(
    "git",
    ["-c", "user.name=banana", "-c", "user.email=banana@example.com", ...args],
    { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: devNull } },
  );
  if (run.status !== 0)
    throw new Error(`git ${args.join(" ")} exited ${run.status}: ${run.stderr}`);
}

const SRC_TIME = 1_700_000_000;
export const DIST_TIME = SRC_TIME + 60;

/** A project with its files committed, whose `dist/` is newer than every file under `src/`. */
export function builtProject(): string {
  const root = temporaryProject(RUN_DIR_PREFIX, {
    "README.md": "banana\n",
    "src/index.ts": "",
    "src/cli/args.ts": "",
    "dist/cli.js": "",
  });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "banana");
  for (const path of ["src", "src/index.ts", "src/cli", "src/cli/args.ts"]) {
    utimesSync(join(root, path), SRC_TIME, SRC_TIME);
  }
  for (const path of ["dist", "dist/cli.js"]) {
    utimesSync(join(root, path), DIST_TIME, DIST_TIME);
  }
  return root;
}
