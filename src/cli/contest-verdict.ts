/** The lines a run's table and a once run show on a contest's verdict and its contenders' results. */
import { hasZeroMedian } from "../judge.js";
import type { Contest, ContestPair, Result } from "../report.js";
import type { NotComparedReason } from "../returned-value-comparison.js";
import type { OnceContest } from "../run.js";
import { valueAt } from "../utils.js";

const NO_ORDER = "Without a verdict, these medians do not order the contenders.";

/** Why a contest with two contenders that finished has no verdict, in the order its line picks one. */
const CAUSES = ["results", "zeroMedian", "repetitions"] as const;

type Cause = (typeof CAUSES)[number];

/** What the footer says of each cause: when it is the only one, and after "some" or "the others". */
const CAUSE_TEXT: Readonly<Record<Cause, { readonly alone: string; readonly among: string }>> = {
  results: {
    alone: "the contenders of these contests returned different results",
    among: "had contenders that returned different results",
  },
  zeroMedian: {
    alone: "a median of 0 leaves no ratio to compare",
    among: "had a median of 0, which leaves no ratio to compare",
  },
  repetitions: {
    alone: "a verdict needs more repetitions than these contests ran",
    among: "need more repetitions",
  },
};

/** Why a contender's result could not be compared, as the line that names it says it. */
const NOT_COMPARED_TEXT: Readonly<Record<NotComparedReason, string>> = {
  function: "its result holds a function",
  symbol: "its result holds a symbol",
  cycle: "its result holds a reference to itself",
  object: "its result holds an instance with no enumerable field of its own",
  getter: "its result holds a getter that throws",
  size: "its result is too large or nested too deep",
  process: "its check process failed",
};

const NONE_FINISHED_FOOTER =
  "No contest was judged: a verdict needs two contenders that finished, and each of these contests had fewer.";

const TOO_FEW_FINISHED = "fewer than two contenders finished";

/** A contest's entry with its contenders' results. */
interface ContestResults {
  readonly contest: Contest;
  readonly results: readonly Result[];
}

/** A contender that finished, as the lines on its contest's results name it. */
interface CheckedContender {
  readonly label: string;
  readonly notCompared: NotComparedReason | null;
}

/** What a contender's row shows first: its key in the contest, or its case id when it has none. */
export function contenderLabel({ id, contender }: Pick<Result, "id" | "contender">): string {
  return contender ?? id;
}

/**
 * Says that the results of a contest differ.
 *
 * @param contenders - The contenders that finished.
 * @returns The sentence, naming every contender except one whose check process failed. It names one
 *   whose result could not be compared too: that can be the one that differs, from a contender that
 *   returned `undefined`.
 */
function differentResultsText(contenders: readonly CheckedContender[]): string {
  const returned = contenders.filter(({ notCompared }) => notCompared !== "process");
  return `${returned.map(({ label }) => label).join(", ")} did not all return the same result`;
}

/** The line naming each of `contenders` whose result could not be compared, and why; none when there is none. */
function notComparedLines(contenders: readonly CheckedContender[]): string[] {
  const named = contenders.flatMap(({ label, notCompared }) =>
    notCompared === null ? [] : [`${label} (${NOT_COMPARED_TEXT[notCompared]})`],
  );
  return named.length === 0 ? [] : [`not compared: ${named.join(", ")}`];
}

/**
 * The lines a once run prints on what a contest's contenders returned.
 *
 * @param contest - The contest's comparison on one runtime entry.
 * @param runtime - The runtime, as the run's other lines name it.
 * @returns A line naming the contenders when their results differ, then a line naming each one
 *   whose result could not be compared and why; none when the results are the same.
 */
export function onceContestLines(contest: OnceContest, runtime: string): string[] {
  const contenders = contest.contenders.map((contender) => ({
    label: contenderLabel(contender),
    notCompared: contender.notCompared,
  }));
  const lines = [
    ...(contest.resultCheck === "different" ? [differentResultsText(contenders)] : []),
    ...notComparedLines(contenders),
  ];
  return lines.map((line) => `${contest.name} on ${runtime}: ${line}`);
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

/** Why a contest with two contenders that finished was not judged. */
function causeOf({ contest, results }: ContestResults): Cause {
  if (contest.resultCheck === "different") return "results";
  return zeroMedianKeys(results).length > 0 ? "zeroMedian" : "repetitions";
}

/**
 * The lines under a contest's sub-table on its verdict and on the results it could not compare.
 *
 * @param contest - The contest's entry.
 * @param results - Its contenders' results, in the entry's order.
 * @param repetitions - Its repetitions, as the heading prints them.
 * @returns When the contest was judged, a line per kind of tie its pairs had; when it was not, the
 *   `not judged` line: that fewer than two contenders finished, else that their results differ, else
 *   the contenders with a median of 0 in some process, which more repetitions would not settle, else
 *   its repetitions. Then a line naming each contender whose result could not be compared and why,
 *   when there is one.
 */
export function verdictLines(
  contest: Contest,
  results: readonly Result[],
  repetitions: string,
): string[] {
  const reasons = new Map(contest.contenders.map(({ id, notCompared }) => [id, notCompared]));
  const contenders = results
    .filter(({ status }) => status === "ok")
    .map((result) => ({
      label: contenderLabel(result),
      notCompared: reasons.get(result.id) ?? null,
    }));
  const verdict =
    contest.pairs.length > 0
      ? tieLines(contest, results)
      : [`not judged: ${notJudgedReason({ contest, results }, contenders, repetitions)}`];
  return [...verdict, ...notComparedLines(contenders)];
}

/** What the `not judged` line of a contest gives as its reason. */
function notJudgedReason(
  contested: ContestResults,
  contenders: readonly CheckedContender[],
  repetitions: string,
): string {
  if (!twoFinished(contested.contest)) return TOO_FEW_FINISHED;
  const cause = causeOf(contested);
  if (cause === "results") return differentResultsText(contenders);
  if (cause === "repetitions") return repetitions;
  return `median of 0 in a process of ${zeroMedianKeys(contested.results).join(", ")}`;
}

/**
 * The footer lines that say why no contest was judged, none when some contest was.
 *
 * @param contested - Every runtime's contests.
 * @returns Nothing when no contest ran or some contest was judged; otherwise that none was, blaming
 *   the failed contenders when no contest had two contenders that finished. Among the contests that
 *   had them, it blames different results for those whose contenders returned them, else a median of
 *   0 for those with one, and the repetitions only for the others.
 */
export function contestFooter(contested: readonly ContestResults[]): string[] {
  if (contested.length === 0 || contested.some(({ contest }) => contest.pairs.length > 0)) {
    return [];
  }
  const finished = contested.filter(({ contest }) => twoFinished(contest));
  if (finished.length === 0) return [NONE_FINISHED_FOOTER];
  const met = new Set(finished.map(causeOf));
  const causes = CAUSES.filter((cause) => met.has(cause));
  return [`No contest was judged: ${causesText(causes)}. ${NO_ORDER}`];
}

/** Why contests that each met one of `causes` were not judged, `causes` holding every one met. */
function causesText(causes: readonly Cause[]): string {
  const last = valueAt(causes, causes.length - 1);
  if (causes.length === 1) return CAUSE_TEXT[last].alone;
  const some = causes.slice(0, -1).map((cause) => `some ${CAUSE_TEXT[cause].among}`);
  return `${some.join(", ")}, and the others ${CAUSE_TEXT[last].among}`;
}
