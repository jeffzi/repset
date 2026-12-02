/**
 * Reads the known-gaps reports, whose contests pit `base` against `slow`, the same loop over more
 * values, and prints per contest and runtime: how often the contests called `base` faster, called
 * `slow` faster, or tied, and the realized gap over every repetition of every run, with the
 * per-repetition spread, the repetitions far from that gap, and each tied run's per-repetition
 * ratios.
 *
 *   node --import tsx scripts/design/contests/analyze-gaps.ts <report.json>...
 */
import { hodgesLehmann } from "../../../src/judge.js";
import type { ContestPair } from "../../../src/report.js";
import { quantile } from "../../../src/utils.js";
import {
  estimateLine,
  logRatios,
  percent,
  type ReadReport,
  runAnalysis,
  standardDeviation,
} from "./report.js";

/** A repetition this far from its cell's pooled estimate, in log ratio, counts as an outlier. */
const OUTLIER = Math.log(1.05);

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

/** The median absolute deviation, scaled by 1.4826 to estimate a normal sd. */
function scaledMad(values: readonly number[]): number {
  const center = quantile(
    values.toSorted((x, y) => x - y),
    0.5,
  );
  const deviations = values.map((value) => Math.abs(value - center)).toSorted((x, y) => x - y);
  return 1.4826 * quantile(deviations, 0.5);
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
  const { faster, slower, tie, failed } = cell.calls;
  const runs = faster + slower + tie;
  const center = hodgesLehmann(cell.ratios);
  const outliers = cell.ratios.filter((ratio) => Math.abs(ratio - center) > OUTLIER).map(percent);
  return [
    `${key}: base called faster ${faster}/${runs} (${((faster / runs) * 100).toFixed(0)} %),` +
      ` slow ${slower}, tie ${tie}, failed ${failed}`,
    `  slow/base over every repetition: ${estimateLine(cell.ratios, 0.95)}`,
    `  per-repetition sd ${(standardDeviation(cell.ratios) * 100).toFixed(2)} %,` +
      ` scaled MAD ${(scaledMad(cell.ratios) * 100).toFixed(2)} %;` +
      ` ${outliers.length} repetitions more than 5 % from the estimate:` +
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
 *   interval at 95 %.
 */
export function analyzeGaps(reports: readonly ReadReport[]): string[] {
  return [
    `# ${reports.length} runs`,
    ...[...cellsOf(reports)].flatMap(([key, cell]) => cellLines(key, cell)),
  ];
}

/** The command's options: the reports to read, or `undefined` when none is named. */
function parseGapsArgs(args: readonly string[]): { readonly paths: readonly string[] } | undefined {
  if (args.length === 0 || args.some((arg) => arg.startsWith("-"))) return undefined;
  return { paths: args };
}

if (import.meta.main) {
  process.exitCode = runAnalysis(
    "analyze-gaps",
    USAGE,
    parseGapsArgs(process.argv.slice(2)),
    analyzeGaps,
  );
}
