/**
 * The analysis of a timing loop variants series, `timing-loop-variants.ts`: the readings of
 * variants of repset's timing loop, one of them repset's own, one fresh process per variant each
 * round, so a round's readings pair across variants. It prints three tables, and a fourth for a
 * measure whose processes keep their body run:
 *
 * - `processes`: per body, runtime and variant, the processes that read, their median reading in
 *   nanoseconds per call, and the slow ones: those more than 10 % above the fastest process of that
 *   body and runtime over every variant. For a measure whose processes keep their body run, also the
 *   median of their means per call, beside the median reading.
 * - `estimates`: per body, runtime and variant other than repset's, one of the `m` comparisons, the
 *   Hodges–Lehmann ratio of the variant over repset's from the per-round log ratios, with its exact
 *   signed-rank interval at the joint level `1 − 0.05 / m`.
 * - `slow counts`: per comparison, the two slow counts, the two-sided p of Fisher's exact test on
 *   them, its power at `0.05 / m` with the two slow shares read over the rounds run, and the fewest
 *   rounds that would give it 80 % power at those shares, printed as `>200` when 200 rounds, the
 *   most it tries, do not.
 * - `discards`: per body, runtime and variant, the processes that read and how many of them discarded
 *   a timing attempt.
 *
 * The comparisons take two tables, so that each line stays within 100 characters.
 *
 * A side with no reading prints `n/a` for what it cannot give, as does an interval over too few
 * paired rounds for its level.
 *
 * `top-level-await.ts` prints this module's processes table and builds its own comparisons from
 * the cells, paired log ratios and intervals here.
 */
import { ALPHA, fewestRepetitions, hodgesLehmann, signedRankInterval } from "../../../src/judge.js";
import { valueAt } from "../../../src/utils.js";
import { medianText, NOT_AVAILABLE, percent, pText } from "../contests/report.js";
import { binomialMasses } from "../contests/share-bound.js";
import { aligned } from "../layout.js";
import { MOST_ROUNDS } from "./process-rounds.js";

/** What a process keeps of its body run beside its reading. */
export interface BodyRun {
  /** The body's mean time per call, in nanoseconds. */
  readonly mean: number;
  /** The timing attempts taken, the kept one included: above 1 when any was discarded. */
  readonly timingAttemptCount: number;
}

/** One process's reading of one variant: nanoseconds per call, or `null` on failure. */
export interface VariantReading {
  readonly body: string;
  readonly runtime: string;
  readonly variant: string;
  readonly round: number;
  readonly reading: number | null;
  /** Set for a measure whose processes keep their body run, `null` when the process failed. */
  readonly bodyRun?: BodyRun | null | undefined;
}

/** One side's slow processes out of the processes that read. */
export interface SlowCount {
  readonly slow: number;
  readonly processes: number;
}

/** A process is slow above this multiple of the fastest process of its body and runtime. */
const SLOW_FACTOR = 1.1;

/** The power `roundsForPower` looks for. */
const TARGET_POWER = 0.8;

/**
 * The most rounds `roundsForPower` tries: twice the most a series takes, so a count the probe
 * cannot reach still reads as how far out of reach it is. The power at every round count up to it
 * is computed once per process and takes about a second.
 */
export const ROUNDS_CAP = 2 * MOST_ROUNDS;

/**
 * The relative margin within which a table counts as exactly as likely as the observed one, as
 * scipy's `fisher_exact` sets it: two tables equally likely in exact arithmetic can differ in their
 * last bits once computed.
 */
const TIE_TOLERANCE = 1 + 1e-7;

const logFactorials = [0];

function logFactorial(n: number): number {
  for (let k = logFactorials.length; k <= n; k++) {
    logFactorials.push(valueAt(logFactorials, k - 1) + Math.log(k));
  }
  return valueAt(logFactorials, n);
}

