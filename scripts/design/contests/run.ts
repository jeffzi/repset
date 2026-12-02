/**
 * Runs a contest bench file with the built repset command, once or as a series, and keeps each
 * run's report beside a header that says where and how it ran.
 *
 *   node --import tsx scripts/design/contests/run.ts <bench> --out <dir> [--runs <k>] [--load <n>] [--wait-quiet] [repset options...]
 *
 * Each run writes `<dir>/<name>-NN.json`, the report repset writes through `-o`, and
 * `<dir>/<name>-NN.txt`: the header (machine, runtime versions, repset commit, command, the
 * one-minute load), repset's output, its exit status and the load at the end. `<name>` is the
 * bench file's name without `.bench.ts`; `NN` counts from 01. Every run gets its own seed.
 *
 * `--runs` sets how many runs the series holds (default 1). `--wait-quiet` waits, before the first
 * run only, until the one-minute load reads under 2.0 or 20 minutes pass, so the series runs under
 * one load. `--load` keeps that many busy worker processes running for every run, and stops them
 * when the series ends, also when a run fails. Every other option goes to repset, after the bench
 * file and `--node-import tsx`.
 *
 * Run it from the repository root, after a build: it runs `dist/cli.js`. It exits 0 when every run
 * exited 0, and 2 on bad arguments or at the first run that did not, naming it.
 */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release, type } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { thrownMessage } from "../../../src/utils.js";
import {
  CLI,
  cpuName,
  howRunEnded,
  repsetEnv,
  type RunEnd,
  throwSpawnError,
  TS_LOADER,
} from "../../check-timing-accuracy.js";
import { countOption } from "./command.js";

/** How one repset run ended and what it printed, stderr then stdout. */
export interface RepsetRun extends RunEnd {
  readonly output: string;
}

/**
 * Runs the built repset command once.
 *
 * @param args - The arguments after `dist/cli.js`.
 * @returns How the run ended and what it printed.
 * @throws Error when the command cannot start or prints more than its output buffer holds.
 */
export type RunRepset = (args: readonly string[]) => RepsetRun;

/** Busy worker processes that load the machine while the series runs. */
export interface Workers {
  readonly processIds: readonly number[];
  /** Kills every worker and resolves once each has exited. */
  readonly stop: () => Promise<void>;
}

/** What {@link runSeries} runs and where it prints. */
export interface SeriesInput {
  readonly runRepset: RunRepset;
  readonly startWorkers: (count: number) => Promise<Workers>;
  readonly print: (text: string) => void;
  readonly printError: (text: string) => void;
}

/** What the arguments ask for. */
interface Series {
  readonly bench: string;
  readonly name: string;
  readonly out: string;
  readonly runs: number;
  readonly load: number;
  readonly waitQuiet: boolean;
  /** Every argument that is not a series option, in order; `-o` is refused, since each run sets it. */
  readonly repsetArgs: readonly string[];
}

const PROGRAM = "run.ts";

const USAGE = `usage: ${PROGRAM} <bench> --out <dir> [--runs <k>] [--load <n>] [--wait-quiet] [repset options...]`;

const BENCH_SUFFIX = ".bench.ts";

/** The one-minute load under which the machine counts as quiet. */
const QUIET_LOAD = 2;

const QUIET_WAIT_MS = 20 * 60 * 1000;

const LOAD_POLL_MS = 30 * 1000;

/** Room for a long series' progress lines, which spawnSync's 1 MiB default can cut. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Thrown for arguments the series cannot run with; its message names the argument. */
class UsageError extends Error {}

/** The series' own options that take a value; every option outside these and `--wait-quiet` goes to repset. */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(["--out", "--runs", "--load"]);

/** repset's report options, which the series sets per run from `--out`. */
const OUTPUT_OPTIONS: ReadonlySet<string> = new Set(["-o", "--output"]);

