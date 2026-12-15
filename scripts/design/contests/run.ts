/**
 * Runs a contest bench file with the built repset command, once or as a series, and keeps each
 * run's report beside a header that says where and how it ran.
 *
 *   node --import tsx scripts/design/contests/run.ts <bench> --out <dir> [--runs <k>] [--load <n> | --wait-quiet] [--keep-going] [--resume] [repset options...]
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
 * every run until the one-minute load reads under 2.0 or 20 minutes pass; a run whose wait runs out
 * does not start, and a run that ends with the load at 3.0 or more, the quiet load and its own, is
 * rejected: its report and header move to `<dir>/rejected/<name>-NN-tryT`, and the run is measured
 * again after a new wait. A run rejected on its third try is lost, listed with the start and end
 * load of each try, and a further run takes its place, within three tries per run asked. `--load`
 * keeps that many busy worker processes running for every run, and stops them when the series ends,
 * also when a run fails; the start load of a run under busy workers is the one read before they
 * started. `--load` above 0 refuses `--wait-quiet`, whose wait would read the workers' own load.
 * Under busy workers, SIGINT, SIGTERM or SIGHUP stops the workers at once and ends the series, with
 * status 2, once the run in flight returns. That run was not measured under the series' load, so it
 * is not kept, whatever its exit status: its report and header move to
 * `<dir>/rejected/<name>-NN-stoppedS`, where they count as no try, and `--resume` runs it again. A
 * run that exited 1 with a complete report holding a failed case stays in the set as a failed run,
 * complete meaning a result for every case `repset --list` selects with the same options, on every
 * runtime the run measured on, which leaves Bun out when it measured no time: the set's figures
 * count its failed cases, and `--resume` counts it in its place. Any other run that does not exit 0
 * is not kept: its report and header move to `<dir>/rejected/<name>-NN-failedF`, where they count
 * as no try, and `--resume` runs it again. `--keep-going` runs the rest of the series after a run
 * that does not exit 0.
 *
 * `--resume` continues the directory after its last kept run, when the commit and the arguments are
 * those of the first start, the tree is clean and `dist/` is current. It reads how each kept run
 * ended from the `exit <status>` line right before the end load line of `<name>-NN.txt`, and
 * refuses the directory, naming the run, when a kept run has no such file or the file no such line.
 * A kept run that failed is not measured again: it fills its place among the runs asked and has
 * spent one of the tries, of which a resumed start has three per run asked that is not kept as
 * accepted.
 *
 * Every other option goes to repset, after the bench file and `--node-import tsx`.
 *
 * Run it from the repository root, after a build: it runs `dist/cli.js`. It exits 0 when the series
 * holds its runs and every run exited 0, and 2 on bad arguments, on a directory it may not use, at
 * a wait that ran out, when the tries run out short of the runs asked, at a signal under busy
 * workers, or at the first run that did not exit 0, naming it; with `--keep-going`, at the end,
 * naming every run that did not. With `--resume` it also exits 2, naming each, when the directory
 * keeps a run that failed, even when it already holds every run asked.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, parse } from "node:path";

import { entryRuntime, type RuntimeEntry } from "../../../src/measure/runtime.js";
import { firstFailedResult, type Report } from "../../../src/report.js";
import { canRead } from "../../../src/run.js";
import { thrownMessage } from "../../../src/utils.js";
import { readReport } from "../../read-report.js";
import {
  CLI,
  type CommandRun,
  howRunEnded,
  repsetEnv,
  type RunEnd,
  runEndOf,
  TS_LOADER,
} from "../../timing-checks/repset-run.js";
import {
  type KeptUnits,
  loadText,
  type QuietClock,
  REJECTED_DIR,
  type RunOutcome,
  type RunTarget,
  type SeriesContext,
  type SeriesLayout,
  type SeriesPlan,
  type SeriesStart,
  type SeriesWork,
  startArgsOf,
  startOf,
  SYSTEM_CLOCK,
  waitEnded,
} from "./accepted-runs.js";
import { buildLine, machineLine } from "./build-state.js";
import { type LoadInput, runUnderLoad, startWorkers } from "./busy-workers.js";
import { checkQuietOptions, CONSOLE_OUTPUT, countOption } from "./command.js";

/** What the arguments ask for, as far as the arguments say it. */
interface SeriesArgs extends Omit<SeriesPlan, "layout"> {
  readonly name: string;
  /** How many busy workers run beside the series, which each header names. */
  readonly load: number;
  readonly bench: string;
  /** Every argument that is not a series option, in order; `-o` is refused, since each run sets it. */
  readonly repsetArgs: readonly string[];
}

