/**
 * Reads the known-gaps reports, whose contests pit `base` against `slow`, the same loop over more
 * values, and prints per contest and runtime: how often the contests called `base` faster, called
 * `slow` faster, or tied, and the realized gap over every repetition of every run, with the
 * per-repetition spread, the repetitions far from that gap, and each tied run's per-repetition
 * ratios.
 *
 *   node --import tsx scripts/design/contests/analyze-gaps.ts <report.json>...
 */
import { parseArgs } from "node:util";

import { hodgesLehmann } from "../../../src/judge.js";
import type { ContestPair } from "../../../src/report.js";
import { medianOf } from "../../../src/run.js";
import { ALPHA } from "../../../src/schedule.js";
import {
  estimateLine,
  logRatios,
  percent,
  percentOf,
  type ReadReport,
  runAnalysis,
  standardDeviation,
} from "./report.js";

/** How far a repetition may sit from its cell's pooled estimate, as a ratio's percentage. */
const OUTLIER_PERCENT = 5;

/** A repetition this far from its cell's pooled estimate, in log ratio, counts as an outlier. */
const OUTLIER = Math.log(1 + OUTLIER_PERCENT / 100);

const USAGE = "usage: analyze-gaps.ts <report.json>...";

/** How a contest called its pair, against the contender known to be faster. */
export type GapCall = "faster" | "slower" | "tie" | "failed";

/** One contest on one runtime, over every run. */
interface Cell {
  readonly ratios: number[];
  readonly calls: Record<GapCall, number>;
  readonly ties: string[];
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

/** Every contest of `reports`, by runtime and name, in the order first met. */
function cellsOf(reports: readonly ReadReport[]): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  for (const { path, report } of reports) {
    for (const contest of report.contests) {
      const key = `${contest.runtime.name} ${contest.name}`;
      const cell = cells.get(key) ?? {
        ratios: [],
        calls: { faster: 0, slower: 0, tie: 0, failed: 0 },
        ties: [],
      };
      cells.set(key, cell);
      const base = `${contest.name}/base`;
      const ratios = logRatios(report, contest, base, `${contest.name}/slow`);
      const [pair] = contest.pairs;
      const call = ratios === null ? "failed" : callOf(pair, base);
      cell.calls[call] += 1;
      if (ratios === null || pair === undefined) continue;
      cell.ratios.push(...ratios);
      if (call === "tie") {
        cell.ties.push(
          `${path}: p ${pair.p.toPrecision(3)}, repetitions ${ratios.map(percent).join(", ")}`,
        );
      }
    }
  }
  return cells;
}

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
    `  slow/base over every repetition: ${estimateLine(cell.ratios, 1 - ALPHA)}`,
    `  per-repetition sd ${percentOf(standardDeviation(cell.ratios), 2)},` +
      ` scaled MAD ${percentOf(scaledMad(cell.ratios), 2)};` +
      ` ${outliers.length} repetitions more than ${OUTLIER_PERCENT} % from the estimate:` +
      ` ${outliers.length > 0 ? outliers.join(", ") : "none"}`,
    ...cell.ties.map((line) => `  tie ${line}`),
  ];
}

/**
 * Analyzes the known-gaps reports.
 *
 * @param reports - The reports, one per run, each with the path it was read from.
 * @returns The run count, then each contest's lines over every run.
 * @throws RangeError When a contest's repetitions, over every run, are none or too few for an
 *   interval at 95 %, or a run's two contenders ran different repetitions.
 */
export function analyzeGaps(reports: readonly ReadReport[]): string[] {
  return [
    `# ${reports.length} runs`,
    ...[...cellsOf(reports)].flatMap(([key, cell]) => cellLines(key, cell)),
  ];
}

/**
 * Parses the command's arguments.
 *
 * @param args - The arguments after the script's path.
 * @returns The reports to read.
 * @throws TypeError From `parseArgs` on any option, since the command takes none.
 * @throws Error When no report is named.
 */
function parseGapsArgs(args: readonly string[]): { readonly paths: readonly string[] } {
  const { positionals } = parseArgs({ args: [...args], allowPositionals: true, options: {} });
  if (positionals.length === 0) throw new Error("no report named");
  return { paths: positionals };
}

if (import.meta.main) {
  process.exitCode = runAnalysis("analyze-gaps.ts", USAGE, parseGapsArgs, analyzeGaps);
}
