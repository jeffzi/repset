/**
 * Reads A/A contest reports, whose contests pit two copies `a` and `b` of one function against each
 * other, and prints six tables, one row per cell (a contest on one runtime) unless said otherwise:
 *
 * - `cells`: the exact interval of the per-repetition log ratio at the joint level over every cell,
 *   whether it includes 1×, and the contest's verdict.
 * - `timer`: the median of `a`, the repetitions of equal medians, how many process medians are
 *   distinct, the timer's resolution per call and floor, the gap the command's ratio stands for, and
 *   the processes that discarded their first timing attempt.
 * - `spread`: the per-repetition spread, then the null spread across windows of the default
 *   repetition count: the windows, those passing, the lowest and highest estimate, their spread
 *   and the median window's 95 % half-width.
 * - `windows`: per report and in total, the windows, those holding enough nonzero log ratios to pass
 *   at all, those passing, and the rate among the former.
 * - `floors`: per report and in total, the passing windows whose gap clears each factor's floor.
 * - `position`: the position effect read off `orderInRepetition`, per cell at the joint level, then
 *   pooled over each report's cells on one runtime, at `1 − 0.05` over the number of pooled rows.
 *
 *   node --import tsx scripts/design/contests/analyze-aa.ts [--cells <n>] [--window <n>]
 *     [--floor-factors <list>] [--table <name>] <report.json>...
 *
 * `--cells` is the joint family's size (default: the report's own contests, one per body and
 * runtime); `--window` is the repetitions in one window of the null spread (default: the count
 * repset runs for a two-contender contest that measures time and sets no count);
 * `--floor-factors` lists the timer resolutions per call a window's gap must exceed to count (default
 * `1,1.25,1.5,2`; at 1.25, the judge's own floor); `--table` prints that table alone.
 */
import { basename } from "node:path";
import { parseArgs } from "node:util";

import {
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
import { ALPHA } from "../../../src/schedule.js";
import { aligned } from "../../../src/utils.js";
import { countOption } from "./command.js";
import {
  analysisOptions,
  type AnalysisOptions,
  cellName,
  clearsFloor,
  DEFAULT_FLOOR_FACTORS,
  DEFAULT_WINDOW,
  logRatios,
  MIN_WINDOW,
  percent,
  percentOf,
  positionRatios,
  type ReadReport,
  readWindows,
  runAnalysis,
  standardDeviation,
  tableNames,
  tableSections,
  timedContender,
  timedContenders,
  type Window,
} from "./report.js";

const TABLES = ["cells", "timer", "spread", "windows", "floors", "position"] as const;

type TableName = (typeof TABLES)[number];

const USAGE =
  "usage: analyze-aa.ts [--cells <n>] [--window <n>] [--floor-factors <list>] [--table <name>]" +
  " <report.json>...";

interface AaOptions extends AnalysisOptions {
  /**
   * The joint family's size, which sets the intervals' level `1 − ALPHA / cells`; `undefined` takes
   * each report's number of contests.
   */
  readonly cells?: number | undefined;
  /** The repetitions in one window of the null spread. */
  readonly window: number;
}

/** One A/A cell's readings: a two-contender contest on one runtime, both contenders timed. */
interface Cell {
  /** The report's place among the reports, from 1. */
  readonly report: number;
  readonly runtime: string;
  /** The runtime and the contest's name. */
  readonly name: string;
  readonly ids: { readonly a: string; readonly b: string };
  readonly a: TimedResult;
  /** The per-repetition `ln(b / a)`. */
  readonly ratios: readonly number[];
  /** The per-repetition `ln(second / first)`. */
  readonly position: readonly number[];
  readonly level: number;
  readonly resolution: number;
  readonly floor: number;
  readonly pairs: readonly ContestPair[];
  readonly medians: readonly number[];
  /** The processes that took more than one timing attempt. */
  readonly retried: number;
  readonly windows: readonly Window[];
}

/** One report's cells, and the header lines that say how they were read. */
interface ReportCells {
  readonly header: readonly string[];
  readonly cells: readonly Cell[];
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
      throw new RangeError(`${cellName(contest)} has no timed contender ${id}`);
    }
    return result;
  };
  const a = contender("a");
  const b = contender("b");
  return { resolution: resolutionPerCall(a, b), floor: judgedFloor(a, b) };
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
      `${cellName(contest)} has ${ids.length} contenders, not the two of an A/A contest`,
    );
  }
  return { a, b };
}

