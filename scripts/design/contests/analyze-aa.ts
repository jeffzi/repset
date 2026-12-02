/**
 * Reads A/A contest reports, whose contests pit two copies `a` and `b` of one function against each
 * other, and prints per contest and runtime: the exact interval of the per-repetition log ratio at
 * the joint level over every cell, the null spread across windows of the default repetition count,
 * the timer's floor, the contest's verdict, and the position effect read off `orderInRepetition`.
 *
 *   node --import tsx scripts/design/contests/analyze-aa.ts [--cells <n>] [--window <n>] <report.json>...
 *
 * `--cells` is the joint family's size (default: the report's own contests, one per body and
 * runtime); `--window` is the default repetition count of a two-contender contest (default 7).
 */
import { parseArgs } from "node:util";

import { hodgesLehmann, signedRankInterval, signedRankP } from "../../../src/judge.js";
import type { Contest, ContestPair, Report } from "../../../src/report.js";
import { property } from "../../../src/utils.js";
import {
  estimateLine,
  logRatios,
  percent,
  positionRatios,
  type ReadReport,
  runAnalysis,
  standardDeviation,
  timedContender,
  timedContenders,
} from "./report.js";

const ALPHA = 0.05;

/** A pair is tied on the timer when its gap is at most this many timer resolutions per call. */
const RESOLUTIONS = 1.25;

const USAGE = "usage: analyze-aa.ts [--cells <n>] [--window <n>] <report.json>...";

