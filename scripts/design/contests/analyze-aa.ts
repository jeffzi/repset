/**
 * Reads A/A contest reports, whose contests pit two copies `a` and `b` of one function against each
 * other, and prints five tables, one row per cell (a contest on one runtime entry) unless said
 * otherwise:
 *
 * - `cells`: the exact interval of the per-repetition log ratio at the joint level over the judged
 *   cells, whether it includes 1×, and the contest's verdict.
 * - `timer`: the median of `a`, the repetitions of equal medians, how many process medians are
 *   distinct, the timer's resolution per call and floor, the gap the command's ratio stands for, and
 *   the processes that discarded their first timing attempt.
 * - `windows`: per report and in total, the windows, those holding enough nonzero log ratios to pass
 *   at all, those passing, and the rate among the former.
 * - `floors`: per report and in total, the passing windows whose gap clears each factor's floor.
 * - `position`: the position effect read off `orderInRepetition`, per cell at the joint level, then
 *   pooled over each report's cells on one runtime entry, at `1 − 0.05` over the number of pooled
 *   rows.
 *
 *   node --import tsx scripts/design/contests/analyze-aa.ts [--table <name>] <report.json>...
 *
 * The joint family of a report is its own judged cells: its contests, one per body and runtime
 * entry, less those a contender failed in. A report with no judged cell prints `-` for its level. A
 * window holds the repetitions repset runs for a two-contender contest that measures time and sets no
 * count. The floors table counts the windows whose gap exceeds 1, 1.25, 1.5 and 2 timer resolutions
 * per call; 1.25 is the judge's own floor. `--table` prints the one table it names alone.
 */
import { basename } from "node:path";

import {
  ALPHA,
  gapOf,
  hodgesLehmann,
  logRatios,
  resolutionPerCall,
  signedRankInterval,
  signedRankP,
  timerFloor,
  type TimedResult,
} from "../../../src/judge.js";
import type { Contest, ContestPair, Report } from "../../../src/report.js";
import { percentOf } from "../../percent.js";
import { aligned } from "../layout.js";
import {
  type AnalysisOptions,
  cellName,
  clearsFloor,
  FLOOR_FACTORS,
  percent,
  positionRatios,
  pText,
  type ReadReport,
  readWindows,
  runAnalysis,
  runtimeEntryOf,
  tableNames,
  tableSections,
  timedContender,
  timedContenders,
  type Window,
} from "./report.js";

const TABLES = ["cells", "timer", "windows", "floors", "position"] as const;

type TableName = (typeof TABLES)[number];

const USAGE = "usage: analyze-aa.ts [--table <name>] <report.json>...";

/** One A/A cell's readings: a two-contender contest on one runtime entry, both contenders timed. */
interface Cell {
  /** The report's place among the reports, from 1. */
  readonly report: number;
  /** The runtime entry the contest ran on. */
  readonly runtime: string;
  /** The runtime entry and the contest's name. */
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
  /** The processes that discarded their first timing attempt. */
  readonly discarded: number;
  readonly windows: readonly Window[];
}

