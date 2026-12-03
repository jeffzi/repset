/**
 * Runs a contest bench file with the built repset command, once or as a series, and keeps each
 * run's report beside a header that says where and how it ran.
 *
 *   node --import tsx scripts/design/contests/run.ts <bench> --out <dir> [--runs <k>] [--load <n> | --wait-quiet [--allow-loaded]] [--keep-going] [--resume] [repset options...]
 *
 * Each run writes `<dir>/<name>-NN.json`, the report repset writes through `-o`, and
 * `<dir>/<name>-NN.txt`: the header, repset's output, its exit status and the load at the end.
 * The header names the machine, the runtime versions, the repset commit with whether the working
 * tree had uncommitted changes and whether `dist/` is older than the newest file under `src/`, the
 * busy-worker count and how the run's quiet wait ended, the command with the report by its file
 * name, and the one-minute load at the start. `<name>` is the bench file's name without
 * `.bench.ts`; `NN` counts from 01. Every run gets its own seed. Each start of the series adds a
 * line to the set's header, `<dir>/<name>-set.txt`, naming the commit, the tree and build marks,
 * and the arguments without `--out` and `--resume`. A directory that already holds a report,
 * header or set header of the same name is refused before anything runs, unless `--resume`.
 *
 * `--runs` sets how many accepted runs the series holds (default 1). `--wait-quiet` waits before
 * every run until the one-minute load reads under 2.0 or 20 minutes pass; a run whose wait runs
 * out does not start, and a run that ends with the load at 2.0 or more is rejected: its report and
 * header move to `<dir>/rejected/<name>-NN-tryT`, and the run is measured again after a new wait.
 * A run rejected on its third try is lost, listed with the start and end load of each try, and a
 * further run takes its place, within three tries per run asked. `--allow-loaded`, given with
 * `--wait-quiet` only, starts a run whose wait ran out and rejects no run. `--load` keeps that many
 * busy worker processes running for every run, and stops them when the series ends, also when a
 * run fails; the start load of a run under busy workers is the one read before they started.
 * `--load` above 0 refuses `--wait-quiet`, whose wait would read the workers' own load. Under busy
 * workers, SIGINT or SIGTERM stops the workers at once and ends the series, with status 2, once
 * the run in flight returns. That run was not measured under the series' load, so it is not kept,
 * whatever its exit status: its report and header move to `<dir>/rejected/<name>-NN-stoppedS`,
 * where they count as no try, and `--resume` runs it again. A run that does not exit 0 is not kept
 * either: its report and header move to `<dir>/rejected/<name>-NN-failedF`, where they count as no
 * try, and `--resume` runs it again. `--keep-going` runs the rest of the series after a run that
 * does not exit 0. `--resume` continues the directory after its last accepted run, when the commit
 * and the arguments are those of the first start, the tree is clean and `dist/` is current. Every
 * other option goes to repset, after the bench file and `--node-import tsx`.
 *
 * Run it from the repository root, after a build: it runs `dist/cli.js`. It exits 0 when the series
 * holds its runs and every run exited 0, and 2 on bad arguments, on a directory it may not use, at
 * a wait that ran out, when the tries run out short of the runs asked, at a signal under busy
 * workers, or at the first run that did not exit 0, naming it; with `--keep-going`, at the end,
 * naming every run that did not.
 */
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { thrownMessage } from "../../../src/utils.js";
import { CLI, repsetEnv, type RunEnd, TS_LOADER } from "../../check-timing-accuracy.js";
import {
  buildLine,
  machineLine,
  type QuietClock,
  REJECTED_DIR,
  type RunOutcome,
  type RunTarget,
  runAll,
  type SeriesContext,
  type SeriesLayout,
  type SeriesPlan,
  type SeriesStart,
  type SeriesWork,
  startOf,
  SYSTEM_CLOCK,
  waitEnded,
} from "./accepted-runs.js";
import { parseSeries, PROGRAM, type SeriesArgs, USAGE } from "./run-args.js";

/** How one repset run ended and what it printed, stderr then stdout. */
export interface RepsetRun extends RunEnd {
  readonly output: string;
}

/**
 * Runs the built repset command once.
 *
 * @param args - The arguments after `dist/cli.js`.
 * @returns How the run ended and what it printed, at once or once the run ends.
 * @throws Error when the command cannot start or prints more than its output buffer holds.
 */
export type RunRepset = (args: readonly string[]) => RepsetRun | Promise<RepsetRun>;

