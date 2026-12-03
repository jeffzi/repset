/**
 * Runs a series until it holds the runs it asks for, accepting each run by the one-minute load it
 * ended at, and keeps the set's files: each accepted run's report and header, the tries set aside
 * under `rejected/`, and the set's header with one line per start of the series. The module comment
 * of `run.ts` describes the rules a series follows.
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import { loadavg } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { howRunEnded, type RunEnd } from "../../check-timing-accuracy.js";

/** What a series asks for, as far as running and accepting its runs goes. */
export interface SeriesPlan {
  readonly name: string;
  readonly out: string;
  /** How many accepted runs the series holds. */
  readonly runs: number;
  /** How many busy workers run beside the series, which each header names. */
  readonly load: number;
  readonly waitQuiet: boolean;
  /** Whether a run starts after a wait that ran out, and is kept whatever its end load. */
  readonly allowLoaded: boolean;
  readonly keepGoing: boolean;
  readonly resume: boolean;
  /** The arguments without `--out` and its value or `--resume`, which a resumed start must repeat. */
  readonly startArgs: readonly string[];
}

/** The one-minute load under which the machine counts as quiet, and under which a run must end to be kept. */
const QUIET_LOAD = 2;

/** How many times a run is measured before it is lost; a series gets this many tries per run asked. */
const TRIES_PER_RUN = 3;

/** The subdirectory of `--out` that keeps each rejected try's report and header. */
const REJECTED_DIR = "rejected";

/** The files of a run, its report and its header. */
const RUN_EXTENSIONS = [".json", ".txt"] as const;

const QUIET_WAIT_MS = 20 * 60 * 1000;

const LOAD_POLL_MS = 30 * 1000;

/** The path of the set's header, which holds one line per start of the series. */
function setHeaderPath(series: SeriesPlan): string {
  return join(series.out, `${series.name}-set.txt`);
}

/**
 * Lists the accepted runs' reports and headers of `series` in its output directory.
 *
 * @param series - The series, whose name and output directory are read.
 * @returns The files named `<name>-NN.json` or `<name>-NN.txt`; none when the directory is missing.
 * @throws The filesystem error from reading a directory that exists.
 */
function runFilesIn(series: SeriesPlan): string[] {
  if (!existsSync(series.out)) return [];
  const prefix = `${series.name}-`;
  return readdirSync(series.out).filter(
    (file) => file.startsWith(prefix) && /^\d+\.(?:json|txt)$/u.test(file.slice(prefix.length)),
  );
}

/**
 * Lists the headers in the rejected directory whose names are `prefix` and a number.
 *
 * @param series - The series, whose output directory is read.
 * @param prefix - The start of each header's name, `<run>-try` or `<run>-<why>`.
 * @returns The header file names, sorted; none when nothing was rejected.
 * @throws The filesystem error from reading a directory that exists.
 */
function rejectedHeaders(series: SeriesPlan, prefix: string): string[] {
  const dir = join(series.out, REJECTED_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.startsWith(prefix) && /^\d+\.txt$/u.test(file.slice(prefix.length)))
    .toSorted();
}

/**
 * Counts the rejected tries of one run, kept as `rejected/<run>-tryN.txt`.
 *
 * @param series - The series, whose output directory is read.
 * @param run - The run's name, `<name>-NN`.
 * @returns The header files of its rejected tries, in try order; none when nothing was rejected.
 * @throws The filesystem error from reading a directory that exists.
 */
function rejectedTriesOf(series: SeriesPlan, run: string): string[] {
  return rejectedHeaders(series, `${run}-try`).map((file) => join(series.out, REJECTED_DIR, file));
}

/** The one-minute load average. */
function currentLoad(): number {
  return loadavg()[0] ?? 0;
}

/** What {@link waitForQuiet} reads the load and the time from, and how it waits. */
export interface QuietClock {
  readonly load: () => number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<unknown>;
}

export const SYSTEM_CLOCK: QuietClock = { load: currentLoad, now: Date.now, sleep };

/** How a quiet wait ended: the last load it read, and whether that load was under {@link QUIET_LOAD}. */
interface QuietWait {
  readonly quiet: boolean;
  readonly load: number;
}

/**
 * Waits until the one-minute load reads under {@link QUIET_LOAD} or {@link QUIET_WAIT_MS} pass.
 *
 * @param print - Where the wait is announced.
 * @param clock - Where the load and the time come from, and how a poll waits.
 * @returns How the wait ended.
 */