/** One report's cells, and the header lines that say how they were read. */
interface ReportCells {
  readonly header: readonly string[];
  readonly cells: readonly Cell[];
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
 * @returns The cell without its intervals' level, or `undefined` when a contender failed.
 * @throws RangeError When the contest does not have exactly two contenders, or its two contenders
 *   ran different repetitions.
 */
function cellOf(report: Report, contest: Contest, place: number): Omit<Cell, "level"> | undefined {
  const ids = pairIds(contest);
  const a = timedContender(report, contest, ids.a);
  const b = timedContender(report, contest, ids.b);
  if (a === undefined || b === undefined) return undefined;
  const ratios = logRatios(a, b);
  const processes = timedContenders(report, contest).flatMap((result) => result.measurements);
  return {
    report: place,
    runtime: runtimeEntryOf(contest.runtime),
    name: cellName(contest),
    ids,
    a,
    ratios,
    position: positionRatios(report, contest),
    resolution: resolutionPerCall(a, b),
    floor: timerFloor(a, b),
    pairs: contest.pairs,
    medians: processes.map(({ time }) => time.stats.median),
    discarded: processes.filter(({ time }) => time.sampling.timingAttemptCount > 1).length,
    windows: readWindows(ratios),
  };
}

/**
 * Reads one report's cells.
 *
 * @param read - The report, with the path it was read from.
 * @param place - The report's place among the reports, from 1.
 * @returns The header lines, naming each cell a contender failed in, and the other cells, at the
 *   joint level over those judged cells.
 * @throws RangeError When a contest does not have exactly two contenders, or its two contenders ran
 *   different repetitions.
 */
function reportCells(read: ReadReport, place: number): ReportCells {
  const { path, report } = read;
  const failed = report.results.filter((result) => result.status === "failed").length;
  const failedCells: string[] = [];
  const judged: Omit<Cell, "level">[] = [];
  for (const contest of report.contests) {
    const cell = cellOf(report, contest, place);
    if (cell === undefined) {
      failedCells.push(`# report ${place}: ${cellName(contest)}: a contender failed`);
    } else {
      judged.push(cell);
    }
  }
  const count = judged.length;
  const level = 1 - ALPHA / count;
  const levelText = count === 0 ? "-" : `1 − ${ALPHA}/${count}`;
  const header = [
    `# report ${place}, ${basename(path)}: seed ${String(report.options.seed)}, joint level ${levelText}`,
    `# report ${place}: failed results ${failed}`,
    ...failedCells,
  ];
  return { header, cells: judged.map((cell) => Object.assign(cell, { level })) };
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
      return pair.faster === cell.ids.a ? "a faster" : "b faster";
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
      pText(signedRankP(cell.ratios)),
      low <= 0 && high >= 0 ? "in" : "out",
      verdictOf(cell),
    ];
  });
  return aligned(["report", "cell", "reps", "b/a", "low", "high", "p", "1×", "verdict"], rows);
}

/**
 * The timer table: each cell's quantization, timer floor, command's gap and the processes that
 * discarded their first timing attempt.
 *
 * @param cells - The cells to print, one per row.
 * @returns The table's lines, its header first.
 */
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
      String(cell.discarded),
    ];
  });
  const header = ["report", "cell", "a median", "equal", "distinct", "resolution", "floor"];
  return aligned([...header, "gap", "discarded"], rows);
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

/** The floors table: per report and in total, the passing windows clearing each of {@link FLOOR_FACTORS}. */
function floorsTable(reports: readonly ReportCells[]): string[] {
  const rows = perReport(reports, (windows) =>
    FLOOR_FACTORS.map((factor) => {
      const clearing = windows.filter(([cell, window]) =>
        clearsFloor(window, factor, cell.resolution),
      );
      return String(clearing.length);
    }),
  );
  return aligned(["report", ...FLOOR_FACTORS.map((factor) => `${factor}×`)], rows);
}

/** The position table's columns for `ratios` of second over first at `level`. */
function positionCells(ratios: readonly number[], level: number): string[] {
  const [low, high] = signedRankInterval(ratios, level);
  return [
    percent(hodgesLehmann(ratios)),
    percent(low),
    percent(high),
    percentOf(level, 2),
    pText(signedRankP(ratios)),
    `${ratios.filter((ratio) => ratio > 0).length}/${ratios.length}`,
  ];
}

/** The position table: each cell's second over first, then each report's runtime entries pooled. */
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
 * @param options - The one table to print.
 * @returns Every report's header lines, then each table, or the one asked for, under its name.
 * @throws Error listing the tables' names when the table asked for is none of them.
 * @throws RangeError When a contest does not have exactly two contenders, its repetitions are too
 *   few for an interval at its level, or its two contenders ran different repetitions.
 */
export function analyzeAa(reports: readonly ReadReport[], options: AnalysisOptions): string[] {
  const names = tableNames(TABLES, options.table);
  const read = reports.map((report, index) => reportCells(report, index + 1));
  const cells = read.flatMap((report) => report.cells);
  const tables: Record<TableName, () => string[]> = {
    cells: () => cellsTable(cells),
    timer: () => timerTable(cells),
    windows: () => windowsTable(read),
    floors: () => floorsTable(read),
    position: () => positionTable(read),
  };
  return [...read.flatMap(({ header }) => header), ...tableSections(names, tables)];
}

/* istanbul ignore if -- @preserve Only a spawned process runs this block, where coverage
   cannot see it. */
if (import.meta.main) {
  process.exitCode = runAnalysis("analyze-aa.ts", USAGE, TABLES, analyzeAa);
}