/** The signals that stop a series under busy workers. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM"] as const;

type StopSignal = (typeof STOP_SIGNALS)[number];

/** Where a series hears {@link STOP_SIGNALS}, as `process` does. */
export interface SignalSource {
  readonly on: (signal: StopSignal, listener: () => void) => unknown;
  readonly off: (signal: StopSignal, listener: () => void) => unknown;
}

/** Busy worker processes that load the machine while the series runs. */
export interface Workers {
  readonly processIds: readonly number[];
  /** Kills every worker and resolves once each has exited. */
  readonly stop: () => Promise<void>;
}

/** What {@link runSeries} runs and where it prints. */
interface SeriesInput extends LoadInput {
  readonly runRepset: RunRepset;
  readonly print: (text: string) => void;
  readonly printError: (text: string) => void;
  /** Where the load and the time come from, and how the quiet wait polls; the system's by default. */
  readonly clock?: QuietClock;
  /** The repository whose commit, working tree and build each header names; `.` by default. */
  readonly root?: string;
}

/** What the arguments ask for, with where its runs keep their files. */
interface Series extends SeriesArgs, SeriesPlan {}

/** Room for a long series' progress lines; a run that prints more is stopped. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** The script each busy worker runs: it spins one core until it is killed. */
const BUSY_LOOP = "for (;;) {}";

/** The name of the series' run numbered `index`, `<name>-NN`. */
function runName(name: string, index: number): string {
  return `${name}-${String(index).padStart(2, "0")}`;
}

/**
 * Lists the accepted runs' reports and headers of the series `name` in `out`.
 *
 * @param name - The series' name.
 * @param out - The output directory.
 * @returns The files named `<name>-NN.json` or `<name>-NN.txt`; none when the directory is missing.
 * @throws The filesystem error from reading a directory that exists.
 */
function runFilesIn(name: string, out: string): string[] {
  if (!existsSync(out)) return [];
  const prefix = `${name}-`;
  return readdirSync(out).filter(
    (file) => file.startsWith(prefix) && /^\d+\.(?:json|txt)$/u.test(file.slice(prefix.length)),
  );
}

/**
 * Lays out the series `name` in `out`: each run keeps its header and its report as `<name>-NN`, and
 * the set's header is `<name>-set.txt`.
 *
 * @param name - The series' name.
 * @param out - The output directory.
 * @returns The layout.
 */
function runLayout(name: string, out: string): SeriesLayout {
  const setHeader = `${name}-set.txt`;
  return {
    unit: "run",
    series: name,
    setHeader,
    wrapsArguments: false,
    nameOf: (index) => runName(name, index),
    filesOf: (index) => [`${runName(name, index)}.txt`, `${runName(name, index)}.json`],
    acceptedIn: () =>
      runFilesIn(name, out)
        .filter((file) => file.endsWith(".txt"))
        .map((file) => Number(file.slice(name.length + 1, -".txt".length))),
    usedIn: () => {
      const runFiles = runFilesIn(name, out);
      return existsSync(join(out, setHeader)) ? [...runFiles, setHeader] : runFiles;
    },
    loadsOf: (index, attempt) => {
      const kept = `${runName(name, index)}-try${String(attempt)}.txt`;
      const text = readFileSync(join(out, REJECTED_DIR, kept), "utf8");
      const start = /^# start load: (\S+)$/mu.exec(text)?.[1] ?? "absent";
      const end = /^# end load: (\S+)/mu.exec(text)?.[1] ?? "absent";
      return `${start}/${end}`;
    },
  };
}

/** Names the busy workers and how the run's quiet wait ended, as a header line. */
function conditionsLine(series: Series, target: RunTarget): string {
  return `# conditions: ${String(series.load)} busy workers, ${waitEnded(target.wait)}`;
}

/**
 * Runs one try of a run of the series and writes its report path's header file.
 *
 * @param series - The series the run belongs to.
 * @param target - The run's name and how its quiet wait ended.
 * @param context - The clock and the repository every run shares.
 * @param runRepset - Runs the built command.
 * @returns How repset ended and the load after it, once the run ends.
 * @throws Error when repset cannot start or prints more than its output buffer holds, from
 *   `runRepset`.
 * @throws The filesystem error from reading `src/` or `dist/`, or from writing the header file.
 */
