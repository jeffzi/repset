/**
 * Reads the reports of the known-gaps and floor benches, whose contests pit `base` against `slow`,
 * the same loop over more values, and prints two tables, one entry per contest on one runtime:
 *
 * - `calls`: how often the contests called `base` faster, called `slow` faster, or tied, with the
 *   runs a contender failed in counted apart; the realized gap over every repetition of every run,
 *   with the per-repetition spread, the repetitions far from that gap, and each tied run's
 *   per-repetition ratios.
 * - `floors`: per floor factor, the windows of the default repetition count in every run, how many
 *   show a verdict at that factor (the window's test passes and its estimate clears the timer floor
 *   at that factor), how many of those name `base` as slower, and the exact 95 % upper bound on that
 *   wrong share.
 *
 *   node --import tsx scripts/design/contests/analyze-gaps.ts [--floor-factors <list>]
 *     [--table <name>] <report.json>...
 *
 * `--floor-factors` lists the timer resolutions per call a window's gap must exceed to show a
 * verdict (default `1,1.25,1.5,2`; at 1.25, the judge's own floor); `--table` prints that table
 * alone.
 */
import { parseArgs } from "node:util";

import { hodgesLehmann, resolutionPerCall } from "../../../src/judge.js";
import type { Contest, ContestPair, Report } from "../../../src/report.js";
import { medianOf } from "../../../src/run.js";
import { ALPHA } from "../../../src/schedule.js";
import { aligned } from "../../../src/utils.js";
import {
  analysisOptions,
  type AnalysisOptions,
  cellName,
  clearsFloor,
  DEFAULT_FLOOR_FACTORS,
  DEFAULT_WINDOW,
  estimateLine,
  logRatios,
  percent,
  percentOf,
  type ReadReport,
  readWindows,
  runAnalysis,
  standardDeviation,
  tableNames,
  tableSections,
  timedContender,
  type Window,
} from "./report.js";

/** How far a repetition may sit from its cell's pooled estimate, as a ratio's percentage. */
const OUTLIER_PERCENT = 5;

/** A repetition this far from its cell's pooled estimate, in log ratio, counts as an outlier. */
const OUTLIER = Math.log(1 + OUTLIER_PERCENT / 100);

/** The longest line a table prints, the width `task check`'s Markdown step allows in a code block. */
const WIDTH = 100;

const TABLES = ["calls", "floors"] as const;

type TableName = (typeof TABLES)[number];

const USAGE = "usage: analyze-gaps.ts [--floor-factors <list>] [--table <name>] <report.json>...";

/** How a contest called its pair, against the contender known to be faster. */
export type GapCall = "faster" | "slower" | "tie" | "failed";

/** One window of a run, with that run's timer resolution per call as a fraction of its time. */
interface RunWindow {
  readonly window: Window;
  readonly resolution: number;
}

/** One contest on one runtime, over every run. */
interface Cell {
  readonly ratios: number[];
  readonly calls: Record<GapCall, number>;
  readonly ties: string[];
  readonly windows: RunWindow[];
}

/**
 * Classifies how a contest called its pair.
 *
 * @param pair - The contest's pair, `undefined` when it has none because a contender failed.
 * @param faster - The case id of the contender known to be faster.
 * @returns `faster` when the pair called that contender faster, `slower` when it called the other,
 *   `tie` when it called neither, `failed` when there is no pair.
 */
export function callOf(pair: ContestPair | undefined, faster: string): GapCall {
  if (pair === undefined) return "failed";
  if (pair.faster === null) return "tie";
  return pair.faster === faster ? "faster" : "slower";
}

/** A normal distribution's standard deviation per unit of its median absolute deviation. */
const ROBUST_SD_PER_MAD = 1.4826;

/** The median absolute deviation, scaled by {@link ROBUST_SD_PER_MAD} to estimate a normal sd. */
function scaledMad(values: readonly number[]): number {
  const center = medianOf(values);
  return ROBUST_SD_PER_MAD * medianOf(values.map((value) => Math.abs(value - center)));
}

/**
 * Adds one run's reading of a contest to its cell.
 *
 * @param cell - The contest over the runs so far.
 * @param report - The run's report.
 * @param contest - The contest, on one runtime.
 * @param run - The run's place among the runs, from 1.
 * @throws RangeError When the run's two contenders ran different repetitions.
 */
