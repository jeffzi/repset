/** The parent's comparison of what the contenders of a contest returned. */
import type { EncodedNumber, NotEncodedReason, ReturnedValueResult } from "./returned-value.js";
import { isRecord, valueAt } from "./utils.js";

/** The most two equal numbers differ by: relative to the larger one, and absolute under 1. */
const TOLERANCE = 1e-9;

/**
 * Whether the contenders returned the same: `different` when two results are known to differ, else
 * `skipped` when one of them could not be compared.
 */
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

/**
 * Consecutive `Map` values of one shape, under keys of equal content: which one of another encoding
 * each stands for is not known from its place. Every member holds `width` numbers.
 */
interface Run {
  /** The index of the first member's first number, from the start of the member the run is in. */
  readonly start: number;
  readonly width: number;
  readonly count: number;
  /** The runs inside each member, which are the same in all of them. */
  readonly runs: readonly Run[];
}

/** A list of a parsed shape, being read. */
interface OpenList {
  readonly isMap: boolean;
  readonly values: readonly unknown[];
  /** How many numbers come before each value read so far, and before the next one. */
  readonly offsets: number[];
  /** The runs inside the values read so far, `start` counted from the shape's first number. */
  readonly runs: Run[];
}

/**
 * Opens a part of a parsed shape.
 *
 * @param value - The part.
 * @param offset - How many numbers come before it.
 * @returns The list of the values it holds, or `undefined` when it holds none.
 */
function opened(value: unknown, offset: number): OpenList | undefined {
  if (Array.isArray(value)) return { isMap: false, values: value, offsets: [offset], runs: [] };
  if (!isRecord(value)) return undefined;
  const values = value["object"] ?? value["map"] ?? value["set"];
  if (!Array.isArray(values)) return undefined;
  return { isMap: Object.hasOwn(value, "map"), values, offsets: [offset], runs: [] };
}

/**
 * Finds the `Map` values of a shape that the comparison has to pair.
 *
 * It keeps the lists it is inside in an array: a shape can nest deeper than the stack allows.
 *
 * @param shape - The shape of a well-formed encoding.
 * @returns The runs, in the order the shape meets them.
 */
function runsIn(shape: string): readonly Run[] {
  const root: OpenList = { isMap: false, values: [JSON.parse(shape)], offsets: [0], runs: [] };
  const open = [root];
  for (let list = open.at(-1); list !== undefined; list = open.at(-1)) {
    const inner = readNext(list);
    if (inner !== undefined) {
      open.push(inner);
    } else if (list.offsets.length > list.values.length) {
      open.pop();
      close(list, open.at(-1));
    }
  }
  return root.runs;
}

/**
 * Reads the next value of a list, if one is left.
 *
 * @param list - The list; it moves past a value that holds no others.
 * @returns The list the value opens, or `undefined` when it opens none or none is left.
 */
function readNext(list: OpenList): OpenList | undefined {
  const index = list.offsets.length - 1;
  if (index === list.values.length) return undefined;
  const offset = valueAt(list.offsets, index);
  const value = list.values[index];
  const inner = opened(value, offset);
  if (inner === undefined) list.offsets.push(value === 0 ? offset + 1 : offset);
  return inner;
}

/** Moves `outer` past `list`, one of its values, and hands it the runs `list` holds. */
function close(list: OpenList, outer: OpenList | undefined): void {
  if (outer === undefined) return;
  for (const run of list.isMap ? mapRuns(list) : list.runs) outer.runs.push(run);
  outer.offsets.push(valueAt(list.offsets, list.values.length));
}

/**
 * Finds the runs of a `Map` whose entries were all read.
 *
 * Values of one number each need no pairing: in ascending order, each is as near its counterpart as
 * any order can bring it.
 *
 * @param map - The list of its keys and values, in turn.
 * @returns The runs among its values, and the runs inside the values that are in none.
 */
function mapRuns({ values, offsets, runs: inside }: OpenList): Run[] {
  const runs: Run[] = [];
  let read = 0;
  let first = 0;
  while (first < values.length) {
    const next = endOfSame(values, first);
    const start = valueAt(offsets, first + 1);
    const end = valueAt(offsets, first + 2);
    const own: Run[] = [];
    for (; read < inside.length; read += 1) {
      const run = valueAt(inside, read);
      if (run.start >= end) break;
      own.push(run);
    }
    const count = (next - first) / 2;
    if (count > 1 && end - start > 1) {
      const relative = own.map((run) => ({ ...run, start: run.start - start }));
      runs.push({ start, width: end - start, count, runs: relative });
      // The other members hold the same runs as the first.
      read += own.length * (count - 1);
    } else {
      for (const run of own) runs.push(run);
    }
    first = next;
  }
  return runs;
}

/**
 * Finds where the entries of a `Map` that equal one of them, in key and value, end.
 *
 * @param values - The keys and values of the `Map`, in turn.
 * @param first - The index of the entry's key.
 * @returns The index of the first key past those entries, or the length of `values`.
 */
function endOfSame(values: readonly unknown[], first: number): number {
  let next = first + 2;
  while (
    next < values.length &&
    isSame(values[first], values[next]) &&
    isSame(values[first + 1], values[next + 1])
  ) {
    next += 2;
  }
  return next;
}

/** Whether two parts of a parsed shape are the same, however deep they nest. */
function isSame(left: unknown, right: unknown): boolean {
  const pairs: [unknown, unknown][] = [[left, right]];
  for (let pair = pairs.pop(); pair !== undefined; pair = pairs.pop()) {
    const [one, other] = pair;
    if (one === other) continue;
    if (Array.isArray(one) && Array.isArray(other) && one.length === other.length) {
      for (const [index, part] of one.entries()) pairs.push([part, other[index]]);
    } else if (isRecord(one) && isRecord(other)) {
      pairs.push([Object.entries(one).flat(), Object.entries(other).flat()]);
    } else {
      return false;
    }
  }
  return true;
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
  const runs = runsIn(first.shape);
  return encodings.some((left, index) =>
    encodings
      .slice(index + 1)
      .some(
        (right) =>
          !areNear(
            { of: left.numbers, from: 0 },
            { of: right.numbers, from: 0 },
            left.numbers.length,
            runs,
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
