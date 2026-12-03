import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { join } from "node:path";

import type { ReadReport } from "../../scripts/design/contests/report.js";
import type { ContestPair, Report } from "../../src/report.js";
import { ROOT } from "./fixture-path.js";
import { temporaryProject } from "./temporary-dir.js";

/** Runs the contest script `script` with `args` from the repository root. */
export function runScript(script: string, args: readonly string[]): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", `scripts/design/contests/${script}`, ...args],
    { cwd: ROOT, encoding: "utf8" },
  );
}

/** The first line of `text`. */
export function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

/** The path of a fresh file `kiwi.json` holding `report` as JSON. */
export function reportFile(report: Report): string {
  return join(
    temporaryProject("design-contests-", { "kiwi.json": JSON.stringify(report) }),
    "kiwi.json",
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

/** `rows` in one fixed order, so two lists of the same rows compare equal. */
export function sortedRows(rows: readonly (readonly string[])[]): string[] {
  return rows.map((row) => row.join("\t")).toSorted((left, right) => left.localeCompare(right));
}

/** The cell under `column` of the one table in `lines`, in the row whose first cells are `keys`. */
export function cellAt(
  lines: readonly string[],
  column: string,
  ...keys: string[]
): string | undefined {
  const [header = [], ...rows] = tableRows(lines);
  const row = rows.find((cells) => keys.every((key, index) => cells[index] === key));
  return row?.[header.indexOf(column)];
}

/** The lines of the table under the `#` heading that names `title`. */
export function tableOf(lines: readonly string[], title: string): string[] {
  const start = lines.findIndex((line) => line.startsWith("#") && line.includes(title));
  if (start === -1) throw new Error(`no table headed ${title}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("#"));
  return end === -1 ? rest : rest.slice(0, end);
}
