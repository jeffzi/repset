/**
 * Prints the tables of a calls-per-sample comparison that `count.ts` kept: its readings compared
 * count by count, and the rounds set aside for their end load. The module comment of `count.ts`
 * describes each table.
 */
import { ALPHA, hodgesLehmann, signedRankP } from "../../../src/judge.js";
import { medianOf } from "../../../src/run.js";
import { valueAt } from "../../../src/utils.js";
import { percentOf } from "../../percent.js";
import { rightAligned } from "../layout.js";
import { TRIES_PER_RUN } from "./accepted-runs.js";
import { intervalAt, NOT_AVAILABLE, percent, pText, standardDeviation } from "./report.js";

export const TABLES = ["counts", "ratios", "rounds", "rejected"] as const;

export type TableName = (typeof TABLES)[number];

/** The half-width a "no effect" claim needs its interval within. */
export const MARGIN = 0.01;

export interface Reading {
  readonly round: number;
  readonly count: number;
  /** Nanoseconds per call. */
  readonly median: number;
  /** The clock steps the median sample spans: the count times the median, over the clock step. */
  readonly clockSteps: number;
}

/** One try of a round, as the header names it. */
export interface RoundTry {
  readonly round: number;
  readonly attempt: number;
  readonly startLoad: string;
  readonly endLoad: string;
}

/**
 * A header line naming one try of a round: its round, try, start load and end load. It must end at
 * the end load: a line that goes on with `, stopped` names a try a signal stopped, which was judged
 * neither accepted nor rejected.
 */
const TRY_LINE = /^# round (\d+), try (\d+): .*, start load (\S+), end load (\S+)$/gmu;

/** Every try of a round that `header` names as judged, not stopped, in the order it names them. */
export function triesOf(header: string): RoundTry[] {
  return [...header.matchAll(TRY_LINE)].map(([, round, attempt, startLoad, endLoad]) => ({
    round: Number(round),
    attempt: Number(attempt),
    startLoad: startLoad ?? "absent",
    endLoad: endLoad ?? "absent",
  }));
}

/** What a directory keeps: every accepted process's reading, and every try its header names as judged. */
export interface KeptComparison {
  readonly readings: readonly Reading[];
  readonly tries: readonly RoundTry[];
}

/** A count's readings over the largest count's, round by round. */
interface Comparison {
  readonly count: number;
  readonly logRatios: readonly number[];
  readonly estimate: number;
  /** `undefined` when the rounds are too few for an interval at `level`. */
  readonly interval: readonly [number, number] | undefined;
  readonly level: number;
}

/** Each count's readings in round order, the counts ascending. */
function byCount(readings: readonly Reading[]): (readonly Reading[])[] {
  const counts = [...new Set(readings.map(({ count }) => count))].toSorted(
    (left, right) => left - right,
  );
  return counts.map((count) =>
    readings
      .filter((reading) => reading.count === count)
      .toSorted((left, right) => left.round - right.round),
  );
}

/**
 * Compares each count but the largest with the largest, round by round.
 *
 * @param groups - Each count's readings in round order, the counts ascending, every count read in
 *   every round.
 * @returns One comparison per count but the largest, ascending.
 * @throws RangeError When `groups` is empty, or the largest count has fewer readings than another.
 */
function comparisonsOf(groups: readonly (readonly Reading[])[]): Comparison[] {
  const largest = valueAt(groups, groups.length - 1);
  const others = groups.slice(0, -1);
  const level = 1 - ALPHA / others.length;
  return others.map((group) => {
    const logRatios = group.map((reading, index) =>
      Math.log(reading.median / valueAt(largest, index).median),
    );
    return {
      count: valueAt(group, 0).count,
      logRatios,
      estimate: hodgesLehmann(logRatios),
      interval: intervalAt(logRatios, others.length),
      level,
    };
  });
}

function countsTable(groups: readonly (readonly Reading[])[]): string[] {
  const rounds = valueAt(groups, 0).length;
  return rightAligned(
    `# each count's processes over ${String(rounds)} rounds`,
    ["count", "processes", "median ns/call", "log spread", "distinct medians", "clock steps"],
    groups.map((group) => {
      const medians = group.map(({ median }) => median);
      return [
        String(valueAt(group, 0).count),
        String(group.length),
        medianOf(medians).toFixed(2),
        medians.length > 1
          ? percentOf(standardDeviation(medians.map((median) => Math.log(median))), 2)
          : NOT_AVAILABLE,
        String(new Set(medians).size),
        medianOf(group.map(({ clockSteps }) => clockSteps)).toFixed(1),
      ];
    }),
  );
}

function ratiosTable(largest: number, comparisons: readonly Comparison[]): string[] {
  return rightAligned(
    `# each count over ${String(largest)}: Hodges–Lehmann ratio, exact interval, signed-rank p`,
    ["count", `ratio to ${String(largest)}`, "low", "high", "level", "p"],
    comparisons.map(({ count, logRatios, estimate, interval, level }) => [
      String(count),
      percent(estimate),
      ...(interval?.map(percent) ?? [NOT_AVAILABLE, NOT_AVAILABLE]),
      percentOf(level, 1),
      pText(signedRankP(logRatios)),
    ]),
  );
}