function addRun(cell: Cell, report: Report, contest: Contest, run: number): void {
  const baseId = `${contest.name}/base`;
  const slowId = `${contest.name}/slow`;
  const base = timedContender(report, contest, baseId);
  const slow = timedContender(report, contest, slowId);
  const ratios = logRatios(report, contest, baseId, slowId);
  const [pair] = contest.pairs;
  if (ratios === null || base === undefined || slow === undefined) {
    cell.calls.failed += 1;
    return;
  }
  const call = callOf(pair, base.id);
  cell.calls[call] += 1;
  const resolution = resolutionPerCall(base, slow);
  cell.windows.push(
    ...readWindows(ratios, DEFAULT_WINDOW).map((window) => ({ window, resolution })),
  );
  if (pair === undefined) return;
  cell.ratios.push(...ratios);
  if (call === "tie") {
    cell.ties.push(
      ...wrapped(
        `  tie in run ${run}: p ${pair.p.toPrecision(3)}, repetitions`,
        ratios.map(percent),
      ),
    );
  }
}

/**
 * Reads every contest of `reports`, by runtime and name, in the order first met.
 *
 * @param reports - The reports, one per run.
 * @returns The contests' cells, each keyed by its runtime and name.
 * @throws RangeError When a run's two contenders ran different repetitions.
 */
function cellsOf(reports: readonly ReadReport[]): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  for (const [index, { report }] of reports.entries()) {
    for (const contest of report.contests) {
      const key = cellName(contest);
      const cell = cells.get(key) ?? {
        ratios: [],
        calls: { faster: 0, slower: 0, tie: 0, failed: 0 },
        ties: [],
        windows: [],
      };
      cells.set(key, cell);
      addRun(cell, report, contest, index + 1);
    }
  }
  return cells;
}

/**
 * Lays out `items` after `head`, comma-separated, over as many lines as keep each within
 * {@link WIDTH}, every line after the first indented under `head`.
 *
 * @param head - The start of the first line.
 * @param items - The items to list, `none` printed when there are none.
 * @returns The lines.
 */
function wrapped(head: string, items: readonly string[]): string[] {
  const pieces =
    items.length === 0
      ? ["none"]
      : items.map((item, index) => (index < items.length - 1 ? `${item},` : item));
  const indent = `${" ".repeat(head.length - head.trimStart().length)}  `;
  const lines: string[] = [];
  let line = head;
  for (const piece of pieces) {
    if (line.length + 1 + piece.length > WIDTH && line.trim() !== "") {
      lines.push(line);
      line = `${indent}${piece}`;
    } else {
      line = `${line} ${piece}`;
    }
  }
  lines.push(line);
  return lines;
}

/**
 * Prints one contest's calls, its gap over every repetition, the spread and the outliers.
 *
 * @param key - The contest's runtime and name.
 * @param cell - The contest over every run.
 * @returns The contest's lines.
 * @throws RangeError When no run has a repetition both contenders ran, or the repetitions are too
 *   few for an interval at 95 %.
 */
function cellLines(key: string, cell: Cell): string[] {
  if (cell.ratios.length === 0) {
    throw new RangeError(`${key}: no run has a repetition both contenders ran`);
  }
  const { faster, slower, tie, failed } = cell.calls;
  const runs = faster + slower + tie;
  const center = hodgesLehmann(cell.ratios);
  const outliers = cell.ratios.filter((ratio) => Math.abs(ratio - center) > OUTLIER).map(percent);
  return [
    `${key}: base called faster ${faster}/${runs} (${percentOf(faster / runs, 0)}),` +
      ` slow ${slower}, tie ${tie}, failed ${failed}`,
    `  slow/base: ${estimateLine(cell.ratios, 1 - ALPHA)}`,
    `  per-repetition sd ${percentOf(standardDeviation(cell.ratios), 2)},` +
      ` scaled MAD ${percentOf(scaledMad(cell.ratios), 2)}`,
    ...wrapped(
      `  ${outliers.length} repetitions more than ${OUTLIER_PERCENT} % from the estimate:`,
      outliers,
    ),
    ...cell.ties,
  ];
}

/**
 * The chance of `k` or fewer successes in `n` trials at `share`.
 *
 * @param k - The successes, from 0.
 * @param n - The trials.
 * @param share - The chance of a success, strictly between 0 and 1.
 * @returns The binomial distribution's cumulative chance at `k`.
 */
