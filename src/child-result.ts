/**
 * Reading a child's result: the one line a process writes on file descriptor {@link RESULT_FD}, or
 * the value a page answers with, checked against the shape its request's mode asks for, and the
 * failure a child or a page leaves when it gave none.
 */
import type {
  ChildPhase,
  ChildRequest,
  Failed,
  Listed,
  ListedCase,
  Measured,
  MeasureRequest,
  Ran,
} from "./child-protocol.js";
import type { GcDuringTiming } from "./measure/collections.js";
import type { SamplingReport, Statistics } from "./measure/measure.js";
import { RESULT_FD } from "./result-fd.js";
import type { NotEncodedReason, Returned, ReturnedValueResult } from "./returned-value.js";
import { describe, isCount, isRecord, thrownMessage } from "./utils.js";

/** How much of a result that does not answer its request a failure message quotes. */
const QUOTED_RESULT_CHARS = 200;

export type Mode = ChildRequest["mode"];

/** The result a child that succeeded gives, by the mode of its request. */
export interface ResultByMode {
  readonly list: Listed;
  readonly measure: Measured;
  readonly once: Ran;
}

/** What every outcome carries beside its status. */
export interface Captured {
  /** The end of the child's stdout and stderr that an `OutputTail` keeps, merged in the order their chunks arrived. */
  readonly output: string;
}

export type ChildFailed = Failed & Captured;

/**
 * How the child process ended: stopped by the caller's signal, killed at its `timeout` in
 * milliseconds, or exited on its own, with `code` `null` when a signal ended it and `signal` `null`
 * otherwise.
 */
export type Ending =
  | { readonly kind: "stopped" }
  | { readonly kind: "timeout"; readonly timeout: number }
  | { readonly kind: "exit"; readonly code: number | null; readonly signal: string | null };

/** An outcome that failed in phase `child`, which has no stack, with the child's output tail. */
export function noResult(message: string, output: string): ChildFailed {
  return {
    status: "failed",
    error: { phase: "child", message, stack: null, teardownError: null },
    output,
  };
}

/**
 * Says how a process that did not end cleanly ended, for the start of a failure message.
 *
 * @param subject - What ran, as the sentence's subject, such as `the child`.
 * @param ending - How it ended: at its timeout, or on its own.
 * @returns `<subject> was killed after its <timeout> ms timeout`, `<subject> was killed by
 *   <signal>`, or `<subject> exited with status <code>`, with `unknown` for a null code.
 */
export function howItEnded(subject: string, ending: Exclude<Ending, { kind: "stopped" }>): string {
  if (ending.kind === "timeout") {
    return `${subject} was killed after its ${ending.timeout} ms timeout`;
  }
  if (ending.signal !== null) return `${subject} was killed by ${ending.signal}`;
  return `${subject} exited with status ${ending.code ?? "unknown"}`;
}

/** Every {@link ChildPhase}: a phase missing here fails to compile. */
const CHILD_PHASE_KEYS: Readonly<Record<ChildPhase, true>> = {
  setup: true,
  fn: true,
  teardown: true,
  "optimized-away": true,
  calibration: true,
  child: true,
  load: true,
};

/** Every key of {@link Statistics}: a key missing here fails to compile. */
const STATISTIC_KEYS: Readonly<Record<keyof Statistics, true>> = {
  min: true,
  p25: true,
  median: true,
  p75: true,
  p99: true,
  max: true,
  mean: true,
  sampleCount: true,
};

const STATISTICS = Object.keys(STATISTIC_KEYS);

/** Every numeric key of a child's sampling report: a key missing here fails to compile. */
const SAMPLING_NUMBER_KEYS: Readonly<
  Record<Exclude<keyof SamplingReport, "callsPerSampleFixed">, true>
> = {
  timerResolutionNs: true,
  callsPerSample: true,
  warmupSampleCount: true,
  timingAttemptCount: true,
  timingMs: true,
};

const SAMPLING_NUMBERS = Object.keys(SAMPLING_NUMBER_KEYS);

/** Every key of {@link GcDuringTiming}: a key missing here fails to compile. */
const GC_NUMBER_KEYS: Readonly<Record<keyof GcDuringTiming, true>> = {
  collectionCount: true,
  durationMs: true,
  maxDurationMs: true,
  nodeMinorCollectionCount: true,
  nodeMajorCollectionCount: true,
};

const GC_NUMBERS = Object.keys(GC_NUMBER_KEYS);

/**
 * Reads the result line a child wrote on file descriptor {@link RESULT_FD}.
 *
 * @param written - Everything the child wrote on file descriptor {@link RESULT_FD}.
 * @param request - The child's request: its mode sets the shape the line must have, and a
 *   measurement must answer its `time`, `memory` and `retained`.
 * @returns The result, or what was wrong with what the child wrote.
 */