async function runOnce(
  series: Series,
  target: RunTarget,
  context: SeriesContext,
  runRepset: RunRepset,
): Promise<RunOutcome> {
  const run = target.name;
  const reportFile = `${run}.json`;
  const repsetOptions = [series.bench, "--node-import", TS_LOADER, ...series.repsetArgs, "-o"];
  const startLoad = context.loadBeforeWorkers ?? context.clock.load();
  const header = [
    `# ${run} — ${new Date().toISOString()}`,
    machineLine(),
    buildLine(context.root),
    conditionsLine(series, target),
    `# command: node ${[CLI, ...repsetOptions, reportFile].join(" ")}`,
    `# start load: ${startLoad.toFixed(2)}`,
  ];
  const ended = await runRepset([...repsetOptions, join(series.out, reportFile)]);
  const status = ended.signal ?? String(ended.status);
  const endLoad = context.clock.load();
  writeFileSync(
    join(series.out, `${run}.txt`),
    [
      ...header,
      ended.output.trimEnd(),
      `exit ${status}`,
      `# end load: ${endLoad.toFixed(2)} — ${new Date().toISOString()}`,
      "",
    ].join("\n"),
  );
  return { ended, endLoad };
}

/**
 * Runs the series the arguments ask for (see the module comment).
 *
 * @param args - The command's arguments.
 * @param input - Runs repset, starts the workers, hears signals and prints.
 * @returns 0 when the series holds its runs and every run exited 0; 2 on bad arguments, an output
 *   directory the series may not use, a wait that ran out, tries spent short of the runs asked, a
 *   failed run, a signal under busy workers, or an error, each named.
 */
export async function runSeries(args: readonly string[], input: SeriesInput): Promise<0 | 2> {
  const root = input.root ?? ".";
  const started = startedSeries(args, root, input);
  if (started === undefined) return 2;
  const { series, start } = started;
  const workOf = (context: SeriesContext): SeriesWork => ({
    program: PROGRAM,
    command: "repset",
    measure: (target: RunTarget) => runOnce(series, target, context, input.runRepset),
    print: input.print,
    printError: input.printError,
  });
  const clock = input.clock ?? SYSTEM_CLOCK;
  return runUnderLoad({ series, start, load: series.load, workOf }, { clock, root }, input);
}

/** A started series and the load it runs beside. */
export interface LoadedSeries {
  readonly series: SeriesPlan;
  readonly start: SeriesStart;
  /** How many busy workers run beside every unit; 0 for none. */
  readonly load: number;
  /** Measures each unit and prints, reading the load and the stop through `context`. */
  readonly workOf: (context: SeriesContext) => SeriesWork;
}

/** What holding a series' load needs: how to start the workers and where a signal is heard. */
export interface LoadInput {
  readonly startWorkers: (count: number) => Promise<Workers>;
  /** Where a series under busy workers hears a signal to stop; `process` by default. */
  readonly signals?: SignalSource;
}

/**
 * Runs a started series beside its busy workers, stopping them when it ends, also when a unit fails
 * or measuring throws; under busy workers, a stop signal stops the workers at once and ends the
 * series once the unit in flight returns. The start load of a unit under busy workers is the one
 * read before they started.
 *
 * @param loaded - The series, where it begins, its load and how it measures each unit.
 * @param shared - The clock and the repository every unit shares.
 * @param input - Starts the workers and names where the signals are heard.
 * @returns What {@link runAll} returns; 2 when measuring threw, the workers failed to start or
 *   stop, or a signal stopped the series, each named on the work's error output.
 */
export async function runUnderLoad(
  loaded: LoadedSeries,
  shared: Pick<SeriesContext, "clock" | "root">,
  input: LoadInput,
): Promise<0 | 2> {
  const loadBeforeWorkers = loaded.load > 0 ? shared.clock.load() : undefined;
  const hold = holdLoad(loaded.load, input);
  const stopped = (): boolean => hold.signal() !== undefined;
  const context: SeriesContext = { ...shared, loadBeforeWorkers, stopped };
  const work = loaded.workOf(context);
  const report = (error: unknown): void => {
    work.printError(`${work.program}: ${thrownMessage(error)}`);
  };
  let status: 0 | 2 = 2;
  try {
    await hold.start();
    if (!stopped()) status = await runAll(loaded.series, work, context, loaded.start);
  } catch (error) {
    report(error);
  }
  try {
    await hold.release();
  } catch (error) {
    report(error);
    status = 2;
  }
  const signal = hold.signal();
  if (signal !== undefined) {
    work.printError(`${work.program}: stopped by ${signal}`);
    status = 2;
  }
  return status;
}

/**
 * Reads the series the arguments ask for and starts it in its output directory, printing why when
 * it cannot.
 *
 * @param args - The command's arguments.
 * @param root - The repository whose commit and state the set's header names.
 * @param input - Where the error is printed.
 * @returns The series and where it begins; `undefined` after printing the error, with the usage
 *   line when the arguments are not a series.
 */