/** The arguments after the bench file, split between the series and repset. */
interface SplitOptions {
  /** Each value option given, with the argument after it, `undefined` when none follows. */
  readonly values: ReadonlyMap<string, string | undefined>;
  readonly waitQuiet: boolean;
  readonly repsetArgs: readonly string[];
}

/**
 * Reads a count option's value.
 *
 * @param option - The option, which the error names.
 * @param values - The value options given.
 * @param fallback - The count when the option is not given.
 * @param least - The smallest count allowed.
 * @returns The count.
 * @throws UsageError when the option is given without a value, or with one that is not decimal
 *   digits naming a safe integer of `least` or more.
 */
function countOf(
  option: string,
  values: SplitOptions["values"],
  fallback: number,
  least: number,
): number {
  if (!values.has(option)) return fallback;
  const value = values.get(option);
  if (value === undefined) throw new UsageError(`${option} needs a value`);
  try {
    return countOption(option, value, least);
  } catch (error) {
    throw new UsageError(thrownMessage(error), { cause: error });
  }
}

/**
 * Splits the arguments after the bench file between the series' options and repset's.
 *
 * @param rest - The arguments after the bench file.
 * @returns The series' options and the arguments left for repset, in order.
 * @throws UsageError when repset's own output option is given.
 */
function splitOptions(rest: readonly string[]): SplitOptions {
  const values = new Map<string, string | undefined>();
  let waitQuiet = false;
  const repsetArgs: string[] = [];
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    if (OUTPUT_OPTIONS.has(arg)) throw new UsageError(`${arg} is set per run from --out`);
    if (VALUE_OPTIONS.has(arg)) values.set(arg, rest[++index]);
    else if (arg === "--wait-quiet") waitQuiet = true;
    else repsetArgs.push(arg);
  }
  return { values, waitQuiet, repsetArgs };
}

/**
 * Reads the series the arguments ask for; options it does not know go to repset.
 *
 * @param args - The command's arguments.
 * @returns The series.
 * @throws UsageError when the bench file or `--out` is missing, the bench file's name does not end
 *   in `.bench.ts`, a count is not a whole number in range, or repset's own output option is given.
 */
function parseSeries(args: readonly string[]): Series {
  const [bench, ...rest] = args;
  if (bench === undefined || bench.startsWith("-")) throw new UsageError("no bench file given");
  if (!bench.endsWith(BENCH_SUFFIX)) {
    throw new UsageError(`the bench file ${bench} does not end in ${BENCH_SUFFIX}`);
  }
  const { values, waitQuiet, repsetArgs } = splitOptions(rest);
  const out = values.get("--out");
  if (out === undefined) throw new UsageError("no --out directory given");
  return {
    bench,
    name: basename(bench, BENCH_SUFFIX),
    out,
    runs: countOf("--runs", values, 1, 1),
    load: countOf("--load", values, 0, 0),
    waitQuiet,
    repsetArgs,
  };
}

/** The one-minute load average. */
function currentLoad(): number {
  return loadavg()[0] ?? 0;
}

/** The one-minute load average, to two decimals. */
function oneMinuteLoad(): string {
  return currentLoad().toFixed(2);
}

/** What {@link waitForQuiet} reads the load and the time from, and how it waits. */
interface QuietClock {
  readonly load: () => number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<unknown>;
}

const SYSTEM_CLOCK: QuietClock = { load: currentLoad, now: Date.now, sleep };

/**
 * Waits until the one-minute load reads under {@link QUIET_LOAD} or {@link QUIET_WAIT_MS} pass.
 *
 * @param print - Where the wait is announced.
 * @param clock - Where the load and the time come from, and how a poll waits.
 */
export async function waitForQuiet(
  print: (text: string) => void,
  clock: QuietClock = SYSTEM_CLOCK,
): Promise<void> {
  const deadline = clock.now() + QUIET_WAIT_MS;
  for (let load = clock.load(); load >= QUIET_LOAD && clock.now() < deadline; load = clock.load()) {
    print(`waiting for a quiet machine: one-minute load ${load.toFixed(2)}`);
    await clock.sleep(LOAD_POLL_MS);
  }
}

