/**
 * The reading of repset reports that the contest analysis scripts share: each contender's process
 * medians per repetition, the per-repetition log ratios the contest judges, the windows of the
 * default repetition count those ratios are read in, the interval of a comparison among several, how
 * the scripts print an estimate, and how each script's command line reads its reports and its table.
 */
import { parseArgs } from "node:util";

import {
  ALPHA,
  fewestRepetitions,
  gapOf,
  hodgesLehmann,
  isTimed,
  signedRankInterval,
  signedRankP,
  type TimedResult,
} from "../../../src/judge.js";
import type { Contest, Report, ResultRuntime } from "../../../src/report.js";
import { medianOf } from "../../../src/run.js";
import { repetitionsOf } from "../../../src/schedule.js";
import { percentOf, signedPercent } from "../../percent.js";
import { readReport } from "../../read-report.js";
import { choiceOption, CONSOLE_OUTPUT, runCommand } from "./command.js";

/**
 * The fewest nonzero log ratios that let a window pass: the smallest `n` with `2 · 2^-n ≤ ALPHA`.
 */
const MIN_WINDOW = fewestRepetitions(1);

/** The repetitions repset runs for a two-contender contest that measures time and sets no count. */
const WINDOW = repetitionsOf(2, { measure: ["time"] });

/** What a table prints where a statistic has no value. */
export const NOT_AVAILABLE = "n/a";

/** The median of `values` with `digits` decimals, or {@link NOT_AVAILABLE} when there is none. */
export function medianText(values: readonly number[], digits: number): string {
  return values.length === 0 ? NOT_AVAILABLE : medianOf(values).toFixed(digits);
}

/** The timer resolutions per call a window's gap is held to; 1.25 is the judge's own floor. */
export const FLOOR_FACTORS: readonly number[] = [1, 1.25, 1.5, 2];

/** One window of a contest's log ratios, read as a contest of its own would be. */
export interface Window {
  readonly estimate: number;
  /** Whether it holds enough nonzero log ratios to reach `p ≤ ALPHA` at all. */
  readonly passable: boolean;
  readonly passing: boolean;
}

/** A report, with the path it was read from. */
export interface ReadReport {
  readonly path: string;
  readonly report: Report;
}

/** The options every analysis script's command line holds. */
export interface AnalysisOptions {
  /** The report files to read. */
  readonly paths: readonly string[];
  /** The one table to print; `undefined` prints them all. */
  readonly table?: string | undefined;
}

/** A runtime as any report set holds it: the oldest sets have no `entry`. */
type ReadRuntime = Pick<ResultRuntime, "name"> & Partial<Pick<ResultRuntime, "entry">>;

/**
 * Names the runtime entry a result or a contest ran on, which tells apart two builds of one runtime,
 * such as `chromium` and `chromium@150`.
 *
 * @param runtime - The runtime of a result or a contest.
 * @returns The entry, or the runtime's name in a report written before runtimes had an entry.
 */
export function runtimeEntryOf(runtime: ReadRuntime): string {
  return runtime.entry ?? runtime.name;
}

/** A contest's name on its runtime entry, as the analysis scripts name its cell. */
export function cellName(contest: Contest): string {
  return `${runtimeEntryOf(contest.runtime)} ${contest.name}`;
}

/**
 * Selects the contenders a contest can judge: those that ran ok and timed every measurement.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime entry.
 * @returns The contest's results on its runtime entry that ran ok and timed every measurement, in
 *   run order.
 */
export function timedContenders(report: Report, contest: Contest): TimedResult[] {
  const entry = runtimeEntryOf(contest.runtime);
  return report.results.filter(
    (result): result is TimedResult =>
      result.status === "ok" &&
      isTimed(result) &&
      result.name === contest.name &&
      result.contender !== null &&
      runtimeEntryOf(result.runtime) === entry,
  );
}

/**
 * Selects one contender the contest can judge, by case id.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @param id - The contender's case id.
 * @returns The contender's result, or `undefined` when it failed, was not timed or is absent.
 */