/**
 * Reads one two-contender contest.
 *
 * @param report - The report holding the contest's results.
 * @param contest - The contest, on one runtime.
 * @param place - The report's place among the reports, from 1.
 * @param level - The intervals' level.
 * @param window - The repetitions in one window of the null spread.
 * @returns The cell, or `undefined` when a contender failed.
 * @throws RangeError When the contest does not have exactly two contenders, or its two contenders
 *   ran different repetitions.
 */
function cellOf(
  report: Report,
  contest: Contest,
  {
    place,
    level,
    window,
  }: { readonly place: number; readonly level: number; readonly window: number },
): Cell | undefined {
  const ids = pairIds(contest);
  const a = timedContender(report, contest, ids.a);
  const ratios = logRatios(report, contest, ids.a, ids.b);
  if (a === undefined || ratios === null) return undefined;
  const processes = timedContenders(report, contest).flatMap((result) => result.measurements);
  return {
    report: place,
    runtime: contest.runtime.name,
    name: cellName(contest),
    ids,
    a,
    ratios,
    position: positionRatios(report, contest),
    level,
    ...timerFloor(report, contest, ids),
    pairs: contest.pairs,
    medians: processes.map(({ time }) => time.stats.median),
    retried: processes.filter(({ time }) => time.sampling.timingAttemptCount > 1).length,
    windows: readWindows(ratios, window),
  };
}

/**
 * Reads one report's cells.
 *
 * @param read - The report, with the path it was read from.
 * @param place - The report's place among the reports, from 1.
 * @param options - The joint family's size and the null spread's window.
 * @returns The header lines, naming each cell a contender failed in, and the other cells.
 * @throws RangeError When a contest does not have exactly two contenders, or its two contenders ran
 *   different repetitions.
 */
function reportCells(read: ReadReport, place: number, options: AaOptions): ReportCells {
  const { path, report } = read;
  const count = options.cells ?? report.contests.length;
  const level = 1 - ALPHA / count;
  const failed = report.results.filter((result) => result.status === "failed").length;
  const header = [
    `# report ${place}, ${basename(path)}: seed ${String(report.options.seed)}, joint level 1 − ${ALPHA}/${count}`,
    `# report ${place}: failed results ${failed}`,
  ];
  const cells: Cell[] = [];
  for (const contest of report.contests) {
    const cell = cellOf(report, contest, { place, level, window: options.window });
    if (cell === undefined) {
      header.push(`# report ${place}: ${cellName(contest)}: a contender failed`);
    } else {
      cells.push(cell);
    }
  }
  return { header, cells };
}

/** `items` joined by commas, or `-` when there are none. */
function listed(items: readonly string[]): string {
  return items.length === 0 ? "-" : items.join(", ");
}

/** The command's verdict on a cell's pair, naming the faster contender by its role. */
function verdictOf(cell: Cell): string {
  return listed(
    cell.pairs.map((pair) => {
      if (pair.faster === null) return `tie ${pair.tie ?? ""}`.trimEnd();
      if (pair.faster === cell.ids.a) return "a faster";
      if (pair.faster === cell.ids.b) return "b faster";
      return `${pair.faster} faster`;
    }),
  );
}