const PROGRAM = "run.ts";

const USAGE = `usage: ${PROGRAM} <bench> --out <dir> [--runs <k>] [--load <n> | --wait-quiet] [--keep-going] [--resume] [repset options...]`;

const BENCH_SUFFIX = ".bench.ts";

/** The series' own options that take a value; every option outside these and {@link FLAGS} goes to repset. */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(["--out", "--runs", "--load"]);

/** The series' own options that take no value. */
const FLAGS: ReadonlySet<string> = new Set(["--wait-quiet", "--keep-going", "--resume"]);

/** repset's report options, which the series sets per run from `--out`. */
const OUTPUT_OPTIONS: ReadonlySet<string> = new Set(["-o", "--output"]);

/** The arguments after the bench file, split between the series and repset. */
interface SplitOptions {
  /** Each value option given, with the argument after it, `undefined` when none follows. */
  readonly values: ReadonlyMap<string, string | undefined>;
  /** Each of {@link FLAGS} given. */
  readonly flags: ReadonlySet<string>;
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
 * @throws Error when the option is given without a value, or with one that is not decimal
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
  if (value === undefined) throw new Error(`${option} needs a value`);
  return countOption(option, value, least);
}

/**
 * Splits the arguments after the bench file between the series' options and repset's.
 *
 * @param rest - The arguments after the bench file.
 * @returns The series' options and the arguments left for repset, in order.
 * @throws Error when repset's own output option is given.
 */
function splitOptions(rest: readonly string[]): SplitOptions {
  const values = new Map<string, string | undefined>();
  const flags = new Set<string>();
  const repsetArgs: string[] = [];
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    if (OUTPUT_OPTIONS.has(arg)) throw new Error(`${arg} is set per run from --out`);
    if (VALUE_OPTIONS.has(arg)) values.set(arg, rest[++index]);
    else if (FLAGS.has(arg)) flags.add(arg);
    else repsetArgs.push(arg);
  }
  return { values, flags, repsetArgs };
}

/** The option a resumed start need not repeat: where the files go. */
const START_ONLY_OPTIONS: ReadonlySet<string> = new Set(["--out"]);

/**
 * The arguments every repset command of a series starts with: the bench file, the loader, and the
 * options the series passes through.
 *
 * @param series - The series.
 * @returns The arguments, in order.
 */
function repsetPrefix(series: Series): string[] {
  return [series.bench, "--node-import", TS_LOADER, ...series.repsetArgs];
}

/**
 * Reads the series the arguments ask for; options it does not know go to repset.
 *
 * @param args - The command's arguments.
 * @returns The series.
 * @throws Error when the bench file or `--out` is missing, the bench file's name does not end in
 *   `.bench.ts`, a count is not a whole number in range, repset's own output option is given, or
 *   `--wait-quiet` comes with a `--load` above 0.
 */
function parseSeries(args: readonly string[]): SeriesArgs {
  const [bench, ...rest] = args;
  if (bench === undefined || bench.startsWith("-")) throw new Error("no bench file given");
  if (!bench.endsWith(BENCH_SUFFIX)) {
    throw new Error(`the bench file ${bench} does not end in ${BENCH_SUFFIX}`);
  }
  const { values, flags, repsetArgs } = splitOptions(rest);
  const out = values.get("--out");
  if (out === undefined) throw new Error("no --out directory given");
  const waitQuiet = flags.has("--wait-quiet");
  const load = countOf("--load", values, 0, 0);
  checkQuietOptions(waitQuiet, load);
  return {
    bench,
    name: basename(bench, BENCH_SUFFIX),
    out,
    runs: countOf("--runs", values, 1, 1),
    load,
    waitQuiet,
    keepGoing: flags.has("--keep-going"),
    resume: flags.has("--resume"),
    repsetArgs,
    startArgs: startArgsOf(args, START_ONLY_OPTIONS, false),
  };
}

/**
 * Runs the built repset command once.
 *
 * @param args - The arguments after `dist/cli.js`.
 * @returns How the run ended and what it printed, at once or once the run ends.
 * @throws Error when the command cannot start or prints more than its output buffer holds.
 */
export type RunRepset = (args: readonly string[]) => CommandRun | Promise<CommandRun>;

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

/** The name of the series' run numbered `index`, `<name>-NN`. */
function runName(name: string, index: number): string {
  return `${name}-${String(index).padStart(2, "0")}`;
}

/**
 * Lists the kept runs' reports and headers of the series `name` in `out`.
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
 * repset's status when a case failed; it also exits 1 when it crashed, its last report write failed
 * or an output stream failed, each of which can leave a report missing results.
 */