/** The half-width of an interval of log ratios, read as ratios: half its high less its low. */
function halfWidthOf(interval: readonly [number, number]): number {
  return (Math.exp(interval[1]) - Math.exp(interval[0])) / 2;
}

/**
 * The fewest rounds at which a half-width reached over `rounds` fits {@link MARGIN}, the half-width
 * scaled by √(rounds run ÷ rounds).
 *
 * @param rounds - The rounds run.
 * @param halfWidth - The half-width they reached, as a ratio.
 * @returns The rounds, at least 1.
 */
function roundsForMargin(rounds: number, halfWidth: number): number {
  return Math.max(1, Math.ceil(rounds * (halfWidth / MARGIN) ** 2));
}

/**
 * Prints how far a comparison's interval is from fitting {@link MARGIN}.
 *
 * @param rounds - The rounds the comparison ran.
 * @param interval - Its interval of log ratios, or `undefined` when the rounds are too few for one.
 * @returns The half-width cell, then the cell of the rounds that fit the margin, both
 *   {@link NOT_AVAILABLE} without an interval.
 */
export function marginCells(
  rounds: number,
  interval: readonly [number, number] | undefined,
): string[] {
  if (interval === undefined) return [NOT_AVAILABLE, NOT_AVAILABLE];
  const halfWidth = halfWidthOf(interval);
  return [percentOf(halfWidth, 2), String(roundsForMargin(rounds, halfWidth))];
}

function roundsTable(comparisons: readonly Comparison[]): string[] {
  return rightAligned(
    `# the rounds each comparison needs for its interval to fit the ${percentOf(MARGIN, 0)} margin`,
    ["count", "rounds run", "margin", "half-width", "rounds for margin"],
    comparisons.map(({ count, logRatios, interval }) => [
      String(count),
      String(logRatios.length),
      percentOf(MARGIN, 2),
      ...marginCells(logRatios.length, interval),
    ]),
  );
}

/** The last try of each accepted round the header names, by round. */
function lastAttempts(
  accepted: ReadonlySet<number>,
  tries: readonly RoundTry[],
): Map<number, number> {
  const last = new Map<number, number>();
  for (const { round, attempt } of tries) {
    if (accepted.has(round)) last.set(round, Math.max(last.get(round) ?? 0, attempt));
  }
  return last;
}

function rejectedSection(rejected: readonly RoundTry[]): string[] {
  return rightAligned(
    "# rounds rejected for their end load: each try's start and end one-minute load",
    ["round", "try", "start load", "end load"],
    rejected.map(({ round, attempt, startLoad, endLoad }) => [
      String(round),
      String(attempt),
      startLoad,
      endLoad,
    ]),
  );
}

function lostSection(lost: readonly (readonly [number, readonly RoundTry[]])[]): string[] {
  return rightAligned(
    `# rounds lost after ${String(TRIES_PER_RUN)} rejected tries: each try's start/end load`,
    ["round", "loads"],
    lost.map(([round, roundTries]) => [
      String(round),
      roundTries.map(({ startLoad, endLoad }) => `${startLoad}/${endLoad}`).join(", "),
    ]),
  );
}

/**
 * Lists each try rejected for its end load, and each round lost after {@link TRIES_PER_RUN} of
 * them, with each try's start and end load.
 *
 * @param accepted - The accepted rounds.
 * @param tries - Every try the header names as judged.
 * @returns The lines; none when no try was rejected.
 */
export function rejectedTable(accepted: ReadonlySet<number>, tries: readonly RoundTry[]): string[] {
  const lastAccepted = lastAttempts(accepted, tries);
  const setAside = tries.filter(
    ({ round, attempt }) => !accepted.has(round) || attempt < (lastAccepted.get(round) ?? 0),
  );
  const lost = [...Map.groupBy(setAside, ({ round }) => round)].filter(
    ([round, roundTries]) => !accepted.has(round) && roundTries.length >= TRIES_PER_RUN,
  );
  const lostRounds = new Set(lost.map(([round]) => round));
  const rejected = setAside.filter(({ round }) => !lostRounds.has(round));
  const lines = rejected.length > 0 ? rejectedSection(rejected) : [];
  if (lost.length === 0) return lines;
  return lines.length > 0 ? [...lines, "", ...lostSection(lost)] : lostSection(lost);
}

/**
 * Prints each table of what a directory keeps.
 *
 * @param kept - Every accepted process's reading, every count read in every accepted round, and
 *   every try the header names as judged.
 * @returns Each table's printer by name; one prints no line when it has none.
 */
export function tablesOf(kept: KeptComparison): Record<TableName, () => string[]> {
  const groups = byCount(kept.readings);
  const comparisons = comparisonsOf(groups);
  const largest = valueAt(valueAt(groups, groups.length - 1), 0).count;
  return {
    counts: () => countsTable(groups),
    ratios: () => ratiosTable(largest, comparisons),
    rounds: () => roundsTable(comparisons),
    rejected: () => rejectedTable(new Set(kept.readings.map(({ round }) => round)), kept.tries),
  };
}