export async function waitForQuiet(
  print: (text: string) => void,
  clock: QuietClock = SYSTEM_CLOCK,
): Promise<QuietWait> {
  const deadline = clock.now() + QUIET_WAIT_MS;
  let load = clock.load();
  while (load >= QUIET_LOAD && clock.now() < deadline) {
    print(`waiting for a quiet machine: one-minute load ${load.toFixed(2)}`);
    await clock.sleep(LOAD_POLL_MS);
    load = clock.load();
  }
  return { quiet: load < QUIET_LOAD, load };
}

/**
 * Runs a command and reads what it prints.
 *
 * @param command - The command to run.
 * @param args - Its arguments.
 * @returns Its stdout, or `undefined` when it cannot start or exits non-zero.
 */
function outputOf(command: string, args: readonly string[]): string | undefined {
  const run = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (run.error !== undefined || run.status !== 0) return undefined;
  return run.stdout;
}

/**
 * Runs a command and reads the first line it prints.
 *
 * @param command - The command to run.
 * @param args - Its arguments.
 * @returns Its stdout's first line, trimmed, or `absent` when it cannot start or exits non-zero.
 */
function firstLineOf(command: string, args: readonly string[]): string {
  return outputOf(command, args)?.split("\n")[0]?.trim() ?? "absent";
}

/**
 * Reads when the newest file under `dir` last changed.
 *
 * @param dir - The directory to search, subdirectories included.
 * @returns The newest file's modification time in milliseconds; `-Infinity` when `dir` is missing
 *   or holds no file.
 * @throws The filesystem error from reading a directory or file that exists.
 */
function newestFileTime(dir: string): number {
  if (!existsSync(dir)) return Number.NEGATIVE_INFINITY;
  let newest = Number.NEGATIVE_INFINITY;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      newest = Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs);
    }
  }
  return newest;
}

/** The repset commit and the state of its working tree and build. */
interface Build {
  /** The short commit, `absent` when `git` cannot be run. */
  readonly commit: string;
  readonly tree: "absent" | "clean" | "dirty";
  /** Whether `dist/` is older than the newest file under `src/`. */
  readonly stale: boolean;
}

/**
 * Reads the commit, whether the working tree has uncommitted changes, and whether `dist/` is older
 * than the newest file under `src/`.
 *
 * @param root - The repository the commit, the tree and the build are read from.
 * @returns The build; the commit and the tree read `absent` when `git` cannot be run there.
 * @throws The filesystem error from reading `src/` or `dist/`.
 */
function buildOf(root: string): Build {
  const commit = firstLineOf("git", ["-C", root, "rev-parse", "--short", "HEAD"]);
  const changes = outputOf("git", ["-C", root, "status", "--porcelain"]);
  let tree: Build["tree"] = "absent";
  if (changes !== undefined) tree = changes === "" ? "clean" : "dirty";
  const stale = newestFileTime(join(root, "src")) > newestFileTime(join(root, "dist"));
  return { commit, tree, stale };
}

/** Names the repset commit with its tree and build marks, as a header line's tail. */
function buildMarks(build: Build): string {
  return `repset ${build.commit}, tree ${build.tree}, dist ${build.stale ? "stale" : "current"}`;
}

/**
 * Names the runtimes, the repset commit, whether the working tree has uncommitted changes, and
 * whether `dist/` is older than the newest file under `src/`, as a header line.
 *
 * @param root - The repository the commit, the tree and the build are read from.
 * @returns The line; the commit and the tree mark read `absent` when `git` cannot be run there.
 * @throws The filesystem error from reading `src/` or `dist/`.
 */
export function buildLine(root: string): string {
  return (
    `# node ${process.version}, bun ${firstLineOf("bun", ["--version"])}, ` +
    buildMarks(buildOf(root))
  );
}

/** What every run of a series shares: how it reads the load and the repository its header names. */
export interface SeriesContext {
  readonly clock: QuietClock;
  readonly root: string;
  /** The load read before the busy workers started; `undefined` when none run, so each run reads its own. */
  readonly loadBeforeWorkers: number | undefined;
  /** Whether a signal has stopped the series, so no further run may start. */
  readonly stopped: () => boolean;
}

/** Where a start of the series begins: how many runs it holds already and the number of the next. */
export interface SeriesStart {
  readonly accepted: number;
  readonly next: number;
}

