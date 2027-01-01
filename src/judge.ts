/**
 * Contest judgment: the entry of a contest, its contenders ranked and paired by the signed-rank
 * test on their timed repetitions, and the statistics it runs on: the exact signed-rank test, its
 * Hodges–Lehmann estimate and interval, and Holm's correction.
 *
 * Why each rule and constant here is what it is, and when to measure it again:
 * `docs/design/contests.md`.
 */
import type { MeasuredTime } from "./child-protocol.js";
import type {
  CaseMeasurement,
  Contest,
  ContestContender,
  ContestPair,
  HeadlineTime,
  MeasuredResult,
  Result,
} from "./report.js";
import { pairsOf, quantile, valueAt } from "./utils.js";

/** The significance level of a contest's family of pairs. */
export const ALPHA = 0.05;

/**
 * The null distribution of the sum of the positive weights when each weight's sign is a fair coin
 * flip. Each weight halves the probabilities so far, and halving a double is exact, so the
 * probabilities are the exact counts of sign assignments over 2^n for as many weights as a double
 * holds those counts exactly, and the sum cannot overflow at any count.
 *
 * @param weights - Nonnegative integer weights.
 * @returns `mass[t]`, the probability that the positive weights sum to `t`.
 */
function nullDistribution(weights: readonly number[]): number[] {
  let mass = [1];
  for (const weight of weights) {
    const share = mass.map((probability) => probability / 2);
    const next = [...share, ...Array.from({ length: weight }, () => 0)];
    for (const [sum, probability] of share.entries())
      next[sum + weight] = valueAt(next, sum + weight) + probability;
    mass = next;
  }
  return mass;
}

/**
 * Ranks magnitudes from 1, equal magnitudes sharing their average rank, then doubles every rank so
 * an average of two ranks stays an integer.
 *
 * @param magnitudes - The magnitudes to rank.
 * @returns Each magnitude's doubled rank, in the input's order.
 */
function doubledRanks(magnitudes: readonly number[]): number[] {
  const ascending = magnitudes.toSorted((left, right) => left - right);
  // The first and last rank of a run of equal magnitudes sum to its doubled average rank.
  return magnitudes.map(
    (magnitude) => ascending.indexOf(magnitude) + 1 + (ascending.lastIndexOf(magnitude) + 1),
  );
}

/**
 * The two-sided exact signed-rank p value. Zero differences are dropped, and equal magnitudes
 * share their average rank; the null distribution is the exact one of those ranks.
 *
 * The null distribution is symmetric, so the tail at or below the smaller of the two signed rank
 * sums is the smaller tail. Only that one is summed, from 0 up: past 53 differences a tail's sum
 * rounds by its order, and summing either tail would let the signs change the last digits.
 *
 * @param differences - The paired differences.
 * @returns The p value, 1 when no difference is nonzero, and the same when every sign flips.
 */
export function signedRankP(differences: readonly number[]): number {
  const nonzero = differences.filter((difference) => difference !== 0);
  if (nonzero.length === 0) return 1;
  const ranks = doubledRanks(nonzero.map((difference) => Math.abs(difference)));
  const positive = ranks.reduce(
    (sum, rank, index) => (valueAt(nonzero, index) > 0 ? sum + rank : sum),
    0,
  );
  const mass = nullDistribution(ranks);
  const total = mass.length - 1;
  let tail = 0;
  for (const probability of mass.slice(0, Math.min(positive, total - positive) + 1))
    tail += probability;
  return Math.min(1, 2 * tail);
}

/** The Walsh averages `(d_i + d_j) / 2`, `i ≤ j`, of `differences`, ascending. */
function walshAverages(differences: readonly number[]): number[] {
  const averages: number[] = [];
  for (const [index, left] of differences.entries()) {
    for (const right of differences.slice(index)) averages.push((left + right) / 2);
  }
  return averages.toSorted((left, right) => left - right);
}

/**
 * The Hodges–Lehmann estimate: the median of the Walsh averages of every difference, zeros
 * included.
 *
 * @param differences - The paired differences.
 * @returns The estimate.
 * @throws RangeError When `differences` is empty.
 */
export function hodgesLehmann(differences: readonly number[]): number {
  return quantile(walshAverages(differences), 0.5);
}

