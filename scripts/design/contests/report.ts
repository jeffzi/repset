/**
 * The reading of repset reports that the contest analysis scripts share: each contender's process
 * medians per repetition, the per-repetition log ratios the contest judges, how the scripts print
 * an estimate, and how each script's command line reads its reports.
 */
import { hodgesLehmann, signedRankInterval, signedRankP } from "../../../src/judge.js";
import type {
  CaseMeasurement,
  Contest,
  HeadlineTime,
  MeasuredResult,
  Report,
} from "../../../src/report.js";
import { listed, thrownMessage } from "../../../src/utils.js";
import { readReport } from "../../read-report.js";

/** A contender's result that was measured and timed. */
export interface TimedContender extends MeasuredResult {
  readonly time: HeadlineTime;
}

/** A report, with the path it was read from. */
export interface ReadReport {
  readonly path: string;
  readonly report: Report;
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
 * Lists the timed contenders of a contest.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @returns The contest's results on its runtime that were measured and timed, in run order.
 */
export function timedContenders(report: Report, contest: Contest): TimedContender[] {
  return report.results.filter(
    (result): result is TimedContender =>
      result.status === "ok" &&
      result.time !== null &&
      result.name === contest.name &&
      result.contender !== null &&
      result.runtime.name === contest.runtime.name,
  );
}

/**
 * Finds one timed contender of a contest.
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
): TimedContender | undefined {
  return timedContenders(report, contest).find((result) => result.id === id);
}

function mediansByRepetition(result: TimedContender): Map<number, number> {
  const medians = new Map<number, number>();
  for (const measurement of result.measurements) {
    if (isTimedProcess(measurement)) {
      medians.set(measurement.repetition, measurement.time.stats.median);
    }
  }
  return medians;
}

/** The `ln(numerator / denominator)` of each repetition both maps hold, in repetition order. */
function logRatiosByRepetition(
  denominators: ReadonlyMap<number, number>,
  numerators: ReadonlyMap<number, number>,
): number[] {
  const ratios: number[] = [];
  for (const [repetition, denominator] of [...denominators].toSorted(([x], [y]) => x - y)) {
    const numerator = numerators.get(repetition);
    if (numerator !== undefined) ratios.push(Math.log(numerator / denominator));
  }
  return ratios;
}

/** The repetitions of `ran` that `other` lacks, ascending. */
function repetitionsAlone(
  ran: ReadonlyMap<number, number>,
  other: ReadonlyMap<number, number>,
): number[] {
  return [...ran.keys()].filter((repetition) => !other.has(repetition)).toSorted((x, y) => x - y);
}

/**
 * Reads the per-repetition `ln(median_b / median_a)` of two contenders' process medians.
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
  const denominators = mediansByRepetition(denominator);
  const numerators = mediansByRepetition(numerator);
  const onlyA = repetitionsAlone(denominators, numerators);
  const onlyB = repetitionsAlone(numerators, denominators);
  if (onlyA.length > 0 || onlyB.length > 0) {
    throw new RangeError(
      `${a} and ${b} ran different repetitions: ${a} alone ran ${listed(onlyA)}; ` +
        `${b} alone ran ${listed(onlyB)}`,
    );
  }
  return logRatiosByRepetition(denominators, numerators);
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
  return logRatiosByRepetition(first, second);
}

/**
 * Prints a log ratio as a signed percentage, `exp(x) − 1`, to two decimals.
 *
 * @param logRatio - The natural log of a ratio.
 * @returns The percentage, with its sign.
 */
export function percent(logRatio: number): string {
  const value = (Math.exp(logRatio) - 1) * 100;
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)} %`;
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
    ` (${(level * 100).toFixed(2)} %), p ${signedRankP(ratios).toPrecision(3)}, n ${ratios.length}`
  );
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
 *   usage, the error naming a file that is not a readable repset report, or why `analyze` rejected
 *   the reports.
 */
export function runAnalysis<Options extends { readonly paths: readonly string[] }>(
  script: string,
  usage: string,
  parse: (args: readonly string[]) => Options,
  analyze: (reports: readonly ReadReport[], options: Options) => readonly string[],
): 0 | 2 {
  let options: Options;
  try {
    options = parse(process.argv.slice(2));
  } catch (error) {
    console.error(`${script}: ${thrownMessage(error)}\n${usage}`);
    return 2;
  }
  let reports: ReadReport[];
  try {
    reports = options.paths.map((path) => ({ path, report: readReport(script, path) }));
  } catch (error) {
    console.error(thrownMessage(error));
    return 2;
  }
  let lines: readonly string[];
  try {
    lines = analyze(reports, options);
  } catch (error) {
    console.error(`${script}: ${thrownMessage(error)}`);
    return 2;
  }
  for (const line of lines) console.log(line);
  return 0;
}