/** The analysis's command-line arguments. */
interface AaOptions {
  readonly paths: readonly string[];
  /**
   * The joint family's size, which sets the intervals' level `1 − ALPHA / cells`; `undefined` takes
   * each report's number of contests.
   */
  readonly cells?: number;
  /** The repetitions in one window of the null spread. */
  readonly window: number;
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
 * Counts the disjoint windows of log ratios, each read as a contest of its own would be.
 *
 * @param ratios - The per-repetition log ratios, in repetition order.
 * @param window - The repetitions in one window; the ratios left over after the last full window
 *   are dropped.
 * @returns How many windows there are, and how many of them reach `p ≤ 0.05`.
 */
export function nullWindows(
  ratios: readonly number[],
  window: number,
): { readonly windows: number; readonly reaching: number } {
  const windows = windowsOf(ratios, window);
  const reaching = windows.filter((slice) => signedRankP(slice) <= ALPHA).length;
  return { windows: windows.length, reaching };
}

/**
 * Reads the timer's floor of a contest from its contenders' processes.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @returns `resolution`, the largest timer resolution per call among the timed contenders'
 *   processes over the smallest of their medians, and `floor`, 1.25 times it: the largest gap the
 *   contest ties on the timer.
 * @throws RangeError When the contest has no timed contender.
 */
export function timerFloor(
  report: Report,
  contest: Contest,
): { readonly resolution: number; readonly floor: number } {
  const contenders = timedContenders(report, contest);
  if (contenders.length === 0) {
    throw new RangeError(`${contest.runtime.name} ${contest.name} has no timed contender`);
  }
  const perCall = Math.max(
    ...contenders.flatMap((result) =>
      result.measurements.flatMap(({ time }) =>
        time === null ? [] : [time.sampling.timerResolutionNs / time.sampling.callsPerSample],
      ),
    ),
  );
  const resolution = perCall / Math.min(...contenders.map((result) => result.time.median));
  return { resolution, floor: RESOLUTIONS * resolution };
}

/** The estimates, 95 % intervals and p values of disjoint windows of `window` repetitions. */
function windowSummary(ratios: readonly number[], window: number): string {
  const windows = windowsOf(ratios, window);
  const estimates = windows.map((slice) => hodgesLehmann(slice));
  const widths = windows
    .map((slice) => {
      const [low, high] = signedRankInterval(slice, 1 - ALPHA);
      return (high - low) / 2;
    })
    .toSorted((x, y) => x - y);
  const sorted = estimates.toSorted((x, y) => x - y);
  const middle = widths[Math.floor(widths.length / 2)] ?? Number.NaN;
  const { reaching } = nullWindows(ratios, window);
  return [
    `${estimates.length} windows of ${window}`,
    `estimate ${percent(sorted[0] ?? Number.NaN)} to ${percent(sorted.at(-1) ?? Number.NaN)}`,
    `sd ${(standardDeviation(estimates) * 100).toFixed(2)} %`,
    `median 95 % half-width ${(middle * 100).toFixed(2)} %`,
    `p ≤ ${ALPHA} in ${reaching}/${estimates.length}`,
  ].join(", ");
}

/**
 * The command's verdict on one pair, with why it is tied when the pair says, and for a tie on the
 * timer the gap the floor held, measured as the judge does: `max(ratio, 1 / ratio) − 1`.
 */
function verdictOf(pair: ContestPair, floor: number): string {
  const verdict = `${pair.faster ?? "tie"} (p ${pair.p.toPrecision(3)})`;
  // A report converted from the repetition-less format carries no `tie`.
  const tie = property(pair, "tie");
  if (tie === "repetitions") return `${verdict} on repetitions`;
  if (tie !== "timer") return verdict;
  const gap = Math.exp(Math.abs(Math.log(pair.ratio))) - 1;
  return (
    `${verdict} on timer, gap ${(gap * 100).toFixed(3)} % within the floor` +
    ` ${(floor * 100).toFixed(3)} %`
  );
}

/** The lines of one A/A contest, or one line saying a contender failed. */
function contestLines(report: Report, contest: Contest, level: number, window: number): string[] {
  const runtime = contest.runtime.name;
  const a = timedContender(report, contest, `${contest.name}/a`);
  const ratios = logRatios(report, contest, `${contest.name}/a`, `${contest.name}/b`);
  if (a === undefined || ratios === null) return [`${runtime} ${contest.name}: a contender failed`];
  const [low, high] = signedRankInterval(ratios, level);
  const position = positionRatios(report, contest);
  const { resolution, floor } = timerFloor(report, contest);
  const verdict = contest.pairs.map((pair) => verdictOf(pair, floor));
  const medians = timedContenders(report, contest).flatMap((result) =>
    result.measurements.flatMap(({ time }) => (time === null ? [] : [time.stats.median])),
  );
  return [
    `${runtime} ${contest.name} (${ratios.length} repetitions, median a ${a.time.median} ns)`,
    `  b/a: ${estimateLine(ratios, level)} — ${low <= 0 && high >= 0 ? "includes" : "EXCLUDES"} 0` +
      `; per-repetition sd ${(standardDeviation(ratios) * 100).toFixed(2)} %` +
      `; command's verdict ${verdict.join(", ")}`,
    `  null spread: ${windowSummary(ratios, window)}`,
    `  quantization: ${ratios.filter((ratio) => ratio === 0).length} repetitions of equal medians,` +
      ` ${new Set(medians).size} distinct medians of ${medians.length}, resolution per call` +
      ` ${(resolution * 100).toFixed(3)} % of the median, tie threshold` +
      ` ${(floor * 100).toFixed(3)} %`,
    `  second/first: ${estimateLine(position, level)}; second slower in` +
      ` ${position.filter((ratio) => ratio > 0).length}/${position.length}`,
  ];
}

/**
 * Analyzes A/A contest reports.
 *
 * @param reports - The reports, each with the path it was read from.
 * @param options - The joint family's size and the null spread's window.
 * @returns Per report, its header lines, then each contest's lines.
 * @throws RangeError When a contest's repetitions are too few for an interval at its level.
 */
export function analyzeAa(reports: readonly ReadReport[], options: AaOptions): string[] {
  return reports.flatMap(({ path, report }) => {
    const cells = options.cells ?? report.contests.length;
    const level = 1 - ALPHA / cells;
    return [
      `# ${path}: seed ${String(report.options.seed)}, joint level 1 − ${ALPHA}/${cells}`,
      `# failed results: ${report.results.filter((result) => result.status === "failed").length}`,
      ...report.contests.flatMap((contest) => contestLines(report, contest, level, options.window)),
    ];
  });
}

/** A positive integer read from `text`, or `undefined` when it is not one. */
function positiveInteger(text: string): number | undefined {
  const value = Number(text);
  return /^\d+$/u.test(text) && value > 0 ? value : undefined;
}

/**
 * Parses the command's arguments.
 *
 * @param args - The arguments after the script's path.
 * @returns The options, or `undefined` when an option is unknown or not a positive integer, or no
 *   report is named.
 */
function parseAaArgs(args: readonly string[]): AaOptions | undefined {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        cells: { type: "string" },
        window: { type: "string", default: "7" },
      },
    });
  } catch {
    return undefined;
  }
  const { cells: cellsText } = parsed.values;
  const cells = cellsText === undefined ? undefined : positiveInteger(cellsText);
  const window = positiveInteger(parsed.values.window);
  if (
    (cellsText !== undefined && cells === undefined) ||
    window === undefined ||
    parsed.positionals.length === 0
  ) {
    return undefined;
  }
  return cells === undefined
    ? { paths: parsed.positionals, window }
    : { paths: parsed.positionals, cells, window };
}

if (import.meta.main) {
  process.exitCode = runAnalysis(
    "analyze-aa",
    USAGE,
    parseAaArgs(process.argv.slice(2)),
    analyzeAa,
  );
}