/**
 * The exact confidence interval of the Hodges–Lehmann estimate: the Walsh averages of rank `C` and
 * `M + 1 − C` among the `M` of every difference, zeros included, where `C` is the largest count
 * with `2 · P(T ≤ C − 1) ≤ 1 − level` under the untied null of the signed-rank statistic `T` for
 * that many differences. Tied magnitudes keep the untied null.
 *
 * @param differences - The paired differences.
 * @param level - The confidence level, as 0.95 for 95%.
 * @returns The interval's low and high ends.
 * @throws RangeError When no Walsh average reaches `level`: too few differences for it.
 */
export function signedRankInterval(
  differences: readonly number[],
  level: number,
): readonly [number, number] {
  let critical = 0;
  let cumulative = 0;
  for (const probability of nullDistribution(Array.from(differences, (_, index) => index + 1))) {
    cumulative += probability;
    if (2 * cumulative > 1 - level) break;
    critical += 1;
  }
  if (critical === 0) {
    throw new RangeError(
      `no interval reaches level ${level} with ${differences.length} differences`,
    );
  }
  const averages = walshAverages(differences);
  return [valueAt(averages, critical - 1), valueAt(averages, averages.length - critical)];
}

/**
 * Holm's adjusted p values: over the raw p values in ascending order, each one times the count of
 * p values from it to the largest, raised to the largest adjusted value before it and capped at 1.
 *
 * @param pValues - The raw p values of one family.
 * @returns The adjusted p values, in the input's order.
 */
export function holm(pValues: readonly number[]): number[] {
  const ordered = [...pValues.keys()].toSorted(
    (left, right) => valueAt(pValues, left) - valueAt(pValues, right),
  );
  const adjusted = pValues.map(() => 1);
  let running = 0;
  for (const [step, index] of ordered.entries()) {
    const scaled = Math.min(1, (pValues.length - step) * valueAt(pValues, index));
    running = Math.max(running, scaled);
    adjusted[index] = running;
  }
  return adjusted;
}

/** How many timer resolutions per call a pair's ratio must clear past 1 to tell its contenders apart. */
const RESOLUTIONS = 1.25;

/** A measurement that timed its case. */
interface TimedMeasurement extends CaseMeasurement {
  readonly time: MeasuredTime;
}

/** A measured contender whose every measurement timed it, the only kind a contest is judged on. */
export interface TimedResult extends MeasuredResult {
  readonly time: HeadlineTime;
  readonly measurements: readonly [TimedMeasurement, ...TimedMeasurement[]];
}

/**
 * Whether `result` and each of its measurements hold a time.
 *
 * @param result - The measured contender.
 * @returns `true` when every one of its processes was timed.
 */
export function isTimed(result: MeasuredResult): result is TimedResult {
  return result.time !== null && result.measurements.every(({ time }) => time !== null);
}

/**
 * Whether one of `result`'s processes has a median time of 0, which has no logarithm and so leaves
 * its contest no ratio to judge.
 *
 * @param result - The measured contender.
 * @returns `true` when a timed measurement's median is 0, even if the headline median is not.
 */
export function hasZeroMedian(result: MeasuredResult): boolean {
  return result.measurements.some(({ time }) => time?.stats.median === 0);
}

/**
 * The fewest repetitions for which a two-sided signed-rank p can reach `ALPHA` split over
 * `pairCount` pairs: the smallest integer `n` with `2 / 2ⁿ ≤ ALPHA / pairCount`.
 *
 * @param pairCount - How many pairs share `ALPHA`.
 * @returns The fewest repetitions.
 */
export function fewestRepetitions(pairCount: number): number {
  return Math.ceil(Math.log2((2 * pairCount) / ALPHA));
}

/** Two contenders of a contest, the signed-rank test of their repetitions, and whom it proves faster. */
interface Verdict {
  readonly a: TimedResult;
  readonly b: TimedResult;
  readonly p: number;
  readonly pAdjusted: number;
  readonly faster: TimedResult | null;
  readonly tie: ContestPair["tie"];
}

/**
 * The log ratio of two medians. Only the larger over the smaller is divided, and the sign applied
 * after: `ln(4 / 5)` and `-ln(5 / 4)` round apart, which would rank equal gaps of opposite signs as
 * unequal. A difference of two logs can instead round one ratio differently at another scale.
 *
 * @param denominator - The median to divide by, above 0.
 * @param numerator - The median to divide, above 0.
 * @returns `ln(numerator / denominator)`, exactly negated when the two medians trade places.
 */
