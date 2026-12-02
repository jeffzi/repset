/**
 * Reads A/A contest reports, whose contests pit two copies `a` and `b` of one function against each
 * other, and prints per contest and runtime: the exact interval of the per-repetition log ratio at
 * the joint level over every cell, the null spread across windows of the default repetition count,
 * the timer's floor, the contest's verdict, and the position effect read off `orderInRepetition`.
 *
 *   node --import tsx scripts/design/contests/analyze-aa.ts [--cells <n>] [--window <n>] <report.json>...
 *
 * `--cells` is the joint family's size (default: the report's own contests, one per body and
 * runtime); `--window` is the repetitions in one window of the null spread (default: the count
 * repset runs for a two-contender contest that measures time and sets no count).
 */
import { parseArgs } from "node:util";

import {
  fewestRepetitions,
  gapOf,
  hodgesLehmann,
  resolutionPerCall,
  signedRankInterval,
  signedRankP,
  timerFloor as judgedFloor,
  type TimedResult,
} from "../../../src/judge.js";
import type { Contest, ContestPair, Report } from "../../../src/report.js";
import { medianOf } from "../../../src/run.js";
import { ALPHA, repetitionsOf } from "../../../src/schedule.js";
import { countOption } from "./command.js";
import {
  estimateLine,
  logRatios,
  percent,
  percentOf,
  positionRatios,
  type ReadReport,
  runAnalysis,
  standardDeviation,
  timedContender,
  timedContenders,
} from "./report.js";

/**
 * The fewest repetitions a window can hold for an interval at level `1 − ALPHA` to exist: the
 * smallest `n` with `2 · 2^-n ≤ ALPHA`.
 */
const MIN_WINDOW = fewestRepetitions(1);

/** The repetitions repset runs for a two-contender contest that measures time and sets no count. */
const DEFAULT_WINDOW = repetitionsOf(2, { measure: ["time"] });

const USAGE = "usage: analyze-aa.ts [--cells <n>] [--window <n>] <report.json>...";