/** The cells table: each cell's ratio of b over a, its interval at the joint level and verdict. */
function cellsTable(cells: readonly Cell[]): string[] {
  const rows = cells.map((cell) => {
    const [low, high] = signedRankInterval(cell.ratios, cell.level);
    return [
      String(cell.report),
      cell.name,
      String(cell.ratios.length),
      percent(hodgesLehmann(cell.ratios)),
      percent(low),
      percent(high),
      signedRankP(cell.ratios).toPrecision(3),
      low <= 0 && high >= 0 ? "in" : "out",
      verdictOf(cell),
    ];
  });
  return aligned(["report", "cell", "reps", "b/a", "low", "high", "p", "1×", "verdict"], rows);
}

/** The timer table: each cell's quantization, timer floor, command's gap and retried processes. */
function timerTable(cells: readonly Cell[]): string[] {
  const rows = cells.map((cell) => {
    const gaps = cell.pairs.map((pair) => percentOf(gapOf(Math.log(pair.ratio)), 3));
    return [
      String(cell.report),
      cell.name,
      `${cell.a.time.median.toPrecision(6)} ns`,
      String(cell.ratios.filter((ratio) => ratio === 0).length),
      `${new Set(cell.medians).size}/${cell.medians.length}`,
      percentOf(cell.resolution, 3),
      percentOf(cell.floor, 3),
      listed(gaps),
      String(cell.retried),
    ];
  });
  const header = ["report", "cell", "a median", "equal", "distinct", "resolution", "floor"];
  return aligned([...header, "gap", "retried"], rows);
}

/** The spread table: each cell's per-repetition spread and its windows' spread. */
function spreadTable(cells: readonly Cell[]): string[] {
  const rows = cells.map((cell) => {
    const estimates = cell.windows.map(({ estimate }) => estimate).toSorted((x, y) => x - y);
    const [lowest, highest] = [estimates[0], estimates.at(-1)];
    const halfWidths = cell.windows.map(({ halfWidth }) => halfWidth);
    return [
      String(cell.report),
      cell.name,
      percentOf(standardDeviation(cell.ratios), 2),
      String(cell.windows.length),
      String(cell.windows.filter(({ passing }) => passing).length),
      lowest === undefined ? "-" : percent(lowest),
      highest === undefined ? "-" : percent(highest),
      estimates.length < 2 ? "-" : percentOf(standardDeviation(estimates), 2),
      halfWidths.length === 0 ? "-" : percentOf(medianOf(halfWidths), 2),
    ];
  });
  const header = ["report", "cell", "sd", "windows", "pass", "low", "high", "window sd"];
  return aligned([...header, "half-width"], rows);
}

/** The rows of a per-report table, then its total row, from each report's windows. */
function perReport(
  reports: readonly ReportCells[],
  row: (windows: readonly (readonly [Cell, Window])[]) => string[],
): string[][] {
  const windowsOfReport = reports.map(({ cells }) =>
    cells.flatMap((cell) => cell.windows.map((window) => [cell, window] as const)),
  );
  return [
    ...windowsOfReport.map((windows, index) => [String(index + 1), ...row(windows)]),
    ["total", ...row(windowsOfReport.flat())],
  ];
}

/** The windows table: per report and in total, the windows, those that can pass, those passing. */
function windowsTable(reports: readonly ReportCells[]): string[] {
  const rows = perReport(reports, (windows) => {
    const passable = windows.filter(([, window]) => window.passable).length;
    const passing = windows.filter(([, window]) => window.passing).length;
    const rate = passable === 0 ? "-" : percentOf(passing / passable, 2);
    return [String(windows.length), String(passable), String(passing), rate];
  });
  return aligned(["report", "windows", "passable", "pass", "rate"], rows);
}

/** The floors table: per report and in total, the passing windows clearing each factor's floor. */
function floorsTable(reports: readonly ReportCells[], factors: readonly number[]): string[] {
  const rows = perReport(reports, (windows) =>
    factors.map((factor) => {
      const clearing = windows.filter(([cell, window]) =>
        clearsFloor(window, factor, cell.resolution),
      );
      return String(clearing.length);
    }),
  );
  return aligned(["report", ...factors.map((factor) => `${factor}×`)], rows);
}