export function signedLogRatio(denominator: number, numerator: number): number {
  const size = Math.log(Math.max(numerator, denominator) / Math.min(numerator, denominator));
  return Math.sign(numerator - denominator) * size;
}

/**
 * The per-repetition `ln(median_b / median_a)` of two contenders that ran the same repetitions.
 *
 * @param a - The contender in the denominator.
 * @param b - The contender in the numerator.
 * @returns One log ratio per repetition, in repetition order.
 * @throws RangeError When a broken invariant has one contender run a repetition the other did not;
 *   the message names both contenders.
 */
export function logRatios(a: TimedResult, b: TimedResult): number[] {
  // Every process of a contest that formed ran in a numbered repetition, so `Number` changes none.
  const inOrder = ({ measurements }: TimedResult): TimedMeasurement[] =>
    measurements.toSorted((left, right) => Number(left.repetition) - Number(right.repetition));
  const denominators = inOrder(a);
  const numerators = inOrder(b);
  if (
    numerators.length !== denominators.length ||
    numerators.some(
      ({ repetition }, index) => repetition !== valueAt(denominators, index).repetition,
    )
  ) {
    throw new RangeError(`${a.id} and ${b.id} ran different repetitions`);
  }
  return numerators.map(({ time }, index) =>
    signedLogRatio(valueAt(denominators, index).time.stats.median, time.stats.median),
  );
}

/** A pair's ratio, the exp of the Hodges–Lehmann estimate of its per-repetition log ratios. */
function ratioOf(differences: readonly number[]): number {
  return Math.exp(hodgesLehmann(differences));
}

/**
 * Reads a pair's timer resolution per call, as a fraction of its time.
 *
 * @param a - One contender of the pair.
 * @param b - The other contender.
 * @returns The larger of both contenders' timer resolutions per call, over the smaller median.
 */
export function resolutionPerCall(a: TimedResult, b: TimedResult): number {
  return Math.max(a.time.resolution, b.time.resolution) / Math.min(a.time.median, b.time.median);
}

/**
 * Reads a pair's timer floor: the largest gap the contest ties on the timer.
 *
 * @param a - One contender of the pair.
 * @param b - The other contender.
 * @returns `RESOLUTIONS` times the pair's timer resolution per call, as a fraction.
 */
export function timerFloor(a: TimedResult, b: TimedResult): number {
  return RESOLUTIONS * resolutionPerCall(a, b);
}

/**
 * Reads the gap a log ratio stands for, whichever contender is faster.
 *
 * @param logRatio - The log ratio, `ln(b / a)`.
 * @returns `max(ratio, 1 / ratio) − 1`, as a fraction.
 */
export function gapOf(logRatio: number): number {
  return Math.exp(Math.abs(logRatio)) - 1;
}

/** Why a pair has no verdict, or `null` when it is proven; see `ContestPair.tie`. */
function tieOf(
  pAdjusted: number,
  estimate: number,
  a: TimedResult,
  b: TimedResult,
): ContestPair["tie"] {
  if (pAdjusted > ALPHA) return "repetitions";
  const withinTimer = gapOf(estimate) <= timerFloor(a, b);
  return withinTimer ? "timer" : null;
}

/**
 * Tests every pair of `measured`, adjusting the p values by Holm's over all of them.
 *
 * @param measured - The contenders that never failed.
 * @returns A verdict per pair; a pair is proven when its adjusted p is at most `ALPHA` and
 *   `max(ratio, 1 / ratio) − 1` exceeds `RESOLUTIONS` timer resolutions per call.
 * @throws RangeError When two contenders ran different repetitions, or Holm's correction returns
 *   fewer p values than it was given.
 */
function verdictsOf(measured: readonly TimedResult[]): Verdict[] {
  const tested = measured.flatMap((a, index) =>
    measured.slice(index + 1).map((b) => {
      const differences = logRatios(a, b);
      return { a, b, p: signedRankP(differences), estimate: hodgesLehmann(differences) };
    }),
  );
  const adjusted = holm(tested.map(({ p }) => p));
  return tested.map(({ a, b, p, estimate }, index) => {
    const pAdjusted = valueAt(adjusted, index);
    const tie = tieOf(pAdjusted, estimate, a, b);
    const winner = estimate > 0 ? a : b;
    return { a, b, p, pAdjusted, faster: tie === null ? winner : null, tie };
  });
}

