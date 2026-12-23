import type { SpawnSyncReturns } from "node:child_process";

import type { ReadReport } from "../scripts/design/contests/report.js";
import { signedPercent } from "../scripts/percent.js";
import type { Contest, ContestPair, MeasuredResult, Report } from "../src/report.js";
import { runtimeOf } from "./fake-children.js";
import { ROOT } from "./fixture-path.js";
import { contender, contenderOver, contest, type Runtime } from "./report-results.js";
import { runToEnd } from "./run-to-end.js";

/** Runs the contest script `script` with `args` from the repository root. */
export function runScript(script: string, args: readonly string[]): SpawnSyncReturns<string> {
  return runToEnd(
    process.execPath,
    ["--import", "tsx", `scripts/design/contests/${script}`, ...args],
    { cwd: ROOT },
  );
}

/** The contest the shared fixtures name. */
export const CONTEST = "apple";

/** The contest's first contender. */
export const A = `${CONTEST}/a`;

/** The contest's second contender. */
export const B = `${CONTEST}/b`;

/** `values` as a tuple of at least one value. */
export function nonEmpty<T>(values: readonly T[]): [T, ...T[]] {
  const [first, ...rest] = values;
  if (first === undefined) throw new RangeError("expected at least one value");
  return [first, ...rest];
}

/** The pair of the contest's two contenders, called with `faster`. */
export function pairCalling(faster: string | null): ContestPair {
  return {
    a: A,
    b: B,
    ratio: 1.05,
    interval: [1.01, 1.09],
    p: 0.0156,
    pAdjusted: 0.0156,
    faster,
    tie: faster === null ? "repetitions" : null,
  };
}

/** A contest's entry and its two contenders' results. */
export interface Cell {
  readonly results: readonly [MeasuredResult, MeasuredResult];
  readonly entry: Contest;
}

/** How a cell is built: its contest, its contenders' keys, runtime, order, timer resolution and the command's pairs. */
interface CellOptions {
  readonly name?: string;
  readonly keys?: readonly [string, string];
  readonly runtime?: Runtime;
  readonly secondRanFirst?: (repetition: number) => boolean;
  readonly resolution?: number;
  readonly pairs?: readonly ContestPair[];
}

/** The median of a cell's first contender, in nanoseconds per call. */
const FIRST_MEDIAN = 100;

/** A cell whose second contender reads the first's 100 ns times e to each of `ratios`, one repetition per ratio, the first contender running first unless told. */
export function ratioCell(ratios: readonly number[], options: CellOptions = {}): Cell {
  const {
    name = CONTEST,
    keys = ["a", "b"],
    runtime = "node",
    secondRanFirst = () => false,
    resolution,
    pairs = [],
  } = options;
  const [firstKey, secondKey] = keys;
  const side = (
    key: string,
    median: (ratio: number) => number,
    ranFirst: (repetition: number) => boolean,
  ) => {
    const processes = ratios.map((ratio, index) => ({
      repetition: index + 1,
      order: ranFirst(index + 1) ? 1 : 2,
      median: median(ratio),
    }));
    const result = contenderOver(name, key, nonEmpty(processes), { resolution });
    return { ...result, runtime: runtimeOf(runtime) };
  };
  const first = side(
    firstKey,
    () => FIRST_MEDIAN,
    (repetition) => !secondRanFirst(repetition),
  );
  const second = side(secondKey, (ratio) => FIRST_MEDIAN * Math.exp(ratio), secondRanFirst);
  const contenders = [contender(first.id, FIRST_MEDIAN), contender(second.id, FIRST_MEDIAN)];
  const entry = { ...contest(name, ratios.length, contenders, pairs), runtime: runtimeOf(runtime) };
  return { results: [first, second], entry };
}

/** `reports` as if read from `kiwi-1.json` on. */
export function readReports(reports: readonly Report[]): ReadReport[] {
  return reports.map((report, index) => ({ path: `kiwi-${index + 1}.json`, report }));
}

/** Seven log ratios, each the log of `ratio`: one window of a steady gap. */
export function steadyAt(ratio: number): number[] {
  return Array.from({ length: 7 }, () => Math.log(ratio));
}

/** One window of seven log ratios whose signs disagree, so that it does not pass. */
export const FAILING_WINDOW = [0.09, 0.09, 0.09, -0.01, -0.02, -0.03, -0.04];

/** A hundred log ratios spread far apart, wide enough to fill every column of a table. */
export const WIDE_RATIOS = Array.from({ length: 100 }, (_, index) => ((index % 13) - 4) * 0.05);

/** The rows of the tables in `lines`, each split into its trimmed cells. */
export function tableRows(lines: readonly string[]): string[][] {
  return lines
    .filter((line) => line.trim() !== "" && !line.startsWith("#"))
    .map((line) => line.trim().split(/\s{2,}/u));
}

/** The cell under `column` of the one table in `lines`, in the row whose first cells are `keys`. */
export function cellAt(
  lines: readonly string[],
  column: string,
  ...keys: string[]
): string | undefined {
  const [header = []] = tableRows(lines);
  const index = header.indexOf(column);
  if (index === -1) throw new Error(`the table has no column ${column}`);
  const body = lines.filter((line) => line.trim() !== "" && !line.startsWith("#")).slice(1);
  return rowAt(body, ...keys)?.[index];
}

/** The cells, separated by two or more spaces, of the first line of `lines` whose first cells are `keys`. */
export function rowAt(lines: readonly string[], ...keys: string[]): string[] | undefined {
  return lines
    .map((line) => line.trim().split(/\s{2,}/u))
    .find((cells) => keys.every((key, index) => cells[index] === key));
}

/** A log ratio's printed percentage of b over a, as the estimates tables print it. */
export function ratioPercent(logRatio: number): string {
  return signedPercent(Math.exp(logRatio) - 1);
}

/** The lines of the table under the `#` heading that names `title`. */
export function tableOf(lines: readonly string[], title: string): string[] {
  const start = lines.findIndex((line) => line.startsWith("#") && line.includes(title));
  if (start === -1) throw new Error(`no table headed ${title}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("#"));
  return end === -1 ? rest : rest.slice(0, end);
}