function startedSeries(
  args: readonly string[],
  root: string,
  input: SeriesInput,
): { series: Series; start: SeriesStart } | undefined {
  let series: Series;
  try {
    const parsed = parseSeries(args);
    series = { ...parsed, layout: runLayout(parsed.name, parsed.out) };
  } catch (error) {
    input.printError(`${PROGRAM}: ${thrownMessage(error)}\n${USAGE}`);
    return undefined;
  }
  try {
    return { series, start: startOf(series, root) };
  } catch (error) {
    input.printError(`${PROGRAM}: ${thrownMessage(error)}`);
    return undefined;
  }
}

/** A series' busy workers and its hold on {@link STOP_SIGNALS} while they run. */
interface LoadHold {
  /** Starts the workers; none when the series runs under no load. */
  readonly start: () => Promise<void>;
  /** The first stop signal heard; `undefined` while none has come, and always under no load. */
  readonly signal: () => StopSignal | undefined;
  /** Stops the workers, rejecting with their stop's error, and stops listening for signals. */
  readonly release: () => Promise<void>;
}

/**
 * Holds `load` busy workers for a series, stopping them at the first stop signal, while the run in
 * flight goes on.
 *
 * @param load - How many workers the series runs beside; 0 listens for no signal.
 * @param input - Starts the workers, and names where the signals are heard.
 * @returns The hold; nothing starts until its `start` is called.
 */
function holdLoad(load: number, input: LoadInput): LoadHold {
  let workers: Workers | undefined;
  let stopping: Promise<void> | undefined;
  const stopWorkers = (): Promise<void> | undefined => {
    if (workers !== undefined) stopping ??= workers.stop();
    return stopping;
  };
  const listener = load > 0 ? listenForStop(input.signals ?? process, stopWorkers) : undefined;
  return {
    start: async () => {
      if (load > 0) workers = await input.startWorkers(load);
    },
    signal: () => listener?.signal(),
    release: async () => {
      try {
        await stopWorkers();
      } finally {
        listener?.close();
      }
    },
  };
}

/** A series' hold on {@link STOP_SIGNALS}. */
interface StopListener {
  /** The first signal heard; `undefined` while none has come. */
  readonly signal: () => StopSignal | undefined;
  readonly close: () => void;
}

/**
 * Listens for {@link STOP_SIGNALS}, stopping the busy workers at the first one heard, while the run
 * in flight goes on.
 *
 * @param signals - Where the signals are heard.
 * @param stopWorkers - Starts stopping the workers, returning the stop under way, or `undefined`
 *   while none has started; the series waits for that same stop later, where its error surfaces.
 * @returns Which signal was heard, and how to stop listening.
 */
function listenForStop(
  signals: SignalSource,
  stopWorkers: () => Promise<void> | undefined,
): StopListener {
  let heard: StopSignal | undefined;
  const listeners = STOP_SIGNALS.map((signal) => {
    const listener = (): void => {
      heard ??= signal;
      void stopWorkers()?.catch(() => undefined);
    };
    signals.on(signal, listener);
    return { signal, listener };
  });
  return {
    signal: () => heard,
    close: () => {
      for (const { signal, listener } of listeners) signals.off(signal, listener);
    },
  };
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
 * @throws Error when the process started without a process id.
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
    const child = spawnProcess(process.execPath, ["-e", BUSY_LOOP], { stdio: "ignore" });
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
 * The run does not block the event loop, so a signal is heard while it is in flight.
 *
 * @param args - The arguments after `dist/cli.js`.
 * @returns How the run ended and its output, stderr then stdout, once it has ended.
 * @throws Error when the command cannot start, or prints more than {@link MAX_OUTPUT_BYTES} and is
 *   stopped.
 */
async function runBuiltRepset(args: readonly string[]): Promise<RepsetRun> {
  const child = spawn(process.execPath, [CLI, ...args], {
    env: repsetEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let bytes = 0;
  const collect =
    (chunks: Buffer[]) =>
    (chunk: Buffer): void => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) child.kill("SIGKILL");
      else chunks.push(chunk);
    };
  child.stdout.on("data", collect(stdout));
  child.stderr.on("data", collect(stderr));
  const ended = await new Promise<RunEnd>((resolve, reject) => {
    child.once("error", (error) => {
      reject(new Error(`repset cannot start: ${error.message}`, { cause: error }));
    });
    child.once("close", (status, signal) => {
      resolve({ status, signal });
    });
  });
  if (bytes > MAX_OUTPUT_BYTES) {
    throw new Error(`repset printed more than ${String(MAX_OUTPUT_BYTES)} bytes and was stopped`);
  }
  return {
    ...ended,
    output: `${Buffer.concat(stderr).toString()}${Buffer.concat(stdout).toString()}`,
  };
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