interface AaOptions {
  /** The report files to read. */
  readonly paths: readonly string[];
  /**
   * The joint family's size, which sets the intervals' level `1 − ALPHA / cells`; `undefined` takes
   * each report's number of contests.
   */
  readonly cells?: number | undefined;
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

/** How many of `windows` reach `p ≤ ALPHA`. */
function reachingOf(windows: readonly (readonly number[])[]): number {
  return windows.filter((slice) => signedRankP(slice) <= ALPHA).length;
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
  return { windows: windows.length, reaching: reachingOf(windows) };
}

/**
 * Reads the timer's floor of a two-contender contest, as the judge reads it for its pair.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @param ids - The ids of the pair's contenders `a` and `b`.
 * @returns `resolution`, the pair's timer resolution per call as a fraction of its time, and
 *   `floor`, the largest gap the contest ties on the timer.
 * @throws RangeError When `a` or `b` is not a timed contender of the contest.
 */
export function timerFloor(
  report: Report,
  contest: Contest,
  ids: { readonly a: string; readonly b: string },
): { readonly resolution: number; readonly floor: number } {
  const contender = (key: "a" | "b"): TimedResult => {
    const id = ids[key];
    const result = timedContender(report, contest, id);
    if (result === undefined) {
      throw new RangeError(`${contest.runtime.name} ${contest.name} has no timed contender ${id}`);
    }
    return result;
  };
  const a = contender("a");
  const b = contender("b");
  return { resolution: resolutionPerCall(a, b), floor: judgedFloor(a, b) };
}

/** The estimates, 95 % intervals and p values of disjoint windows of `window` repetitions. */
function windowSummary(ratios: readonly number[], window: number): string {
  const windows = windowsOf(ratios, window);
  const estimates = windows.map((slice) => hodgesLehmann(slice));
  const widths = windows.map((slice) => {
    const [low, high] = signedRankInterval(slice, 1 - ALPHA);
    return (high - low) / 2;
  });
  const sorted = estimates.toSorted((x, y) => x - y);
  const middle = widths.length === 0 ? Number.NaN : medianOf(widths);
  const reaching = reachingOf(windows);
  return [
    `${estimates.length} windows of ${window}`,
    `estimate ${percent(sorted[0] ?? Number.NaN)} to ${percent(sorted.at(-1) ?? Number.NaN)}`,
    `sd ${percentOf(standardDeviation(estimates), 2)}`,
    `median ${percentOf(1 - ALPHA, 0)} half-width ${percentOf(middle, 2)}`,
    `p ≤ ${ALPHA} in ${reaching}/${estimates.length}`,
  ].join(", ");
}

/**
 * Words the command's verdict on one pair.
 *
 * @param pair - The contest's pair.
 * @param floor - The largest gap, as a fraction, that the contest ties on the timer.
 * @returns The verdict, with why it is tied when the pair says, and for a tie on the timer the gap
 *   the floor held, measured as the judge does: `max(ratio, 1 / ratio) − 1`.
 */
function verdictOf(pair: ContestPair, floor: number): string {
  const verdict = `${pair.faster ?? "tie"} (p ${pair.p.toPrecision(3)})`;
  if (pair.tie === "repetitions") return `${verdict} on repetitions`;
  if (pair.tie !== "timer") return verdict;
  const gap = gapOf(Math.log(pair.ratio));
  return `${verdict} on timer, gap ${percentOf(gap, 3)} within the floor ${percentOf(floor, 3)}`;
}

/**
 * The ids of a two-contender contest's `a` and `b`, in id order: the bench files name their
 * contenders so that order puts the baseline first (`a` before `b`, `base` before `slow`). The judge's
 * own pair is no guide: it puts first the contender that ranks or reads faster.
 *
 * @param contest - The contest, on one runtime.
 * @returns The ids of `a` and `b`, in id order.
 * @throws RangeError naming the contest and its contender count when it does not have exactly two
 *   contenders.
 */
function pairIds(contest: Contest): { readonly a: string; readonly b: string } {
  const ids = contest.contenders.map(({ id }) => id).toSorted();
  const [a, b] = ids;
  if (a === undefined || b === undefined || ids.length > 2) {
    throw new RangeError(
      `${contest.runtime.name} ${contest.name} has ${ids.length} contenders, not the two of an A/A contest`,
    );
  }
  return { a, b };
}

/**
 * The lines of one two-contender contest, or one line saying a contender failed.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @param level - The intervals' level.
 * @param window - The repetitions in one window of the null spread.
 * @returns The contest's lines.
 * @throws RangeError When the contest does not have exactly two contenders, its repetitions are too
 *   few for an interval at `level`, or its two contenders ran different repetitions.
 */
function contestLines(report: Report, contest: Contest, level: number, window: number): string[] {
  const runtime = contest.runtime.name;
  const ids = pairIds(contest);
  const a = timedContender(report, contest, ids.a);
  const ratios = logRatios(report, contest, ids.a, ids.b);
  if (a === undefined || ratios === null) {
    return [`${runtime} ${contest.name}: a contender failed`];
  }
  const [low, high] = signedRankInterval(ratios, level);
  const includesZero = low <= 0 && high >= 0;
  const position = positionRatios(report, contest);
  const { resolution, floor } = timerFloor(report, contest, ids);
  const verdict = contest.pairs.map((pair) => verdictOf(pair, floor));
  const medians = timedContenders(report, contest).flatMap((result) =>
    result.measurements.map(({ time }) => time.stats.median),
  );
  return [
    `${runtime} ${contest.name} (${ratios.length} repetitions, median a ${a.time.median} ns)`,
    `  b/a: ${estimateLine(ratios, level)} — ${includesZero ? "includes" : "EXCLUDES"} 0` +
      `; per-repetition sd ${percentOf(standardDeviation(ratios), 2)}` +
      `; command's verdict ${verdict.join(", ")}`,
    `  null spread: ${windowSummary(ratios, window)}`,
    `  quantization: ${ratios.filter((ratio) => ratio === 0).length} repetitions of equal medians,` +
      ` ${new Set(medians).size} distinct medians of ${medians.length}, resolution per call` +
      ` ${percentOf(resolution, 3)} of the median, tie threshold` +
      ` ${percentOf(floor, 3)}`,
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
 * @throws RangeError When a contest does not have exactly two contenders, its repetitions are too
 *   few for an interval at its level, or its two contenders ran different repetitions.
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

/**
 * Parses the command's arguments.
 *
 * @param args - The arguments after the script's path.
 * @returns The options.
 * @throws TypeError From `parseArgs` on an unknown option or an option without its value.
 * @throws Error saying what is wrong when `--cells` or `--window` is not a whole number of 1 or
 *   more, the window is too short for an interval at level `1 − ALPHA`, or no report is named.
 */
function parseAaArgs(args: readonly string[]): AaOptions {
  const parsed = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      cells: { type: "string" },
      window: { type: "string", default: String(DEFAULT_WINDOW) },
    },
  });
  const { cells: cellsText } = parsed.values;
  const cells = cellsText === undefined ? undefined : countOption("--cells", cellsText);
  const window = countOption("--window", parsed.values.window);
  if (window < MIN_WINDOW) {
    throw new Error(
      `--window needs ${MIN_WINDOW} or more for an interval at ${percentOf(1 - ALPHA, 0)}, ` +
        `got ${window}`,
    );
  }
  if (parsed.positionals.length === 0) throw new Error("no report named");
  return { paths: parsed.positionals, cells, window };
}

if (import.meta.main) {
  process.exitCode = runAnalysis("analyze-aa.ts", USAGE, parseAaArgs, analyzeAa);
}