function logChoose(n: number, k: number): number {
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/** How many of the ascending `sorted` values are at most `bound`. */
function countAtMost(sorted: readonly number[], bound: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (valueAt(sorted, middle) <= bound) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Fisher's two-sided p for every 2×2 table with the given margins: the chance, under the
 * null with both margins fixed, of a table at most as likely as that one.
 *
 * @param first - The first row's size.
 * @param second - The second row's size.
 * @param slow - The slow count over both rows.
 * @returns `fewest`, the first row's fewest slow the margins allow, and `ps`, the p of each
 *   first-row slow count from `fewest` on.
 */
function twoSidedPs(first: number, second: number, slow: number): { fewest: number; ps: number[] } {
  const fewest = Math.max(0, slow - second);
  const most = Math.min(first, slow);
  const total = logChoose(first + second, slow);
  const masses = Array.from({ length: most - fewest + 1 }, (_, index) =>
    Math.exp(logChoose(first, fewest + index) + logChoose(second, slow - fewest - index) - total),
  );
  const ascending = masses.toSorted((left, right) => left - right);
  const cumulative: number[] = [];
  let sum = 0;
  for (const mass of ascending) {
    sum += mass;
    cumulative.push(sum);
  }
  const ps = masses.map((mass) =>
    Math.min(1, valueAt(cumulative, countAtMost(ascending, mass * TIE_TOLERANCE) - 1)),
  );
  return { fewest, ps };
}

/**
 * Fisher's exact test on two slow counts: the two-sided p of the 2×2 table slow or not by side.
 *
 * @param a - One side's count.
 * @param b - The other side's count.
 * @returns The p value.
 * @throws RangeError When a count's slow processes exceed its processes.
 */
export function fisherExactP(a: SlowCount, b: SlowCount): number {
  const { fewest, ps } = twoSidedPs(a.processes, b.processes, a.slow + b.slow);
  return valueAt(ps, a.slow - fewest);
}

/** Per round count, Fisher's p of each table of two rows that size, at `k1 · (rounds + 1) + k2`. */
const equalRowPs = new Map<number, Float64Array>();

function psAt(rounds: number): Float64Array {
  const cached = equalRowPs.get(rounds);
  if (cached !== undefined) return cached;
  const ps = new Float64Array((rounds + 1) ** 2);
  for (let slow = 0; slow <= 2 * rounds; slow++) {
    const { fewest, ps: ofSlow } = twoSidedPs(rounds, rounds, slow);
    for (const [index, p] of ofSlow.entries()) {
      const k1 = fewest + index;
      ps[k1 * (rounds + 1) + slow - k1] = p;
    }
  }
  equalRowPs.set(rounds, ps);
  return ps;
}

/**
 * The power of Fisher's two-sided exact test on two slow counts, each drawn as Binomial(`rounds`,
 * its share): the chance its p is at or under `level`.
 *
 * @param shareA - One side's chance of a slow process.
 * @param shareB - The other side's chance of a slow process.
 * @param rounds - The processes each side runs.
 * @param level - The p at or under which the test rejects.
 * @returns The power.
 */
export function fisherPower(shareA: number, shareB: number, rounds: number, level: number): number {
  const ps = psAt(rounds);
  const massesA = binomialMasses(rounds, shareA);
  const massesB = binomialMasses(rounds, shareB);
  let power = 0;
  for (const [k1, massA] of massesA.entries()) {
    for (const [k2, massB] of massesB.entries()) {
      if (valueAt(ps, k1 * (rounds + 1) + k2) <= level) power += massA * massB;
    }
  }
  return power;
}

/**
 * The fewest rounds at which Fisher's test on two slow counts reaches 80 % power, as `fisherPower`
 * reads it. The power is not monotone in the rounds, so a count above the one returned can fall
 * short again.
 *
 * @param shareA - One side's chance of a slow process.
 * @param shareB - The other side's chance of a slow process.
 * @param level - The p at or under which the test rejects.
 * @returns The rounds, or `undefined` when no count up to and including `ROUNDS_CAP` reaches the
 *   power, as equal shares never do.
 */
export function roundsForPower(shareA: number, shareB: number, level: number): number | undefined {
  for (let rounds = 1; rounds <= ROUNDS_CAP; rounds++) {
    if (fisherPower(shareA, shareB, rounds, level) >= TARGET_POWER) return rounds;
  }
  return undefined;
}

/** The readings of one body on one runtime, by variant in the order they first appear. */
export interface Cell {
  readonly body: string;
  readonly runtime: string;
  readonly variants: ReadonlyMap<string, readonly VariantReading[]>;
  readonly fastest: number;
}

function readValues(readings: readonly VariantReading[]): number[] {
  return readings.flatMap(({ reading }) => (reading === null ? [] : [reading]));
}

/** Groups readings by body and runtime, in the order each pair first appears. */
export function cellsOf(readings: readonly VariantReading[]): Cell[] {
  const groups = Map.groupBy(readings, ({ body, runtime }) => JSON.stringify([body, runtime]));
  return [...groups.values()].map((group) => {
    const { body, runtime } = valueAt(group, 0);
    const variants = Map.groupBy(group, ({ variant }) => variant);
    return { body, runtime, variants, fastest: Math.min(...readValues(group)) };
  });
}

function slowCount(cell: Cell, variant: string): SlowCount {
  const values = readValues(cell.variants.get(variant) ?? []);
  const slow = values.filter((value) => value > cell.fastest * SLOW_FACTOR).length;
  return { slow, processes: values.length };
}

function bodyRunsOf(readings: readonly VariantReading[]): BodyRun[] {
  return readings.flatMap(({ bodyRun }) =>
    bodyRun === null || bodyRun === undefined ? [] : [bodyRun],
  );
}

/** Whether the processes in `cells` keep their body run, as a failed one's `null` says too. */
function keepBodyRuns(cells: readonly Cell[]): boolean {
  return cells.some(({ variants }) =>
    [...variants.values()].flat().some(({ bodyRun }) => bodyRun !== undefined),
  );
}

/**
 * The processes table: per body, runtime and variant, the processes, their median, the median of
 * their means when they keep their body run, and the slow ones.
 *
 * @param cells - The readings by body and runtime.
 * @returns The table's lines.
 */
export function processesTable(cells: readonly Cell[]): string[] {
  const withMeans = keepBodyRuns(cells);
  const rows = cells.flatMap((cell) =>
    [...cell.variants].map(([variant, readings]) => {
      const values = readValues(readings);
      const means = bodyRunsOf(readings).map(({ mean }) => mean);
      const { slow } = slowCount(cell, variant);
      return [cell.body, cell.runtime, variant, String(values.length)].concat(
        medianText(values, 2),
        withMeans ? medianText(means, 2) : [],
        String(slow),
      );
    }),
  );
  const figures = withMeans ? "medians" : "median";
  const columns = ["median", ...(withMeans ? ["mean"] : []), "slow"];
  return [
    `# processes: ${figures} in ns per call; slow: over 10 % above the body and runtime's fastest`,
    ...aligned(["body", "runtime", "variant", "processes", ...columns], rows),
  ];
}

/**
 * The discards table: per body, runtime and variant, the processes that read and those that
 * discarded a timing attempt.
 *
 * @param cells - The readings by body and runtime.
 * @returns The table's lines, none when the processes keep no body run.
 */
function discardsTable(cells: readonly Cell[]): string[] {
  if (!keepBodyRuns(cells)) return [];
  const rows = cells.flatMap(({ body, runtime, variants }) =>
    [...variants].map(([variant, readings]) => {
      const bodyRuns = bodyRunsOf(readings);
      const discarded = bodyRuns.filter(({ timingAttemptCount }) => timingAttemptCount > 1).length;
      return [body, runtime, variant, String(bodyRuns.length), String(discarded)];
    }),
  );
  return [
    "# discards: the processes that discarded a timing attempt",
    ...aligned(["body", "runtime", "variant", "processes", "discarded"], rows),
  ];
}

/** The log ratios of `variant` over `repset`, one per round where both read. */
export function pairedLogRatios(
  variant: readonly VariantReading[],
  repset: readonly VariantReading[],
): number[] {
  const repsetAt = new Map(repset.map(({ round, reading }) => [round, reading]));
  return variant.flatMap(({ round, reading }) => {
    const base = repsetAt.get(round);
    return reading === null || base === null || base === undefined
      ? []
      : [Math.log(reading / base)];
  });
}

/**
 * The exact signed-rank interval of the log ratios at the level `1 − ALPHA / pairCount`, as the
 * judge splits `ALPHA` over a contest's pairs.
 *
 * @param logRatios - The paired rounds' log ratios.
 * @param pairCount - How many comparisons share `ALPHA`.
 * @returns The interval, or `undefined` when the rounds are fewer than the judge's
 *   `fewestRepetitions` for that many pairs.
 */
export function intervalAt(
  logRatios: readonly number[],
  pairCount: number,
): readonly [number, number] | undefined {
  return logRatios.length >= fewestRepetitions(pairCount)
    ? signedRankInterval(logRatios, 1 - ALPHA / pairCount)
    : undefined;
}

/** One comparison: a variant other than repset's in one cell, out of `comparisons` printed. */
interface Comparison {
  readonly cell: Cell;
  readonly variant: string;
  readonly repset: string;
  readonly comparisons: number;
}

/** The estimates row: the variant's ratio over repset's and its interval at the joint level. */
function estimateRow({ cell, variant, repset, comparisons }: Comparison): string[] {
  const logs = pairedLogRatios(cell.variants.get(variant) ?? [], cell.variants.get(repset) ?? []);
  const interval = intervalAt(logs, comparisons)?.map(percent) ?? [NOT_AVAILABLE, NOT_AVAILABLE];
  const ratio = logs.length === 0 ? NOT_AVAILABLE : percent(hodgesLehmann(logs));
  return [cell.body, cell.runtime, variant, ratio, ...interval];
}

/**
 * The slow counts row: both counts, Fisher's p on them, its power and the rounds 80 % needs, over
 * `ROUNDS_CAP` when the cap falls short.
 */
function slowCountRow({ cell, variant, repset, comparisons }: Comparison): string[] {
  const level = ALPHA / comparisons;
  const a = slowCount(cell, variant);
  const b = slowCount(cell, repset);
  const ran = [...(cell.variants.get(variant) ?? []), ...(cell.variants.get(repset) ?? [])];
  const rounds = new Set(ran.map(({ round }) => round)).size;
  const counted = a.processes > 0 && b.processes > 0;
  const [shareA, shareB] = [a.slow / a.processes, b.slow / b.processes];
  return [
    cell.body,
    cell.runtime,
    variant,
    `${a.slow} of ${a.processes}`,
    `${b.slow} of ${b.processes}`,
    counted ? pText(fisherExactP(a, b)) : NOT_AVAILABLE,
    counted ? fisherPower(shareA, shareB, rounds, level).toFixed(3) : NOT_AVAILABLE,
    counted ? String(roundsForPower(shareA, shareB, level) ?? `>${ROUNDS_CAP}`) : NOT_AVAILABLE,
  ];
}

/** The estimates and slow counts tables of every variant other than `repset` in `cells`. */
function comparisonTables(
  cells: readonly Cell[],
  repset: string,
): Pick<AnalysisTables, "estimates" | "slowCounts"> {
  const others = (cell: Cell): string[] =>
    [...cell.variants.keys()].filter((variant) => variant !== repset);
  const count = cells.reduce((sum, cell) => sum + others(cell).length, 0);
  const comparisons: Comparison[] = cells.flatMap((cell) =>
    others(cell).map((variant) => ({ cell, variant, repset, comparisons: count })),
  );
  const joint = `${ALPHA}/${comparisons.length}`;
  return {
    estimates: [
      `# estimates over ${repset}: ratio over the paired rounds, interval at joint level 1 − ${joint}`,
      ...aligned(
        ["body", "runtime", "variant", "ratio", "low", "high"],
        comparisons.map(estimateRow),
      ),
    ],
    slowCounts: [
      `# slow counts against ${repset}: Fisher's p, power at ${joint}, rounds for 80 % power`,
      ...aligned(
        ["body", "runtime", "variant", "slow", "repset", "p", "power", "rounds"],
        comparisons.map(slowCountRow),
      ),
    ],
  };
}

/** The analysis of a measure's readings, one table's lines per field. */
interface AnalysisTables {
  readonly processes: string[];
  readonly estimates: string[];
  readonly slowCounts: string[];
  /** No line when the processes keep no body run. */
  readonly discards: string[];
}

/**
 * Lays out the analysis of a measure's readings: the processes table, then the estimates and the
 * slow counts of every other variant against repset's own, and the discards table.
 *
 * @param readings - Every process's reading, failed ones included.
 * @param repset - The variant that is repset's own loop, which every other variant is compared
 *   with.
 * @returns The lines of each table.
 */
export function analysisTables(
  readings: readonly VariantReading[],
  repset: string,
): AnalysisTables {
  const cells = cellsOf(readings);
  return {
    processes: processesTable(cells),
    ...comparisonTables(cells, repset),
    discards: discardsTable(cells),
  };
}