const REPSET_CASE_FAILED = 1;

/** Whether a result's runtime ran the entry `entry`: by its entry, or by name in a report that names none. */
function ranOn(
  runtime: { readonly name: string; readonly entry?: string },
  entry: RuntimeEntry,
): boolean {
  return runtime.entry === undefined
    ? runtime.name === entryRuntime(entry)
    : runtime.entry === entry;
}

/**
 * Tells whether a run that did not exit 0 stays in the set as a failed run. The report's options
 * also name a runtime that could read nothing of what the run measured, where no child started.
 *
 * @param path - The run's report.
 * @param ended - How the run ended.
 * @param listed - Lists the cases the series' runs select.
 * @returns `true` when the run exited 1 and its report holds a failed case and a result for every
 *   listed case on every runtime it measured on; `false` otherwise, also when the report is missing
 *   or unreadable. The cases are listed only when the earlier checks pass.
 * @throws Error from `listed`, when the cases cannot be listed.
 */
async function keptAsFailed(
  path: string,
  ended: RunEnd,
  listed: () => Promise<readonly string[]>,
): Promise<boolean> {
  if (ended.status !== REPSET_CASE_FAILED) return false;
  let report: Report;
  try {
    report = readReport("repset", path);
  } catch {
    // A run that left no report, or one that is not a report, is set aside like any other failure.
    return false;
  }
  if (firstFailedResult(report) === undefined) return false;
  const ids = await listed();
  const { runtimes, measure } = report.options;
  const measuredOn = runtimes.filter((runtime) => canRead(runtime, measure));
  return measuredOn.every((runtime) =>
    ids.every((id) =>
      report.results.some((result) => result.id === id && ranOn(result.runtime, runtime)),
    ),
  );
}

/**
 * The exit line of a run's text file, read only right before the end load line that ends the file,
 * since repset's own output above it may hold a line of the same shape.
 */
const EXIT_LINE = /\nexit (\S+)\n# end load: [^\n]*\n*$/u;

/**
 * Reads the runs of the series `name` that `out` keeps and how each ended, from its text file.
 *
 * @param name - The series' name.
 * @param out - The output directory.
 * @returns The runs that exited 0, those that did not, and why the end of any other cannot be read:
 *   it has a report but no text file, or its text file holds no exit line.
 * @throws The filesystem error from reading the directory or a text file.
 */
function keptRunsIn(name: string, out: string): KeptUnits {
  const files = new Set(runFilesIn(name, out));
  const runs = new Set([...files].map((file) => Number(parse(file).name.slice(name.length + 1))));
  const accepted: number[] = [];
  const failed: number[] = [];
  const unreadable: string[] = [];
  for (const index of [...runs].toSorted((left, right) => left - right)) {
    const run = runName(name, index);
    const textFile = `${run}.txt`;
    if (!files.has(textFile)) {
      unreadable.push(`${run} has no ${textFile}, which says how it ended`);
      continue;
    }
    const status = EXIT_LINE.exec(readFileSync(join(out, textFile), "utf8"))?.[1];
    if (status === undefined) {
      unreadable.push(`${textFile} holds no exit line right before its end load line`);
    } else {
      (status === "0" ? accepted : failed).push(index);
    }
  }
  return { accepted, failed, unreadable };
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
    keptIn: () => keptRunsIn(name, out),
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
  return `# conditions: ${String(series.load)} busy workers, ${waitEnded(target)}`;
}

/**
 * Runs one try of a run of the series and writes its report path's header file.
 *
 * @param series - The series the run belongs to.
 * @param target - The run's name and how its quiet wait ended.
 * @param context - The clock and the repository every run shares.
 * @param repset - Runs the built command, and lists the cases the series' runs select.
 * @returns How repset ended, the load after it and whether a failed run stays in the set, once the
 *   run ends.
 * @throws Error when repset cannot start or prints more than its output buffer holds, from
 *   `repset.run`, or when the cases cannot be listed, from `repset.listed`.
 * @throws The filesystem error from reading `src/` or `dist/`, or from writing the header file.
 */