/**
 * Says why `series` may not continue its output directory, by comparing this start with the first
 * line of the set's header.
 *
 * @param series - The series, whose output directory and arguments are read.
 * @param build - The commit and the state of the tree and the build now.
 * @returns The difference, named; `undefined` when the series may continue.
 * @throws The filesystem error from reading the set's header.
 */
function resumeRefusal(series: SeriesPlan, build: Build): string | undefined {
  const path = setHeaderPath(series);
  if (!existsSync(path)) return `${series.out} holds no started series ${series.name}`;
  const first = /^# start .*?: repset (\S+), .*, arguments (.*)$/mu.exec(
    readFileSync(path, "utf8"),
  );
  if (first === null) return `${path} names no start of the series`;
  const [, commit, startArgs] = first;
  const args = JSON.stringify(series.startArgs);
  if (args !== startArgs) return `the arguments are ${args}; the series started with ${startArgs}`;
  if (build.commit !== commit) {
    return `the commit is ${build.commit}; the series started at ${commit}`;
  }
  if (build.tree !== "clean") return `the working tree is ${build.tree}, not clean`;
  if (build.stale) return "dist/ is older than the newest file under src/";
  return undefined;
}

/**
 * Reads where `series` begins in its output directory, refusing a directory it cannot use, and
 * adds this start's line to the set's header.
 *
 * @param series - The series to start.
 * @param root - The repository whose commit and state the start line names.
 * @returns How many runs the directory holds already and the number of the next.
 * @throws Error naming the directory when it holds files of the series and `--resume` was not
 *   given, or naming what differs from the first start when it was.
 * @throws The filesystem error from reading `src/`, `dist/` or the output directory, from creating
 *   the output directory, or from writing the set's header.
 */
export function startOf(series: SeriesPlan, root: string): SeriesStart {
  const build = buildOf(root);
  const runFiles = runFilesIn(series);
  const setHeader = setHeaderPath(series);
  let start: SeriesStart = { accepted: 0, next: 1 };
  if (series.resume) {
    const refusal = resumeRefusal(series, build);
    if (refusal !== undefined) throw new Error(`--resume refused: ${refusal}`);
    const numbers = runFiles
      .filter((file) => file.endsWith(".txt"))
      .map((file) => Number(file.slice(series.name.length + 1, -".txt".length)));
    start = { accepted: numbers.length, next: Math.max(0, ...numbers) + 1 };
  } else {
    const existing = existsSync(setHeader) ? [...runFiles, basename(setHeader)] : runFiles;
    if (existing.length > 0) {
      throw new Error(
        `${series.out} already holds ${existing.join(", ")}; give a directory without them, or --resume`,
      );
    }
  }
  mkdirSync(series.out, { recursive: true });
  appendFileSync(
    setHeader,
    `# start ${new Date().toISOString()}: ${buildMarks(build)}, arguments ${JSON.stringify(series.startArgs)}\n`,
  );
  return start;
}

/**
 * Names the busy workers and how the quiet wait ended, as a header line.
 *
 * @param series - The series, whose worker count is read.
 * @param wait - How the quiet wait ended; `undefined` when the series did not wait.
 * @returns The line.
 */
function conditionsLine(series: SeriesPlan, wait: QuietWait | undefined): string {
  let ended = "no wait";
  if (wait !== undefined) {
    ended = `${wait.quiet ? "quiet" : "gave up"} at ${wait.load.toFixed(2)}`;
  }
  return `# conditions: ${String(series.load)} busy workers, ${ended}`;
}

/** One try of a run of a series: the run's name, `<name>-NN`, and its header's conditions line. */
export interface RunTarget {
  readonly name: string;
  readonly conditions: string;
}

/** How one try of a run ended: how its command ended and the one-minute load read after it. */
export interface RunOutcome {
  readonly ended: RunEnd;
  readonly endLoad: number;
}

/** How a series measures each run, and where it prints. */
export interface SeriesWork {
  /** The command's name, which starts each error line it prints. */
  readonly program: string;
  /** What each run runs, which a failed run's line names. */
  readonly command: string;
  /**
   * Runs one try of a run and writes its header file beside its report.
   *
   * @param target - The run's name and its header's conditions line.
   * @returns How the run ended and the one-minute load read after it.
   */
  readonly measure: (target: RunTarget) => Promise<RunOutcome>;
  readonly print: (text: string) => void;
  readonly printError: (text: string) => void;
}

/**
 * Moves a run's report and header, those that exist, to the rejected directory under `kept`.
 *
 * @param series - The series the run belongs to.
 * @param run - The run's name, `<name>-NN`.
 * @param kept - The name the files are kept under, without an extension.
 * @throws The filesystem error from creating the directory or moving the files.
 */