function binomialAtMost(k: number, n: number, share: number): number {
  let logChoose = 0;
  let sum = 0;
  for (let successes = 0; successes <= k; successes++) {
    if (successes > 0) logChoose += Math.log(n - successes + 1) - Math.log(successes);
    sum += Math.exp(logChoose + successes * Math.log(share) + (n - successes) * Math.log1p(-share));
  }
  return sum;
}

/** Enough times halving a bracket at most 1 wide to reach a double's resolution. */
const BISECTION_STEPS = 64;

/**
 * Reads the exact binomial one-sided upper bound on a share at level `1 − ALPHA`.
 *
 * @param k - The count seen, from 0 to `n`.
 * @param n - The trials, 1 or more.
 * @returns The share at which `k` or fewer in `n` has chance `ALPHA`, or 1 when `k` is `n`.
 */
function shareBound(k: number, n: number): number {
  if (k >= n) return 1;
  let low = k / n;
  let high = 1;
  for (let step = 0; step < BISECTION_STEPS; step++) {
    const middle = (low + high) / 2;
    if (binomialAtMost(k, n, middle) > ALPHA) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/**
 * Prints the floors table: per contest and factor, the windows, those showing a verdict at the
 * factor's floor, those naming `base` slower, and the exact bound on that wrong share.
 *
 * @param cells - The contests, keyed by runtime and name.
 * @param factors - The timer resolutions per call a window's gap must exceed.
 * @returns The table's lines.
 */
function floorsTable(cells: ReadonlyMap<string, Cell>, factors: readonly number[]): string[] {
  const rows = [...cells].flatMap(([key, cell]) =>
    factors.map((factor) => {
      const verdicts = cell.windows.filter(({ window, resolution }) =>
        clearsFloor(window, factor, resolution),
      );
      const wrong = verdicts.filter(({ window }) => window.estimate < 0).length;
      return [
        key,
        `${factor}×`,
        String(cell.windows.length),
        String(verdicts.length),
        `${wrong} of ${verdicts.length}`,
        verdicts.length === 0 ? "-" : percentOf(shareBound(wrong, verdicts.length), 2),
      ];
    }),
  );
  return aligned(["gap", "factor", "windows", "verdicts", "wrong", "bound"], rows);
}

/**
 * Analyzes the reports of the known-gaps and floor benches.
 *
 * @param reports - The reports, one per run, each with the path it was read from.
 * @param options - The floor factors and the one table to print.
 * @returns The run count and each run's path, then each table, or the one asked for, under its
 *   name.
 * @throws RangeError When the table asked for is none of the tables, a contest's repetitions, over
 *   every run, are none or too few for an interval at 95 %, or a run's two contenders ran
 *   different repetitions.
 */
export function analyzeGaps(reports: readonly ReadReport[], options: AnalysisOptions): string[] {
  const names = tableNames(TABLES, options.table);
  const cells = cellsOf(reports);
  const tables: Record<TableName, () => string[]> = {
    calls: () => [...cells].flatMap(([key, cell]) => cellLines(key, cell)),
    floors: () => floorsTable(cells, options.floorFactors),
  };
  return [
    `# ${reports.length} runs`,
    ...reports.map(({ path }, index) => `# run ${index + 1}: ${path}`),
    ...tableSections(names, tables),
  ];
}

/**
 * Parses the command's arguments.
 *
 * @param args - The arguments after the script's path.
 * @returns The options.
 * @throws TypeError From `parseArgs` on an unknown option or an option without its value.
 * @throws Error When a floor factor is not a number above 0, or no report is named.
 * @throws RangeError listing the tables' names when `--table` names none of them.
 */
function parseGapsArgs(args: readonly string[]): AnalysisOptions {
  const parsed = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      "floor-factors": { type: "string", default: DEFAULT_FLOOR_FACTORS },
      table: { type: "string" },
    },
  });
  return analysisOptions(TABLES, {
    floorFactors: parsed.values["floor-factors"],
    table: parsed.values.table,
    paths: parsed.positionals,
  });
}

if (import.meta.main) {
  process.exitCode = runAnalysis("analyze-gaps.ts", USAGE, parseGapsArgs, analyzeGaps);
}