async function runOnce(
  series: Series,
  target: RunTarget,
  context: SeriesContext,
  repset: { readonly run: RunRepset; readonly listed: () => Promise<readonly string[]> },
): Promise<RunOutcome> {
  const run = target.name;
  const reportFile = `${run}.json`;
  const reportPath = join(series.out, reportFile);
  const repsetOptions = [...repsetPrefix(series), "-o"];
  const startLoad = context.loadBeforeWorkers ?? context.clock.load();
  const header = [
    `# ${run} — ${new Date().toISOString()}`,
    machineLine(),
    buildLine(context.root),
    conditionsLine(series, target),
    `# command: node ${[CLI, ...repsetOptions, reportFile].join(" ")}`,
    `# start load: ${loadText(startLoad)}`,
  ];
  const ended = await repset.run([...repsetOptions, reportPath]);
  const status = ended.signal ?? String(ended.status);
  const endLoad = context.clock.load();
  writeFileSync(
    join(series.out, `${run}.txt`),
    [
      ...header,
      `${ended.stderr}${ended.stdout}`.trimEnd(),
      `exit ${status}`,
      `# end load: ${loadText(endLoad)} — ${new Date().toISOString()}`,
      "",
    ].join("\n"),
  );
  const keepsFailed = await keptAsFailed(reportPath, ended, repset.listed);
  return { ended, endLoad, keepsFailed };
}

/**
 * Runs the series the arguments ask for (see the module comment).
 *
 * @param args - The command's arguments.
 * @param input - Runs repset, starts the workers, hears signals and prints.
 * @returns 0 when the series holds its runs and every run exited 0; 2 on bad arguments, an output
 *   directory the series may not use, a wait that ran out, tries spent short of the runs asked, a
 *   failed run, one kept by an earlier start included, a signal under busy workers, or an error,
 *   each named.
 */
export async function runSeries(args: readonly string[], input: SeriesInput): Promise<0 | 2> {
  const root = input.root ?? ".";
  const started = startedSeries(args, root, input);
  if (started === undefined) return 2;
  const { series, start } = started;
  // Named before anything can end the start early, such as busy workers that do not start.
  if (start.failed.length > 0) {
    input.printError(`runs kept as failed by an earlier start: ${start.failed.join(", ")}`);
  }
  let cases: Promise<readonly string[]> | undefined;
  const repset = {
    run: input.runRepset,
    listed: () => (cases ??= listedCases(input.runRepset, [...repsetPrefix(series), "--list"])),
  };
  const workOf = (context: SeriesContext): SeriesWork => ({
    program: PROGRAM,
    command: "repset",
    measure: (target: RunTarget) => runOnce(series, target, context, repset),
    print: input.print,
    printError: input.printError,
  });
  const clock = input.clock ?? SYSTEM_CLOCK;
  return runUnderLoad({ series, start, load: series.load, workOf }, { clock, root }, input);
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

/**
 * Lists the case ids repset selects, one per line of what it prints to stdout.
 *
 * @param runRepset - Runs the built command.
 * @param args - The arguments after `dist/cli.js`, `--list` among them.
 * @returns The ids, in repset's order, once it exits 0.
 * @throws Error when repset does not exit 0, naming how it ended and what it printed to stderr.
 * @throws Error when repset cannot start or prints more than its output buffer holds, from
 *   `runRepset`.
 */
async function listedCases(
  runRepset: RunRepset,
  args: readonly string[],
): Promise<readonly string[]> {
  const listing = await runRepset(args);
  if (listing.status !== 0) {
    throw new Error(`${howRunEnded("repset --list", listing)}: ${listing.stderr.trimEnd()}`);
  }
  return listing.stdout.split("\n").filter((line) => line !== "");
}

/**
 * Runs the built repset command once under this Node, without `REPSET_CALLS_PER_SAMPLE` in its
 * environment, so each repset child calibrates its own count.
 *
 * The run does not block the event loop, so a signal is heard while it is in flight.
 *
 * @param args - The arguments after `dist/cli.js`.
 * @returns How the run ended and what it printed to each stream, once it has ended.
 * @throws Error when the command cannot start, or prints more than {@link MAX_OUTPUT_BYTES} and is
 *   stopped.
 */
async function runBuiltRepset(args: readonly string[]): Promise<CommandRun> {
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
  const ended = await runEndOf("repset", child);
  if (bytes > MAX_OUTPUT_BYTES) {
    throw new Error(`repset printed more than ${String(MAX_OUTPUT_BYTES)} bytes and was stopped`);
  }
  return {
    ...ended,
    stdout: Buffer.concat(stdout).toString(),
    stderr: Buffer.concat(stderr).toString(),
  };
}

/* istanbul ignore if -- @preserve Only a spawned process runs this block, where coverage
   cannot see it. tests/scripts/design-run.test.ts runs this script that way. */
if (import.meta.main) {
  process.exitCode = await runSeries(process.argv.slice(2), {
    runRepset: runBuiltRepset,
    startWorkers,
    print: CONSOLE_OUTPUT.line,
    printError: CONSOLE_OUTPUT.error,
  });
}