export function readResult<R extends ChildRequest>(
  written: string,
  request: R,
): ResultByMode[R["mode"]] | Failed | string {
  return readLine(written, (value) => checkResult(value, request));
}

/**
 * Reads the result line a child asked for a returned value wrote on file descriptor
 * {@link RESULT_FD}.
 *
 * @param written - Everything the child wrote on file descriptor {@link RESULT_FD}.
 * @returns The result, or what was wrong with what the child wrote.
 */
export function readReturnedValue(written: string): ReturnedValueResult | string {
  return readLine(written, checkReturnedValue);
}

/**
 * Parses the one line a child wrote on file descriptor {@link RESULT_FD}.
 *
 * @param written - Everything the child wrote on that descriptor.
 * @param check - Checks the parsed value, returning it or what was wrong with it.
 * @returns What `check` returned, or what kept the line from being parsed.
 */
function readLine<T>(written: string, check: (value: unknown) => T | string): T | string {
  if (written === "") return "it wrote no result";
  if (!written.endsWith("\n")) return "its result line has no newline";
  const line = written.slice(0, -1);
  if (line.includes("\n")) {
    return `it wrote ${written.split("\n").length - 1} lines on file descriptor ${RESULT_FD}, not one`;
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    return `its result line is not JSON: ${thrownMessage(error)}`;
  }
  return check(value);
}

/**
 * Checks a result a child or a page answered with, once it is a value.
 *
 * @param value - The result.
 * @param request - The request it answers: its mode sets the shape the result must have, and a
 *   measurement must answer its `time`, `memory` and `retained`.
 * @returns The result, or what was wrong with it.
 */
export function checkResult<R extends ChildRequest>(
  value: unknown,
  request: R,
): ResultByMode[R["mode"]] | Failed | string {
  if (isFailed(value)) return value;
  const answers: { readonly [K in Mode]: (value: unknown) => value is ResultByMode[K] } = {
    list: isListed,
    measure: (candidate): candidate is Measured =>
      request.mode === "measure" && isMeasured(candidate, request),
    once: isRan,
  };
  const mode: R["mode"] = request.mode;
  const answer = answers[mode];
  if (answer(value)) return value;
  return `its result does not answer a ${mode} request: ${quote(value)}`;
}

/**
 * Checks what a child or a page asked for a returned value answered with, once it is a value.
 *
 * @param value - The result.
 * @returns The result, which `compareReturnedValues` can compare, or what was wrong with it.
 */
export function checkReturnedValue(value: unknown): ReturnedValueResult | string {
  if (isFailed(value) || isReturned(value)) return value;
  return `its result holds neither an encoded value nor a reason for none: ${quote(value)}`;
}

/**
 * Quotes the start of a result as JSON, or names the result when JSON cannot hold it.
 *
 * A result can take megabytes, so its text is built from its start alone. Each value past that start
 * would take a character or more, so as many values as characters are enough.
 *
 * A page's answer can be `undefined`, a function, a bigint or a circular object: `JSON.stringify`
 * returns `undefined` for the first two and throws on the others.
 *
 * @param value - The result.
 * @returns At most {@link QUOTED_RESULT_CHARS} characters.
 */
function quote(value: unknown): string {
  let quoted = 0;
  const start = (_key: string, part: unknown): unknown => {
    quoted += 1;
    if (quoted > QUOTED_RESULT_CHARS) return undefined;
    return typeof part === "string" || Array.isArray(part)
      ? part.slice(0, QUOTED_RESULT_CHARS)
      : part;
  };
  try {
    return (toJson(value, start) ?? describe(value)).slice(0, QUOTED_RESULT_CHARS);
  } catch {
    return describe(value).slice(0, QUOTED_RESULT_CHARS);
  }
}

/** `JSON.stringify`, typed with the `undefined` it returns for a function or `undefined`. */
function toJson(
  value: unknown,
  replacer: (key: string, part: unknown) => unknown,
): string | undefined {
  return JSON.stringify(value, replacer);
}

/** Whether `value` is an object whose every `keys` field is a number. */
function hasNumbers(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && keys.every((key) => typeof value[key] === "number");
}

/** Whether `value` holds a string `message` and a `stack` that is a string or `null`. */
function hasMessageAndStack(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    typeof value["message"] === "string" &&
    (value["stack"] === null || typeof value["stack"] === "string")
  );
}

/** Whether `value` is a failed child result: `status` `"failed"` and a well-formed error. */
export function isFailed(value: unknown): value is Failed {
  if (!isRecord(value) || value["status"] !== "failed") return false;
  const { error } = value;
  return (
    hasMessageAndStack(error) &&
    typeof error["phase"] === "string" &&
    Object.hasOwn(CHILD_PHASE_KEYS, error["phase"]) &&
    (error["teardownError"] === null || hasMessageAndStack(error["teardownError"]))
  );
}

