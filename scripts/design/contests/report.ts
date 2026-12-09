/**
 * The reading of repset reports that the contest analysis scripts share: each contender's process
 * medians per repetition, the per-repetition log ratios the contest judges, the windows of the
 * default repetition count those ratios are read in, how the scripts print an estimate, and how
 * each script's command line reads its reports, its floor factors and its table.
 */
import {
  fewestRepetitions,
  gapOf,
  hodgesLehmann,
  isTimed,
  logRatios as judgedLogRatios,
  signedRankInterval,
  signedRankP,
  type TimedResult,
} from "../../../src/judge.js";
import type { CaseMeasurement, Contest, Report } from "../../../src/report.js";
import { medianOf } from "../../../src/run.js";
import { ALPHA, repetitionsOf } from "../../../src/schedule.js";
import { readReport } from "../../read-report.js";
import { CONSOLE_OUTPUT, runCommand } from "./command.js";

/**
 * The fewest repetitions a window can hold for an interval at level `1 − ALPHA` to exist, and the
 * fewest nonzero log ratios that let a window pass: the smallest `n` with `2 · 2^-n ≤ ALPHA`.
 */
export const MIN_WINDOW = fewestRepetitions(1);

/** The repetitions repset runs for a two-contender contest that measures time and sets no count. */
export const DEFAULT_WINDOW = repetitionsOf(2, { measure: ["time"] });

/** What a table prints where a statistic has no value. */
export const NOT_AVAILABLE = "n/a";

/** The median of `values` with `digits` decimals, or {@link NOT_AVAILABLE} when there is none. */
export function medianText(values: readonly number[], digits: number): string {
  return values.length === 0 ? NOT_AVAILABLE : medianOf(values).toFixed(digits);
}

/** The timer resolutions per call a window's gap is held to when `--floor-factors` is not given. */
export const DEFAULT_FLOOR_FACTORS = "1,1.25,1.5,2";

/** One window of a contest's log ratios, read as a contest of its own would be. */
export interface Window {
  readonly estimate: number;
  /** Half the width of its 95 % interval, in log ratio. */
  readonly halfWidth: number;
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
  /** The timer resolutions per call a passing window's gap must exceed, one count per factor. */
  readonly floorFactors: readonly number[];
  /** The one table to print; `undefined` prints them all. */
  readonly table?: string | undefined;
}

/** A contest's name on its runtime, as the analysis scripts name its cell. */
export function cellName(contest: Contest): string {
  return `${contest.runtime.name} ${contest.name}`;
}

/** A contender's process that ran in a repetition and timed its case. */
interface TimedProcess extends CaseMeasurement {
  readonly repetition: number;
  readonly time: NonNullable<CaseMeasurement["time"]>;
}

/** Whether `measurement` is a contender's process that timed its case. */
function isTimedProcess(measurement: CaseMeasurement): measurement is TimedProcess {
  return measurement.repetition !== null && measurement.time !== null;
}

/**
 * Selects the contenders a contest can judge: those that ran ok and timed every measurement.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @returns The contest's results on its runtime that ran ok and timed every measurement, in run
 *   order.
 */