export function timedContender(
  report: Report,
  contest: Contest,
  id: string,
): TimedResult | undefined {
  return timedContenders(report, contest).find((result) => result.id === id);
}

/**
 * Reads the per-repetition `ln(second / first)` of a contest: the median of the process that ran
 * second in a repetition over the median of the one that ran first, whichever contenders they are.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @returns The log ratios over the repetitions whose first two processes were both timed, in
 *   repetition order.
 */
export function positionRatios(report: Report, contest: Contest): number[] {
  const first = new Map<number | null, number>();
  const second = new Map<number | null, number>();
  for (const { measurements } of timedContenders(report, contest)) {
    for (const { repetition, orderInRepetition, time } of measurements) {
      if (orderInRepetition === 1) first.set(repetition, time.stats.median);
      if (orderInRepetition === 2) second.set(repetition, time.stats.median);
    }
  }
  const ratios: number[] = [];
  // Every process of a contest that formed ran in a numbered repetition, so `Number` changes none.
  for (const [repetition, atFirst] of [...first].toSorted(([x], [y]) => Number(x) - Number(y))) {
    const atSecond = second.get(repetition);
    if (atSecond !== undefined) ratios.push(Math.log(atSecond / atFirst));
  }
  return ratios;
}

/** The disjoint windows of {@link WINDOW} ratios, from the first, the remainder dropped. */
function windowsOf(ratios: readonly number[]): number[][] {
  const windows: number[][] = [];
  for (let start = 0; start + WINDOW <= ratios.length; start += WINDOW) {
    windows.push(ratios.slice(start, start + WINDOW));
  }
  return windows;
}

/**
 * Reads the disjoint windows of {@link WINDOW} log ratios, each as a contest of its own would be.
 *
 * @param ratios - The per-repetition log ratios, in repetition order; those left over after the
 *   last full window are dropped.
 * @returns Each window's estimate, and whether it can pass and passes `p ≤ ALPHA`.
 */
export function readWindows(ratios: readonly number[]): Window[] {
  return windowsOf(ratios).map((slice) => ({
    estimate: hodgesLehmann(slice),
    passable: slice.filter((ratio) => ratio !== 0).length >= MIN_WINDOW,
    passing: signedRankP(slice) <= ALPHA,
  }));
}

/** Whether a window passes and its gap exceeds `factor` timer resolutions per call. */
export function clearsFloor(window: Window, factor: number, resolution: number): boolean {
  return window.passing && gapOf(window.estimate) > factor * resolution;
}

/**
 * Parses an analysis script's command line: `[--table <name>] <report.json>...`.
 *
 * @param tables - The script's table names.
 * @param args - The arguments after the script's path.
 * @returns The report paths and the table.
 * @throws TypeError From `parseArgs` on an unknown option or an option without its value.
 * @throws Error saying no report is named when there is no path.
 * @throws Error listing `tables` when `--table` names none of them.
 */
export function analysisOptions(
  tables: readonly string[],
  args: readonly string[],
): AnalysisOptions {
  const parsed = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { table: { type: "string" } },
  });
  const { table } = parsed.values;
  if (table !== undefined) choiceOption("--table", table, tables);
  if (parsed.positionals.length === 0) throw new Error("no report named");
  return { paths: parsed.positionals, table };
}

/**
 * Selects the tables to print.
 *
 * @param names - The script's table names.
 * @param table - The one table asked for, `undefined` for all of them.
 * @returns `names`, or the one name asked for.
 * @throws Error listing `names` when `table` is none of them.
 */
export function tableNames<Name extends string>(
  names: readonly Name[],
  table: string | undefined,
): readonly Name[] {
  return table === undefined ? names : [choiceOption("--table", table, names)];
}

/**
 * Prints each table under its name, after a blank line.
 *
 * @param names - The tables to print, in order.
 * @param tables - Each table's lines, read when it is printed.
 * @returns The lines of every table in `names`.
 */