/** The position table's columns for `ratios` of second over first at `level`. */
function positionCells(ratios: readonly number[], level: number): string[] {
  const [low, high] = signedRankInterval(ratios, level);
  return [
    percent(hodgesLehmann(ratios)),
    percent(low),
    percent(high),
    percentOf(level, 2),
    signedRankP(ratios).toPrecision(3),
    `${ratios.filter((ratio) => ratio > 0).length}/${ratios.length}`,
  ];
}

/** The position table: each cell's second over first, then each report's runtimes pooled. */
function positionTable(reports: readonly ReportCells[]): string[] {
  const cells = reports.flatMap((read) => read.cells);
  const pooled = reports.flatMap(({ cells: ofReport }) =>
    [...Map.groupBy(ofReport, ({ runtime }) => runtime)].map(([runtime, group]) => ({
      report: group[0]?.report ?? 0,
      runtime,
      ratios: group.flatMap(({ position }) => position),
    })),
  );
  const pooledLevel = 1 - ALPHA / pooled.length;
  const rows = [
    ...cells.map((cell) =>
      [String(cell.report), cell.name].concat(positionCells(cell.position, cell.level)),
    ),
    ...pooled.map(({ report, runtime, ratios }) =>
      [String(report), runtime].concat(positionCells(ratios, pooledLevel)),
    ),
  ];
  const header = ["report", "cell", "second/first", "low", "high", "level", "p", "slower"];
  return aligned(header, rows);
}

/**
 * Analyzes A/A contest reports.
 *
 * @param reports - The reports, each with the path it was read from.
 * @param options - The joint family's size, the null spread's window, the floor factors, and the
 *   one table to print.
 * @returns Every report's header lines, then each table, or the one asked for, under its name.
 * @throws Error listing the tables' names when the table asked for is none of them.
 * @throws RangeError When a contest does not have exactly two contenders, its repetitions are too
 *   few for an interval at its level, or its two contenders ran different repetitions.
 */
export function analyzeAa(reports: readonly ReadReport[], options: AaOptions): string[] {
  const names = tableNames(TABLES, options.table);
  const read = reports.map((report, index) => reportCells(report, index + 1, options));
  const cells = read.flatMap((report) => report.cells);
  const tables: Record<TableName, () => string[]> = {
    cells: () => cellsTable(cells),
    timer: () => timerTable(cells),
    spread: () => spreadTable(cells),
    windows: () => windowsTable(read),
    floors: () => floorsTable(read, options.floorFactors),
    position: () => positionTable(read),
  };
  return [...read.flatMap(({ header }) => header), ...tableSections(names, tables)];
}

/**
 * Parses the command's arguments.
 *
 * @param args - The arguments after the script's path.
 * @returns The options.
 * @throws TypeError From `parseArgs` on an unknown option or an option without its value.
 * @throws Error saying what is wrong when `--cells` or `--window` is not a whole number of 1 or
 *   more, the window is too short for an interval at level `1 − ALPHA`, a floor factor is not a
 *   number above 0, or no report is named.
 * @throws Error listing the tables' names when `--table` names none of them.
 */
function parseAaArgs(args: readonly string[]): AaOptions {
  const parsed = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      cells: { type: "string" },
      window: { type: "string", default: String(DEFAULT_WINDOW) },
      "floor-factors": { type: "string", default: DEFAULT_FLOOR_FACTORS },
      table: { type: "string" },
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
  const shared = analysisOptions(TABLES, {
    floorFactors: parsed.values["floor-factors"],
    table: parsed.values.table,
    paths: parsed.positionals,
  });
  return { ...shared, cells, window };
}

/* istanbul ignore if -- @preserve Only a spawned process runs this block, where coverage
   cannot see it. tests/scripts/design-analyze-aa.test.ts runs this script that way. */
if (import.meta.main) {
  process.exitCode = runAnalysis("analyze-aa.ts", USAGE, parseAaArgs, analyzeAa);
}