/**
 * The pair of a verdict, `a` the earlier contender in `order`.
 *
 * @param verdict - The verdict.
 * @param order - The contest's contenders that never failed, sorted.
 * @param level - The interval's confidence level.
 * @returns The pair's ratio, interval and verdict.
 * @throws RangeError When the pair's contenders ran different repetitions, or a broken invariant
 *   leaves the pair too few repetitions for an interval at `level`.
 */
function pairOf(verdict: Verdict, order: readonly TimedResult[], level: number): ContestPair {
  const [a, b] =
    order.indexOf(verdict.a) < order.indexOf(verdict.b)
      ? [verdict.a, verdict.b]
      : [verdict.b, verdict.a];
  const differences = logRatios(a, b);
  const [low, high] = signedRankInterval(differences, level);
  return {
    a: a.id,
    b: b.id,
    ratio: ratioOf(differences),
    interval: [Math.exp(low), Math.exp(high)],
    p: verdict.p,
    pAdjusted: verdict.pAdjusted,
    faster: verdict.faster?.id ?? null,
    tie: verdict.tie,
  };
}

/** The entry of a contender, its `time`, `memory` and `retained` its result's. */
function contenderOf(
  result: Result,
  ratio: number | null = null,
  rank: number | null = null,
): ContestContender {
  const { id, time, memory, retained } = result;
  return { id, time, memory, retained, ratio, rank };
}

/**
 * Judges a contest from its contenders' results. A contest left with fewer than two contenders
 * that never failed, whose contenders were not timed, in which one of those that never failed has a
 * process with a median of 0, or whose repetitions `n` fail `2 / 2ⁿ ≤ 0.05 / pairs`, is not judged.
 *
 * @param results - The contest's results on one runtime, in the order they were emitted.
 * @returns The contest's entry; when it is not judged, its contenders hold their times, memory and
 *   retained bytes with a `null` rank and ratio, and its `pairs` is empty.
 * @throws RangeError When two timed contenders of a judged contest ran different repetitions, the
 *   message naming both, or when a broken invariant leaves a judged pair too few repetitions for its
 *   interval's level.
 */
export function contestOf(results: readonly [Result, ...Result[]]): Contest {
  const [{ name, runtime }] = results;
  const repetitionCount = Math.max(
    ...results.flatMap(({ measurements }) =>
      measurements.flatMap(({ repetition }) => (repetition === null ? [] : [repetition])),
    ),
  );
  const measured = results.filter((result) => result.status === "ok");
  const timed = measured.filter(isTimed);
  const failed = results
    .filter((result) => result.status === "failed")
    .map((result) => contenderOf(result));
  const pairCount = pairsOf(timed.length);
  const head = { name, params: {}, runtime, repetitionCount };
  const tooFewRepetitions = repetitionCount < fewestRepetitions(pairCount);
  const notTimed = timed.length < measured.length;
  if (notTimed || timed.length < 2 || tooFewRepetitions || timed.some(hasZeroMedian)) {
    const sorted: readonly MeasuredResult[] = notTimed
      ? measured
      : timed.toSorted((left, right) => left.time.median - right.time.median);
    const contenders = sorted.map((result) => contenderOf(result));
    return { ...head, contenders: [...contenders, ...failed], pairs: [] };
  }
  const verdicts = verdictsOf(timed);
  const rankOf = (result: TimedResult): number =>
    1 +
    verdicts.filter(
      ({ a, b, faster }) => (a === result || b === result) && faster !== null && faster !== result,
    ).length;
  const ranked = timed
    .map((result) => ({ result, rank: rankOf(result) }))
    .toSorted((left, right) =>
      left.rank === right.rank
        ? left.result.time.median - right.result.time.median
        : left.rank - right.rank,
    );
  const order = ranked.map(({ result }) => result);
  const position = (id: string): number => order.findIndex((result) => result.id === id);
  const pairs = verdicts
    .map((verdict) => pairOf(verdict, order, 1 - ALPHA / pairCount))
    .toSorted((left, right) =>
      left.a === right.a
        ? position(left.b) - position(right.b)
        : position(left.a) - position(right.a),
    );
  const fastest = valueAt(order, 0);
  const contenders = ranked.map(({ result, rank }) =>
    contenderOf(result, result === fastest ? 1 : ratioOf(logRatios(fastest, result)), rank),
  );
  return { ...head, contenders: [...contenders, ...failed], pairs };
}