export function tableSections<Name extends string>(
  names: readonly Name[],
  tables: Readonly<Record<Name, () => string[]>>,
): string[] {
  return names.flatMap((name) => ["", `# ${name}`, ...tables[name]()]);
}

/**
 * Prints a log ratio as a signed percentage, `exp(x) − 1`, to two decimals.
 *
 * @param logRatio - The natural log of a ratio.
 * @returns The percentage, with its sign.
 */
export function percent(logRatio: number): string {
  return signedPercent(Math.exp(logRatio) - 1);
}

/**
 * Computes the sample standard deviation.
 *
 * @param values - Two values or more.
 * @returns The standard deviation.
 */
export function standardDeviation(values: readonly number[]): number {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  return Math.sqrt(squares / (values.length - 1));
}

/**
 * The exact signed-rank interval of the log ratios at the level `1 − ALPHA / pairCount`, as the
 * judge splits `ALPHA` over a contest's pairs.
 *
 * @param logRatios - The paired rounds' log ratios.
 * @param pairCount - How many comparisons share `ALPHA`.
 * @returns The interval, or `undefined` when the rounds are fewer than the judge's
 *   `fewestRepetitions` for that many pairs.
 */
export function intervalAt(
  logRatios: readonly number[],
  pairCount: number,
): readonly [number, number] | undefined {
  return logRatios.length >= fewestRepetitions(pairCount)
    ? signedRankInterval(logRatios, 1 - ALPHA / pairCount)
    : undefined;
}

/**
 * Prints the Hodges–Lehmann estimate of log ratios, its exact interval and p value, as one line.
 *
 * @param ratios - The log ratios.
 * @param level - The interval's level.
 * @returns The summary.
 * @throws RangeError When `ratios` is empty, or too few for an interval at `level`.
 */
export function estimateLine(ratios: readonly number[], level: number): string {
  const [low, high] = signedRankInterval(ratios, level);
  return (
    `${percent(hodgesLehmann(ratios))}, interval ${percent(low)} to ${percent(high)}` +
    ` (${percentOf(level, 2)}), p ${pText(signedRankP(ratios))}, n ${ratios.length}`
  );
}

/**
 * Reads the report of a run that ran every case.
 *
 * @param script - The script's name, which the error names.
 * @param path - The report file.
 * @returns The report.
 * @throws Error naming `path` when the file is not a readable repset report, or when the stop
 *   signal ended its run before every case ran.
 */
function completeReport(script: string, path: string): Report {
  const report = readReport(script, path);
  if (report.interrupted) {
    throw new Error(`${path} is the report of an interrupted run, which left cases out`);
  }
  return report;
}

/**
 * Runs one analysis script's command: parses the process's arguments, reads every report they
 * name, then prints the analysis line by line.
 *
 * @param script - The script's name, which every error printed to stderr starts with.
 * @param usage - The usage line, printed after the error when the arguments are not valid.
 * @param tables - The script's table names, one of which `--table` may name.
 * @param analyze - Turns the reports, in the arguments' order, into the lines to print, throwing an
 *   error that says what is wrong when it rejects them.
 * @returns 0 once printed, or 2 after printing to stderr what is wrong with the arguments and the
 *   usage, the error naming a file that is not a readable repset report or is an interrupted run's,
 *   or why `analyze` rejected the reports.
 */
export function runAnalysis(
  script: string,
  usage: string,
  tables: readonly string[],
  analyze: (reports: readonly ReadReport[], options: AnalysisOptions) => readonly string[],
): 0 | 2 {
  return runCommand(
    {
      name: script,
      usage,
      parse: (args) => analysisOptions(tables, args),
      work: (options) =>
        analyze(
          options.paths.map((path) => ({ path, report: completeReport(script, path) })),
          options,
        ),
    },
    process.argv.slice(2),
    CONSOLE_OUTPUT,
  );
}

/** A p to three significant digits, in exponent form under 0.001 to fit 8 characters. */
export function pText(p: number): string {
  return p >= 0.001 ? p.toPrecision(3) : p.toExponential(2);
}
