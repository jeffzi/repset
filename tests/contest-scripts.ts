import type { ReadReport } from "../scripts/design/contests/report.js";
import { signedPercent } from "../scripts/percent.js";
import type { Contest, ContestPair, MeasuredResult, Report, Result } from "../src/report.js";
import { runtimeOf } from "./fake-children.js";
import { contender, contenderOver, contest, onRuntime, type Runtime } from "./report-results.js";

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

/** One A/A cell: a contest's entry and its two contenders' results. */
export interface Cell {
  readonly results: readonly [MeasuredResult, MeasuredResult];
  readonly entry: Contest;
}

/** How a cell is built: its contest, runtime, order, timer resolution, the command's pairs, a's median and the two contenders' keys. */
interface CellOptions {
  readonly name?: string;
  readonly runtime?: Runtime;
  readonly bFirst?: boolean;
  readonly resolution?: number;
  readonly pairs?: readonly ContestPair[];
  readonly base?: number;
  readonly keys?: readonly [string, string];
}

/** A cell, its contenders keyed a and b unless told, whose b reads a's median (100 ns unless told) times e to each of `ratios`, one repetition per ratio, a first unless told. */
export function cellOf(ratios: readonly number[], options: CellOptions = {}): Cell {
  const {
    name = CONTEST,
    runtime = "node",
    bFirst = false,
    resolution,
    pairs = [],
    base = 100,
    keys = ["a", "b"],
  } = options;
  const side = (key: string, median: (ratio: number) => number, ranFirst: boolean) => {
    const processes = ratios.map((ratio, index) => ({
      repetition: index + 1,
      order: ranFirst ? 1 : 2,
      median: median(ratio),
    }));
    const result = contenderOver(name, key, nonEmpty(processes), { resolution });
    return { ...result, runtime: runtimeOf(runtime) };
  };
  const a = side(keys[0], () => base, !bFirst);
  const b = side(keys[1], (ratio) => base * Math.exp(ratio), bFirst);
  const contenders = [contender(a.id, base), contender(b.id, base)];
  const entry = { ...contest(name, ratios.length, contenders, pairs), runtime: runtimeOf(runtime) };
  return { results: [a, b], entry };
}

/** `cell` as it would read run on `runtime`. */
export function cellOn({ results: [a, b], entry }: Cell, runtime: Result["runtime"]): Cell {
  return {
    results: [onRuntime(a, runtime), onRuntime(b, runtime)],
    entry: onRuntime(entry, runtime),
  };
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
