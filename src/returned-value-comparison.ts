/** The parent's comparison of what the contenders of a contest returned. */
import type {
  EncodedNumber,
  NotEncodedReason,
  ReturnedValueResult,
  Run,
} from "./returned-value.js";
import { valueAt } from "./utils.js";

/** The most two equal numbers differ by: relative to the larger one, and absolute under 1. */
const TOLERANCE = 1e-9;

/** Whether the contenders returned the same; `skipped` when one of them could not be compared. */
export type ResultCheck = "same" | "different" | "skipped";

/** Why a contender's result could not be compared; `process` when its check process failed. */
export type NotComparedReason = NotEncodedReason | "process";

export interface ReturnedValueComparison {
  /** The outcome, or `null` when no check applies. */
  readonly resultCheck: ResultCheck | null;
  /** Why each contender's result could not be compared, in the results' order; `null` for the others. */
  readonly notCompared: readonly (NotComparedReason | null)[];
}

function reasonOf(result: ReturnedValueResult): NotComparedReason | null {
  if (result.status === "failed") return "process";
  return typeof result.returned === "string" ? result.returned : null;
}

function returnedUndefined(result: ReturnedValueResult): boolean {
  return result.status === "ok" && result.returned === null;
}

/** Whether two numbers are equal within {@link TOLERANCE}; `NaN` and an infinity equal only themselves. */
function isNear(left: EncodedNumber, right: EncodedNumber): boolean {
  if (left === right) return true;
  if (typeof left === "string" || typeof right === "string") return false;
  return Math.abs(left - right) <= TOLERANCE * Math.max(1, Math.abs(left), Math.abs(right));
}

/** Consecutive numbers of one encoding. */
interface Numbers {
  readonly of: readonly EncodedNumber[];
  readonly from: number;
}

function numbersFrom({ of, from }: Numbers, offset: number): Numbers {
  return { of, from: from + offset };
}

/**
 * Compares as many numbers of two encodings of one shape, pairing the members of each run.
 *
 * @param left - The first encoding's numbers.
 * @param right - The second encoding's numbers.
 * @param length - How many numbers to compare.
 * @param runs - The runs among them, which one shape gives both encodings.
 * @returns Whether every number is near its counterpart.
 */
function areNear(left: Numbers, right: Numbers, length: number, runs: readonly Run[]): boolean {
  const inOrder = (from: number, to: number): boolean => {
    for (let index = from; index < to; index += 1) {
      if (!isNear(valueAt(left.of, left.from + index), valueAt(right.of, right.from + index))) {
        return false;
      }
    }
    return true;
  };
  let compared = 0;
  for (const run of runs) {
    if (!inOrder(compared, run.start)) return false;
    if (!runsPair(numbersFrom(left, run.start), numbersFrom(right, run.start), run)) return false;
    compared = run.start + run.width * run.count;
  }
  return inOrder(compared, length);
}

/**
 * Whether the members of a run in two encodings pair off, each near its counterpart.
 *
 * @param left - The first encoding's numbers, from the run's first member.
 * @param right - The second encoding's numbers, from the run's first member.
 * @param run - The run.
 * @returns Whether such a pairing exists.
 */
function runsPair(left: Numbers, right: Numbers, run: Run): boolean {
  const { width, count, runs } = run;
  const matches = (member: number, partner: number): boolean =>
    areNear(numbersFrom(left, member * width), numbersFrom(right, partner * width), width, runs);
  const holders = new Map<number, number>();
  for (let member = 0; member < count; member += 1) {
    if (!givePartner(member, count, matches, holders)) return false;
  }
  return true;
}

/** A member looking for a partner. */
interface Seeker {
  readonly member: number;
  /** The partner it holds, and who would take that partner; `undefined` for the one that holds none. */
  readonly gives: { readonly partner: number; readonly to: Seeker } | undefined;
}

/**
 * Gives one more member a partner, moving the members already paired to other partners as needed.
 *
 * It searches breadth first for a partner no member holds, along those the members on the way hold.
 *
 * @param newcomer - The member without a partner.
 * @param count - How many partners there are.
 * @param matches - Whether a member may pair with a partner.
 * @param holders - The member that holds each partner taken so far; it is updated on success.
 * @returns Whether every member, the new one included, has a partner of its own.
 */
function givePartner(
  newcomer: number,
  count: number,
  matches: (member: number, partner: number) => boolean,
  holders: Map<number, number>,
): boolean {
  const reached = new Set<number>();
  const seekers: Seeker[] = [{ member: newcomer, gives: undefined }];
  for (const seeker of seekers) {
    for (let step = 0; step < count; step += 1) {
      // Both sides come sorted, so members that agree place by place take one comparison each.
      const partner = (seeker.member + step) % count;
      if (reached.has(partner) || !matches(seeker.member, partner)) continue;
      reached.add(partner);
      const holder = holders.get(partner);
      if (holder === undefined) {
        handOver(partner, seeker, holders);
        return true;
      }
      seekers.push({ member: holder, gives: { partner, to: seeker } });
    }
  }
  return false;
}

/** Hands `free` to `seeker`, the partner it held to the one that wanted it, and so on. */
function handOver(free: number, seeker: Seeker, holders: Map<number, number>): void {
  let taken = free;
  let taker = seeker;
  holders.set(taken, taker.member);
  while (taker.gives !== undefined) {
    ({ partner: taken, to: taker } = taker.gives);
    holders.set(taken, taker.member);
  }
}

/** Whether any two of the results are known to differ, whatever the ones with no encoding hold. */
function anyDiffer(results: readonly ReturnedValueResult[]): boolean {
  const returned = results.flatMap((result) => (result.status === "ok" ? [result.returned] : []));
  // A value that has no encoding is still known not to be `undefined`.
  if (returned.includes(null)) return returned.some((value) => value !== null);
  const encodings = returned.filter((value) => value !== null && typeof value === "object");
  const [first, ...others] = encodings;
  if (first === undefined) return false;
  if (others.some(({ shape }) => shape !== first.shape)) return true;
  return encodings.some((left, index) =>
    encodings
      .slice(index + 1)
      .some(
        (right) =>
          !areNear(
            { of: left.numbers, from: 0 },
            { of: right.numbers, from: 0 },
            left.numbers.length,
            left.runs,
          ),
      ),
  );
}

function resultCheckOf(results: readonly ReturnedValueResult[]): ResultCheck | null {
  if (results.length < 2 || results.every(returnedUndefined)) return null;
  if (anyDiffer(results)) return "different";
  return results.some((result) => reasonOf(result) !== null) ? "skipped" : "same";
}

/**
 * Compares what the contenders of a contest returned.
 *
 * @param results - What each contender's check process answered, every encoding well-formed.
 * @param setupPerCall - Whether the contest builds a state per call; a contender that returned
 *   `undefined` is then left out of the comparison.
 * @returns The outcome, and why each contender's result could not be compared. The outcome is
 *   `null` when fewer than two contenders are left or when every one returned `undefined`, and
 *   `different` when two results differ, even if another could not be compared. Neither the
 *   outcome nor a contender's reason depends on the order of the results.
 */
export function compareReturnedValues(
  results: readonly ReturnedValueResult[],
  setupPerCall: boolean,
): ReturnedValueComparison {
  const compared = setupPerCall ? results.filter((result) => !returnedUndefined(result)) : results;
  return { resultCheck: resultCheckOf(compared), notCompared: results.map(reasonOf) };
}