/**
 * Runs a command and reads the first line it prints.
 *
 * @param command - The command to run.
 * @param args - Its arguments.
 * @returns Its stdout's first line, trimmed, or `absent` when it cannot start or exits non-zero.
 */
function firstLineOf(command: string, args: readonly string[]): string {
  const run = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (run.error !== undefined || run.status !== 0) return "absent";
  return run.stdout.split("\n")[0]?.trim() ?? "absent";
}

/** Where the series runs: the machine, the runtimes and the repset commit, as header lines. */
function machineLines(): string[] {
  return [
    `# machine: ${cpuName(cpus)}, ${type()} ${release()}`,
    `# node ${process.version}, bun ${firstLineOf("bun", ["--version"])}, ` +
      `repset ${firstLineOf("git", ["rev-parse", "--short", "HEAD"])}`,
  ];
}

/** One run of a series: its name, `<name>-NN`, and where its header file goes. */
interface RunTarget {
  readonly name: string;
  readonly textPath: string;
}

/**
 * Runs one run of the series and writes its report path's header file.
 *
 * @param series - The series the run belongs to.
 * @param target - The run's name and the path of its header file.
 * @param machine - The header lines naming the machine.
 * @param runRepset - Runs the built command.
 * @returns How repset ended.
 * @throws Error when repset cannot start or prints more than its output buffer holds, from
 *   `runRepset`.
 * @throws The filesystem error from writing the header file.
 */
function runOnce(
  series: Series,
  target: RunTarget,
  machine: readonly string[],
  runRepset: RunRepset,
): RepsetRun {
  const { name: run, textPath } = target;
  const args = [
    series.bench,
    "--node-import",
    TS_LOADER,
    ...series.repsetArgs,
    "-o",
    join(series.out, `${run}.json`),
  ];
  const header = [
    `# ${run} — ${new Date().toISOString()}`,
    ...machine,
    `# command: node ${[CLI, ...args].join(" ")}`,
    `# start load: ${oneMinuteLoad()}`,
  ];
  const ended = runRepset(args);
  const status = ended.signal ?? String(ended.status);
  writeFileSync(
    textPath,
    [
      ...header,
      ended.output.trimEnd(),
      `exit ${status}`,
      `# end load: ${oneMinuteLoad()} — ${new Date().toISOString()}`,
      "",
    ].join("\n"),
  );
  return ended;
}

/**
 * Runs every run of `series` in order, stopping at the first that does not exit 0.
 *
 * @param series - The series to run.
 * @param input - Runs repset and prints.
 * @returns 0 when every run exited 0, 2 otherwise.
 * @throws Error when repset cannot start or prints more than its output buffer holds, from
 *   `input.runRepset`.
 * @throws The filesystem error from creating the output directory or writing a header file.
 */
function runAll(series: Series, input: SeriesInput): 0 | 2 {
  mkdirSync(series.out, { recursive: true });
  const machine = machineLines();
  for (let index = 1; index <= series.runs; index++) {
    const run = `${series.name}-${String(index).padStart(2, "0")}`;
    const textPath = join(series.out, `${run}.txt`);
    input.print(`${run}: running`);
    const ended = runOnce(series, { name: run, textPath }, machine, input.runRepset);
    if (ended.status !== 0) {
      input.printError(`${run} failed: ${howRunEnded("repset", ended)}; see ${textPath}`);
      return 2;
    }
  }
  input.print(`${String(series.runs)} run(s) written to ${series.out}`);
  return 0;
}

/**
 * Runs the series the arguments ask for (see the module comment).
 *
 * @param args - The command's arguments.
 * @param input - Runs repset, starts the workers and prints.
 * @returns 0 when every run exited 0; 2 on bad arguments, a failed run, or an error, each named.
 */