function moveToRejected(series: SeriesPlan, run: string, kept: string): void {
  const dir = join(series.out, REJECTED_DIR);
  mkdirSync(dir, { recursive: true });
  for (const extension of RUN_EXTENSIONS) {
    const from = join(series.out, `${run}${extension}`);
    if (existsSync(from)) renameSync(from, join(dir, `${kept}${extension}`));
  }
}

/**
 * Moves a rejected try's report and header to the rejected directory, named with the try, and
 * lists the run as lost once it has no tries left.
 *
 * @param series - The series the run belongs to.
 * @param run - The run's name, `<name>-NN`.
 * @param work - Where the rejection and the loss are printed.
 * @returns Whether the run is lost.
 * @throws The filesystem error from moving the files or reading the rejected headers.
 */
function rejectTry(series: SeriesPlan, run: string, work: SeriesWork): boolean {
  const attempt = rejectedTriesOf(series, run).length + 1;
  moveToRejected(series, run, `${run}-try${String(attempt)}`);
  work.print(
    `${run}: rejected for its end load, kept as ${REJECTED_DIR}/${run}-try${String(attempt)}`,
  );
  if (attempt < TRIES_PER_RUN) return false;
  const loads = rejectedTriesOf(series, run).map((path) => {
    const text = readFileSync(path, "utf8");
    const start = /^# start load: (\S+)$/mu.exec(text)?.[1] ?? "absent";
    const end = /^# end load: (\S+)/mu.exec(text)?.[1] ?? "absent";
    return `${start}/${end}`;
  });
  work.printError(
    `${run} lost after ${String(TRIES_PER_RUN)} rejected tries; start/end loads ${loads.join(", ")}`,
  );
  return true;
}

/**
 * Moves the report and header of a try that is not an accepted run to the rejected directory, as
 * `<run>-<why>N`, so that neither counts as an accepted run, nor as a try rejected for its end
 * load, and `--resume` runs it again. `N` counts the run's tries set aside for `why` from 1, so an
 * earlier one is never overwritten.
 *
 * @param series - The series the run belongs to.
 * @param run - The run's name, `<name>-NN`.
 * @param why - Why the try is set aside: a signal stopped the series during it, or it did not exit 0.
 * @returns The name the files are kept under in the rejected directory, without an extension.
 * @throws The filesystem error from reading the rejected directory or moving the files.
 */
function setAside(series: SeriesPlan, run: string, why: "stopped" | "failed"): string {
  const prefix = `${run}-${why}`;
  const kept = `${prefix}${String(rejectedHeaders(series, prefix).length + 1)}`;
  moveToRejected(series, run, kept);
  return kept;
}

/**
 * How one try ended for the series: kept, rejected for its end load, failed, set aside because a
 * signal stopped the series during it, or never started.
 */
type TryEnd = "accepted" | "rejected" | "failed" | "stopped" | "not started";

/**
 * Waits for a quiet machine when the series asks, then runs one try of a run and judges it.
 *
 * @param series - The series the run belongs to.
 * @param run - The run's name, `<name>-NN`.
 * @param work - Measures the run and prints.
 * @param context - The clock every run shares, and whether a signal stopped the series.
 * @returns How the try ended; a try whose wait ran out does not start unless `--allow-loaded`, and a
 *   try during which a signal stopped the series is set aside whatever its exit status, as is a
 *   try that did not exit 0.
 * @throws The error `work.measure` throws.
 * @throws The filesystem error from setting a stopped or failed try's files aside.
 */
async function tryRun(
  series: SeriesPlan,
  run: string,
  work: SeriesWork,
  context: SeriesContext,
): Promise<TryEnd> {
  const wait = series.waitQuiet ? await waitForQuiet(work.print, context.clock) : undefined;
  if (wait?.quiet === false && !series.allowLoaded) {
    work.printError(
      `${work.program}: ${run} did not start: the one-minute load reads ${wait.load.toFixed(2)} after the wait`,
    );
    return "not started";
  }
  work.print(`${run}: running`);
  const outcome = await work.measure({ name: run, conditions: conditionsLine(series, wait) });
  return judged(series, run, work, context.stopped() ? undefined : outcome);
}