function isListedCase(value: unknown): value is ListedCase {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["setupPerCall"] === "boolean" &&
    typeof value["name"] === "string" &&
    (typeof value["contender"] === "string" || value["contender"] === null)
  );
}

function isListed(value: unknown): value is Listed {
  return (
    isRecord(value) &&
    value["status"] === "ok" &&
    Array.isArray(value["cases"]) &&
    value["cases"].every(isListedCase)
  );
}

/**
 * Whether `value` is a measurement answering `asked`: a `time` block exactly when time was asked,
 * and a `memory` and a `retained` that are each `null`, or a well-formed block only when asked.
 *
 * @param value - The parsed result line.
 * @param asked - What the request asked the child to read.
 * @returns Whether `value` is that measurement.
 */
function isMeasured(
  value: unknown,
  asked: Pick<MeasureRequest, "time" | "memory" | "retained">,
): value is Measured {
  if (!isRecord(value) || value["status"] !== "ok") return false;
  const { time, memory, retained } = value;
  return (
    (asked.time ? isMeasuredTime(time) : time === null) &&
    answersBytesBlock(memory, asked.memory, true) &&
    answersBytesBlock(retained, asked.retained, false)
  );
}

/**
 * Whether `time` holds what a timing child writes.
 *
 * @param time - The parsed result's `time` field.
 * @returns Whether it holds numeric statistics and sampling, its checks, a `gc` block or `null`,
 *   and no raw samples.
 */
function isMeasuredTime(time: unknown): boolean {
  if (!isRecord(time)) return false;
  const { stats, sampling, checks, gc, rawSamples } = time;
  return (
    rawSamples === null &&
    hasNumbers(stats, STATISTICS) &&
    hasNumbers(sampling, SAMPLING_NUMBERS) &&
    typeof sampling["callsPerSampleFixed"] === "boolean" &&
    hasNumbers(checks, ["ratioToEmptyBody"]) &&
    (gc === null || hasNumbers(gc, GC_NUMBERS))
  );
}

/**
 * Whether `block` is a well-formed `memory` or `retained` block.
 *
 * @param block - The parsed result's `memory` or `retained` field.
 * @param nullStats - Whether its statistics may be `null`: a `memory` block's are when no pair was
 *   clean, a `retained` block's never are.
 * @returns Whether it holds numeric statistics, or `null` ones when `nullStats` allows, its calls per
 *   sample, and no raw samples.
 */
function isMeasuredBytes(block: unknown, nullStats: boolean): boolean {
  if (!isRecord(block)) return false;
  const { stats, sampling, rawSamples } = block;
  return (
    rawSamples === null &&
    ((nullStats && stats === null) || hasNumbers(stats, STATISTICS)) &&
    hasNumbers(sampling, ["callsPerSample"])
  );
}

/**
 * Whether `block` is `null`, or a well-formed `memory` or `retained` block when that block was
 * asked.
 *
 * @param block - The parsed result's `memory` or `retained` field.
 * @param asked - Whether the request asked for that block.
 * @param nullStats - Whether the block's statistics may be `null`.
 * @returns Whether `block` answers the request.
 */
function answersBytesBlock(block: unknown, asked: boolean, nullStats: boolean): boolean {
  return block === null || (asked && isMeasuredBytes(block, nullStats));
}

/** Whether `value` is a once child's result: `status` `"ok"` and nothing else. */
function isRan(value: unknown): value is Ran {
  return isRecord(value) && value["status"] === "ok" && Object.keys(value).length === 1;
}

// ---------------------------------------------------------------------------
// Encoded returned values
// ---------------------------------------------------------------------------

/** Every {@link NotEncodedReason}: a reason missing here fails to compile. */
const NOT_ENCODED_REASONS: Readonly<Record<NotEncodedReason, true>> = {
  function: true,
  symbol: true,
  cycle: true,
  object: true,
  getter: true,
  size: true,
};

/** The numbers an encoding writes by name, since JSON has no form for them. */
const NAMED_NUMBERS: ReadonlySet<unknown> = new Set(["NaN", "Infinity", "-Infinity"]);

/** Whether `value` is the result of a case that ran and was asked for what it returned. */
function isReturned(value: unknown): value is Returned {
  if (!isRecord(value) || value["status"] !== "ok") return false;
  const { returned } = value;
  if (typeof returned === "string") return Object.hasOwn(NOT_ENCODED_REASONS, returned);
  return returned === null || isEncodedValue(returned);
}

/**
 * Whether `value` is an encoding the comparison can walk: as many numbers as its shape has.
 *
 * @param value - The parsed result's `returned` field.
 * @returns Whether it is an `EncodedValue`.
 */