export async function runSeries(args: readonly string[], input: SeriesInput): Promise<0 | 2> {
  const report = (error: unknown): void => {
    input.printError(`${PROGRAM}: ${thrownMessage(error)}`);
  };
  let series: Series;
  try {
    series = parseSeries(args);
  } catch (error) {
    input.printError(`${PROGRAM}: ${thrownMessage(error)}\n${USAGE}`);
    return 2;
  }
  if (series.waitQuiet) await waitForQuiet(input.print);
  let workers: Workers | undefined;
  let status: 0 | 2;
  try {
    if (series.load > 0) workers = await input.startWorkers(series.load);
    status = runAll(series, input);
  } catch (error) {
    report(error);
    status = 2;
  }
  try {
    await workers?.stop();
  } catch (error) {
    report(error);
    status = 2;
  }
  return status;
}

/**
 * Kills `child` and resolves once it has exited.
 *
 * @param child - A worker that started.
 */
async function killed(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      resolve();
    });
  });
  child.kill("SIGKILL");
  await exited;
}

/**
 * Waits until `child` has started.
 *
 * @param child - A process just spawned.
 * @returns The process id once the process has started.
 * @throws The error `child` emitted when it could not start.
 */
async function processIdOnceStarted(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      child.off("spawn", onSpawn);
      reject(error);
    };
    const onSpawn = (): void => {
      child.off("error", onError);
      if (child.pid === undefined) reject(new Error("the process started without a process id"));
      else resolve(child.pid);
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
}

/**
 * Starts `count` busy worker processes, each spinning one core under this Node, one after another.
 *
 * @param count - How many workers to start.
 * @param spawnProcess - Spawns each worker, as `spawn` does.
 * @returns The workers, once each has started; they run until stopped, and `stop` rejects with the
 *   first error a worker emitted, once every worker has exited.
 * @throws Error naming the worker that cannot start, with the spawn error as its cause, once the
 *   workers already started have been killed and have exited.
 */
export async function startWorkers(
  count: number,
  spawnProcess: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcess = spawn,
): Promise<Workers> {
  const children: ChildProcess[] = [];
  const processIds: number[] = [];
  const errors: Error[] = [];
  for (let index = 0; index < count; index++) {
    const child = spawnProcess(process.execPath, ["-e", "for (;;) {}"], { stdio: "ignore" });
    let processId: number;
    try {
      processId = await processIdOnceStarted(child);
    } catch (error) {
      await Promise.all(children.map(killed));
      throw new Error(
        `busy worker ${index + 1} of ${count} cannot start: ${thrownMessage(error)}`,
        { cause: error },
      );
    }
    child.on("error", (error) => {
      errors.push(error);
    });
    children.push(child);
    processIds.push(processId);
  }
  return {
    processIds,
    stop: async () => {
      await Promise.all(children.map(killed));
      const [first] = errors;
      if (first !== undefined)
        throw new Error(`a busy worker failed: ${first.message}`, { cause: first });
    },
  };
}

/**
 * Runs the built repset command once under this Node, without `REPSET_CALLS_PER_SAMPLE` in its
 * environment, so each repset child calibrates its own count.
 *
 * @param args - The arguments after `dist/cli.js`.
 * @returns How the run ended and its output, stderr then stdout.
 * @throws Error when the command cannot start or prints more than its output buffer holds.
 */
function runBuiltRepset(args: readonly string[]): RepsetRun {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: repsetEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  throwSpawnError("repset", run.error);
  return { status: run.status, signal: run.signal, output: `${run.stderr}${run.stdout}` };
}

if (import.meta.main) {
  process.exitCode = await runSeries(process.argv.slice(2), {
    runRepset: runBuiltRepset,
    startWorkers,
    print: (text) => {
      process.stdout.write(`${text}\n`);
    },
    printError: (text) => {
      process.stderr.write(`${text}\n`);
    },
  });
}
