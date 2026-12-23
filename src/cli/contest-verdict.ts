/** The lines a run's table shows on the verdicts of its contests. */
import { hasZeroMedian } from "../judge.js";
import type { Contest, ContestPair, Result } from "../report.js";

const NONE_JUDGED_FOOTER =
  "No contest was judged: a verdict needs more repetitions than these contests ran. Without a verdict, these medians do not order the contenders.";

const ZERO_MEDIAN_FOOTER =
  "No contest was judged: a median of 0 leaves no ratio to compare. Without a verdict, these medians do not order the contenders.";

const SOME_ZERO_MEDIAN_FOOTER =
  "No contest was judged: some had a median of 0, which leaves no ratio to compare, and the others need more repetitions. Without a verdict, these medians do not order the contenders.";

const NONE_FINISHED_FOOTER =
  "No contest was judged: a verdict needs two contenders that finished, and each of these contests had fewer.";

const TOO_FEW_FINISHED = "fewer than two contenders finished";

/** A contest's entry with its contenders' results. */
interface ContestResults {
  readonly contest: Contest;
  readonly results: readonly Result[];
}

/** What a contender's row shows first: its key in the contest, or its case id when it has none. */
export function contenderLabel(result: Result): string {
  return result.contender ?? result.id;
}

/**
 * The lines under a judged contest's sub-table on its tied pairs, each pair named by its
 * contenders' keys.
 *
 * @param contest - The contest's entry.
 * @param results - Its contenders' results, which give each case id its key.
 * @returns A line on the pairs the repetitions did not settle, recommending twice the contest's
 *   repetitions, then a line on the pairs whose gap is within the timer's resolution; a line only
 *   for a kind some pair has.
 */
function tieLines(contest: Contest, results: readonly Result[]): string[] {
  const keyOf = new Map(results.map((result) => [result.id, contenderLabel(result)]));
  const advice: readonly (readonly [ContestPair["tie"], string])[] = [
    [
      "repetitions",
      `Run it with --contest-repetition-count ${String(2 * contest.repetitionCount)} to tell them apart.`,
    ],
    ["timer", "Their gap is too small for the timer to measure."],
  ];
  return advice.flatMap(([tie, sentence]) => {
    const pairs = contest.pairs
      .filter((pair) => pair.tie === tie)
      .map(({ a, b }) => `${keyOf.get(a) ?? a} and ${keyOf.get(b) ?? b}`);
    return pairs.length === 0 ? [] : [`tied: ${pairs.join(", ")}. ${sentence}`];
  });
}

/** Whether two or more of `contest`'s contenders finished, as a verdict needs. */
function twoFinished(contest: Contest): boolean {
  return contest.contenders.filter(({ time }) => time !== null).length >= 2;
}

/** The keys of the contenders among `results` that finished with a median of 0 in some process. */
function zeroMedianKeys(results: readonly Result[]): string[] {
  return results
    .filter((result) => result.status === "ok" && hasZeroMedian(result))
    .map(contenderLabel);
}

/**
 * The lines under a contest's sub-table on its verdict.
 *
 * @param contest - The contest's entry.
 * @param results - Its contenders' results, in the entry's order.
 * @param repetitions - Its repetitions, as the heading prints them.
 * @returns When the contest was judged, a line per kind of tie its pairs had; when it was not, the
 *   `not judged` line: that fewer than two contenders finished, else the contenders with a median of
 *   0 in some process, which more repetitions would not settle, else its repetitions.
 */
export function verdictLines(
  contest: Contest,
  results: readonly Result[],
  repetitions: string,
): string[] {
  if (contest.pairs.length > 0) return tieLines(contest, results);
  if (!twoFinished(contest)) return [`not judged: ${TOO_FEW_FINISHED}`];
  const zeroMedian = zeroMedianKeys(results);
  const reason =
    zeroMedian.length > 0 ? `median of 0 in a process of ${zeroMedian.join(", ")}` : repetitions;
  return [`not judged: ${reason}`];
}

/**
 * The footer lines that say why no contest was judged, none when some contest was.
 *
 * @param contested - Every runtime's contests.
 * @returns Nothing when no contest ran or some contest was judged; otherwise that none was, blaming
 *   the failed contenders when no contest had two contenders that finished. Among the contests that
 *   had them, it blames a median of 0 for those with one and the repetitions for the others.
 */
export function contestFooter(contested: readonly ContestResults[]): string[] {
  if (contested.length === 0 || contested.some(({ contest }) => contest.pairs.length > 0)) {
    return [];
  }
  const finished = contested.filter(({ contest }) => twoFinished(contest));
  if (finished.length === 0) return [NONE_FINISHED_FOOTER];
  const zeroMedian = finished.filter(({ results }) => zeroMedianKeys(results).length > 0);
  if (zeroMedian.length === 0) return [NONE_JUDGED_FOOTER];
  return [zeroMedian.length === finished.length ? ZERO_MEDIAN_FOOTER : SOME_ZERO_MEDIAN_FOOTER];
}