function isEncodedValue(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { shape, numbers } = value;
  return (
    typeof shape === "string" &&
    Array.isArray(numbers) &&
    numbers.every((number) => Number.isFinite(number) || NAMED_NUMBERS.has(number)) &&
    numbersIn(shape) === numbers.length
  );
}

/** How the values of a list read: as elements, as a key before each value, or as a `Set`'s members. */
type ListKind = "array" | "object" | "map" | "set";

/** A list of a shape, being read. */
interface OpenList {
  readonly kind: ListKind;
  readonly values: readonly unknown[];
  /** Whether every number inside is written in the `exact` form. */
  readonly exact: boolean;
  /** The index of the next value to read. */
  next: number;
}

/** The tags of a shape whose content holds no number to compare within a tolerance, and what each holds. */
const CONSTANT_TAGS: ReadonlyMap<string, (content: unknown) => boolean> = new Map([
  ["undefined", (content) => content === null],
  ["exact", isNumberText],
  ["bigint", (content) => isText(content) && /^(?:0|-?[1-9a-f][\da-f]*)$/u.test(content)],
  ["date", isTimeText],
  ["regexp", (content) => Array.isArray(content) && content.length === 2 && content.every(isText)],
  ["buffer", areBytes],
  ["view", areBytes],
]);

function isText(value: unknown): value is string {
  return typeof value === "string";
}

/** Whether `value` is the text `String` gives a number. */
function isNumberText(value: unknown): value is string {
  return isText(value) && String(Number(value)) === value;
}

/** Whether `value` is the text of a `Date`'s time: whole milliseconds, or `NaN`. */
function isTimeText(value: unknown): boolean {
  return isNumberText(value) && (value === "NaN" || Number.isInteger(Number(value)));
}

function areBytes(value: unknown): boolean {
  return Array.isArray(value) && value.every((byte) => isCount(byte, 0) && byte <= 255);
}

/**
 * Counts the numbers that the shape of an encoding keeps apart, checking the shape on the way.
 *
 * It keeps the lists it is inside in an array: a shape can nest deeper than the stack allows.
 *
 * @param shape - The shape, as `EncodedValue` describes it.
 * @returns How many numbers go with it, or `undefined` when it is no shape.
 */
function numbersIn(shape: string): number | undefined {
  let root: unknown;
  try {
    root = JSON.parse(shape);
  } catch {
    return undefined;
  }
  let count = 0;
  const open = [listOf("array", [root], false)];
  for (let list = open.at(-1); list !== undefined; list = open.at(-1)) {
    if (list.next === list.values.length) {
      open.pop();
      continue;
    }
    const read = nextValue(list);
    if (read === undefined) return undefined;
    if (read === "number") count += 1;
    else if (read !== "constant") open.push(read);
  }
  return count;
}

/**
 * Reads the next value of a list of a shape.
 *
 * @param list - The list, which has a value left; it moves past that value.
 * @returns `"number"` for a number kept apart from the shape, `"constant"` for a value that holds
 *   none, the list the value opens, or `undefined` when a shape cannot hold the value there.
 */
function nextValue(list: OpenList): OpenList | "number" | "constant" | undefined {
  const value = list.values[list.next];
  const isKey = list.next % 2 === 0;
  list.next += 1;
  if (list.kind === "object" && isKey) return isText(value) ? "constant" : undefined;
  if (value === null || typeof value === "boolean" || isText(value)) return "constant";
  const inExactKey = list.exact || (list.kind === "map" && isKey);
  if (value === 0) return inExactKey ? undefined : "number";
  // Only the numbers that are directly members of a `Set` are kept apart.
  const exact = inExactKey || list.kind === "set";
  return Array.isArray(value) ? listOf("array", value, exact) : taggedList(value, exact);
}

/** The list `values` of a shape, at its first value. */
function listOf(kind: ListKind, values: readonly unknown[], exact: boolean): OpenList {
  return { kind, values, exact, next: 0 };
}

/**
 * Opens a value of a shape written as an object of one tag.
 *
 * @param value - The parsed value.
 * @param exact - Whether every number inside is written in the `exact` form.
 * @returns The list under its tag, an empty one for a tag whose content was checked whole, or
 *   `undefined` when `value` is no such object.
 */
function taggedList(value: unknown, exact: boolean): OpenList | undefined {
  if (!isRecord(value)) return undefined;
  const [entry, ...others] = Object.entries(value);
  if (entry === undefined || others.length > 0) return undefined;
  const [tag, content] = entry;
  const isContent = CONSTANT_TAGS.get(tag);
  if (isContent !== undefined) {
    return isContent(content) ? listOf("array", [], exact) : undefined;
  }
  if (!Array.isArray(content)) return undefined;
  if (tag === "set") return listOf(tag, content, exact);
  if (tag !== "object" && tag !== "map") return undefined;
  return content.length % 2 === 0 ? listOf(tag, content, exact) : undefined;
}