export function timedContenders(report: Report, contest: Contest): TimedResult[] {
  return report.results.filter(
    (result): result is TimedResult =>
      result.status === "ok" &&
      isTimed(result) &&
      result.name === contest.name &&
      result.contender !== null &&
      result.runtime.name === contest.runtime.name,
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
 * Reads the per-repetition `ln(median_b / median_a)` of two contenders' process medians, as the
 * contest judges them.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @param a - The case id of the denominator's contender.
 * @param b - The case id of the numerator's contender.
 * @returns The log ratios, one per repetition in repetition order, or `null` when either
 *   contender failed, was not timed or is absent.
 * @throws RangeError When one contender timed a repetition the other did not; the message names
 *   both contenders and the repetitions each ran alone.
 */
export function logRatios(report: Report, contest: Contest, a: string, b: string): number[] | null {
  const denominator = timedContender(report, contest, a);
  const numerator = timedContender(report, contest, b);
  if (denominator === undefined || numerator === undefined) return null;
  return judgedLogRatios(denominator, numerator);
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
  const first = new Map<number, number>();
  const second = new Map<number, number>();
  for (const result of timedContenders(report, contest)) {
    for (const measurement of result.measurements) {
      if (!isTimedProcess(measurement)) continue;
      const order = measurement.orderInRepetition;
      if (order === 1) first.set(measurement.repetition, measurement.time.stats.median);
      if (order === 2) second.set(measurement.repetition, measurement.time.stats.median);
    }
  }
  const ratios: number[] = [];
  for (const [repetition, atFirst] of [...first].toSorted(([x], [y]) => x - y)) {
    const atSecond = second.get(repetition);
    if (atSecond !== undefined) ratios.push(Math.log(atSecond / atFirst));
  }
  return ratios;
}

/** The disjoint windows of `window` ratios, from the first, the remainder dropped. */
function windowsOf(ratios: readonly number[], window: number): number[][] {
  const windows: number[][] = [];
  for (let start = 0; start + window <= ratios.length; start += window) {
    windows.push(ratios.slice(start, start + window));
  }
  return windows;
}

/**
 * Reads the disjoint windows of log ratios, each as a contest of its own would be.
 *
 * @param ratios - The per-repetition log ratios, in repetition order.
 * @param window - The repetitions in one window; the ratios left over after the last full window
 *   are dropped.
 * @returns Each window's estimate, 95 % half-width, and whether it can pass and passes `p ≤ ALPHA`.
 * @throws RangeError When `window` is too few for an interval at 95 %.
 */
export function readWindows(ratios: readonly number[], window: number): Window[] {
  return windowsOf(ratios, window).map((slice) => {
    const [low, high] = signedRankInterval(slice, 1 - ALPHA);
    return {
      estimate: hodgesLehmann(slice),
      halfWidth: (high - low) / 2,
      passable: slice.filter((ratio) => ratio !== 0).length >= MIN_WINDOW,
      passing: signedRankP(slice) <= ALPHA,
    };
  });
}

/** Whether a window passes and its gap exceeds `factor` timer resolutions per call. */
export function clearsFloor(window: Window, factor: number, resolution: number): boolean {
  return window.passing && gapOf(window.estimate) > factor * resolution;
}

/**
 * Reads `--floor-factors`.
 *
 * @param text - The comma-separated factors.
 * @returns The factors, in the order given.
 * @throws Error naming `text` when a factor is not a number above 0.
 */
function floorFactorsOption(text: string): number[] {
  const factors = text.split(",").map((part) => (part.trim() === "" ? Number.NaN : Number(part)));
  if (factors.some((factor) => !Number.isFinite(factor) || factor <= 0)) {
    throw new Error(`--floor-factors needs numbers above 0, separated by commas, got ${text}`);
  }
  return factors;
}

/**
 * Reads `--table`.
 *
 * @param text - The name given.
 * @param names - The script's table names.
 * @returns The name, as one of `names`.
 * @throws RangeError listing `names` when `text` is none of them.
 */
function tableOption<Name extends string>(text: string, names: readonly Name[]): Name {
  const found = names.find((name) => name === text);
  if (found === undefined) {
    throw new RangeError(`--table names one of ${names.join(", ")}, got ${text}`);
  }
  return found;
}

/**
 * Reads the options every analysis script's command line holds.
 *
 * @param tables - The script's table names.
 * @param values - `--floor-factors` and `--table` as given, and the positional arguments.
 * @returns The report paths, the floor factors and the table.
 * @throws Error naming `--floor-factors`' text when a factor is not a number above 0, or saying no
 *   report is named when there is no path.
 * @throws RangeError listing `tables` when `--table` names none of them.
 */
export function analysisOptions(
  tables: readonly string[],
  values: {
    readonly floorFactors: string;
    readonly table: string | undefined;
    readonly paths: readonly string[];
  },
): AnalysisOptions {
  const floorFactors = floorFactorsOption(values.floorFactors);
  if (values.table !== undefined) tableOption(values.table, tables);
  if (values.paths.length === 0) throw new Error("no report named");
  return { paths: values.paths, floorFactors, table: values.table };
}

/**
 * Selects the tables to print.
 *
 * @param names - The script's table names.
 * @param table - The one table asked for, `undefined` for all of them.
 * @returns `names`, or the one name asked for.
 * @throws RangeError listing `names` when `table` is none of them.
 */
export function tableNames<Name extends string>(
  names: readonly Name[],
  table: string | undefined,
): readonly Name[] {
  return table === undefined ? names : [tableOption(table, names)];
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
 * Prints a fraction as a signed percentage to two decimals.
 *
 * @param fraction - The fraction, as 0.05 for 5 %.
 * @returns The percentage, `+` before zero or more and `-` before less.
 */
export function signedPercent(fraction: number): string {
  return `${fraction >= 0 ? "+" : ""}${percentOf(fraction, 2)}`;
}

/**
 * Prints a fraction as a percentage.
 *
 * @param fraction - The fraction, as 0.05 for 5 %.
 * @param digits - The decimals to print.
 * @returns The percentage, with a sign only when the fraction is negative.
 */
export function percentOf(fraction: number, digits: number): string {
  return `${(fraction * 100).toFixed(digits)} %`;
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
    ` (${percentOf(level, 2)}), p ${signedRankP(ratios).toPrecision(3)}, n ${ratios.length}`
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
 * @param parse - Turns the arguments after the script's path into the options, throwing an error
 *   that says what is wrong when they are not valid.
 * @param analyze - Turns the reports, in the arguments' order, into the lines to print, throwing an
 *   error that says what is wrong when it rejects them.
 * @returns 0 once printed, or 2 after printing to stderr what is wrong with the arguments and the
 *   usage, the error naming a file that is not a readable repset report or is an interrupted run's,
 *   or why `analyze` rejected the reports.
 */
export function runAnalysis<Options extends AnalysisOptions>(
  script: string,
  usage: string,
  parse: (args: readonly string[]) => Options,
  analyze: (reports: readonly ReadReport[], options: Options) => readonly string[],
): 0 | 2 {
  return runCommand(
    {
      name: script,
      usage,
      parse,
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