/**
 * Judges a try that ran, setting it aside when a signal stopped the series during it or when it
 * did not exit 0.
 *
 * @param series - The series the run belongs to.
 * @param run - The run's name, `<name>-NN`.
 * @param work - Names the command and prints.
 * @param outcome - How the try ended; `undefined` when a signal stopped the series during it.
 * @returns How the try ended for the series.
 * @throws The filesystem error from setting a stopped or failed try's files aside.
 */
function judged(
  series: SeriesPlan,
  run: string,
  work: SeriesWork,
  outcome: RunOutcome | undefined,
): TryEnd {
  if (outcome === undefined) {
    const kept = setAside(series, run, "stopped");
    work.printError(
      `${run}: not kept, the busy workers were stopped during it; kept as ${REJECTED_DIR}/${kept}`,
    );
    return "stopped";
  }
  const { ended, endLoad } = outcome;
  if (ended.status !== 0) {
    const textPath = join(series.out, REJECTED_DIR, `${setAside(series, run, "failed")}.txt`);
    work.printError(`${run} failed: ${howRunEnded(work.command, ended)}; see ${textPath}`);
    return "failed";
  }
  const judgesEndLoad = series.waitQuiet && !series.allowLoaded;
  return judgesEndLoad && endLoad >= QUIET_LOAD ? "rejected" : "accepted";
}

/** The name of the series' run numbered `index`, `<name>-NN`. */
function runName(series: SeriesPlan, index: number): string {
  return `${series.name}-${String(index).padStart(2, "0")}`;
}

/** Where a series stands: its accepted and failed runs, the tries spent, and the run under way. */
interface Tally {
  accepted: number;
  readonly failed: string[];
  tries: number;
  index: number;
}

/**
 * Counts how the try of the run under way ended into `tally`, moving to the next run unless a
 * rejected run has tries left.
 *
 * @param series - The series the run belongs to.
 * @param work - Where a rejection and a loss are printed.
 * @param tally - Where the series stands, updated in place.
 * @param ended - How the try ended.
 * @returns Whether the series goes on: not after a try that did not start or was stopped, nor
 *   after a failed run without `--keep-going`.
 * @throws The filesystem error from moving a rejected try's files or reading the rejected headers.
 */
function counted(series: SeriesPlan, work: SeriesWork, tally: Tally, ended: TryEnd): boolean {
  const run = runName(series, tally.index);
  if (ended === "not started" || ended === "stopped") return false;
  if (ended === "failed") {
    if (!series.keepGoing) return false;
    tally.failed.push(run);
  }
  if (ended === "accepted") tally.accepted++;
  if (ended !== "rejected" || rejectTry(series, run, work)) tally.index++;
  return true;
}

/**
 * Runs `series` until it holds the runs it asks for, measuring a rejected run again up to
 * {@link TRIES_PER_RUN} tries, and stopping at the first run that does not exit 0 unless
 * `--keep-going` was given, or after the run in flight once a signal has stopped the series.
 *
 * @param series - The series to run.
 * @param work - Measures the run and prints.
 * @param context - The clock every run shares, and whether a signal stopped the series.
 * @param start - The runs the directory holds already and the number of the next.
 * @returns 0 when the series holds its runs and every run exited 0, 2 otherwise.
 * @throws The error `work.measure` throws.
 * @throws The filesystem error from moving a run's files or reading the rejected headers.
 */
export async function runAll(
  series: SeriesPlan,
  work: SeriesWork,
  context: SeriesContext,
  start: SeriesStart,
): Promise<0 | 2> {
  const budget = TRIES_PER_RUN * (series.runs - start.accepted);
  const tally: Tally = { accepted: start.accepted, failed: [], tries: 0, index: start.next };
  while (tally.accepted + tally.failed.length < series.runs) {
    while (rejectedTriesOf(series, runName(series, tally.index)).length >= TRIES_PER_RUN) {
      tally.index++;
    }
    if (tally.tries >= budget) {
      work.printError(
        `${work.program}: ${String(tally.accepted)} of ${String(series.runs)} runs accepted after ${String(tally.tries)} tries`,
      );
      return 2;
    }
    tally.tries++;
    const run = runName(series, tally.index);
    const ended = await tryRun(series, run, work, context);
    if (context.stopped() || !counted(series, work, tally, ended)) return 2;
  }
  if (tally.failed.length > 0) {
    work.printError(
      `${String(tally.failed.length)} of ${String(series.runs)} runs failed: ${tally.failed.join(", ")}`,
    );
    return 2;
  }
  work.print(`${String(series.runs)} run(s) written to ${series.out}`);
  return 0;
}
