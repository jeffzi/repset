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
import type { SamplingReport } from "./measure/measure.js";
import type { Statistics } from "./measure/statistics.js";
import { RESULT_FD } from "./result-fd.js";
import { describe, isFiniteNumber, isRecord, property, thrownMessage } from "./utils.js";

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

/** Every key of {@link GcDuringTiming}: a key missing here fails to compile. */
const GC_NUMBER_KEYS: Readonly<Record<keyof GcDuringTiming, true>> = {
  collectionCount: true,
  durationMs: true,
  maxDurationMs: true,
  nodeMinorCollectionCount: true,
  nodeMajorCollectionCount: true,
};

/**
 * Reads the result line a child wrote on file descriptor {@link RESULT_FD}.
 *
 * @param written - Everything the child wrote on file descriptor {@link RESULT_FD}.
 * @param request - The child's request: its mode sets the shape the line must have, and a
 *   measurement must answer its `time`, `memory`, `retained` and `rawSamples`.
 * @returns The result, or what was wrong with what the child wrote.
 */
export function readResult<R extends ChildRequest>(
  written: string,
  request: R,
): ResultByMode[R["mode"]] | Failed | string {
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
  return checkResult(value, request);
}

/**
 * Checks a result a child or a page answered with, once it is a value.
 *
 * @param value - The result.
 * @param request - The request it answers: its mode sets the shape the result must have, and a
 *   measurement must answer its `time`, `memory`, `retained` and `rawSamples`.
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
  return `its result does not answer a ${mode} request: ${quote(value).slice(0, QUOTED_RESULT_CHARS)}`;
}

/**
 * Quotes a result as JSON, or names it when JSON cannot hold it.
 *
 * A page's answer can be `undefined`, a function, a bigint or a circular object: `JSON.stringify`
 * returns `undefined` for the first two and throws on the others.
 */
function quote(value: unknown): string {
  try {
    return toJson(value) ?? describe(value);
  } catch {
    return describe(value);
  }
}

/** `JSON.stringify`, typed with the `undefined` it returns for a function or `undefined`. */
function toJson(value: unknown): string | undefined {
  return JSON.stringify(value);
}

/** Whether `value` is an object that holds a number under every key of `keys`. */
function hasNumbers(
  value: unknown,
  keys: Readonly<Record<string, true>>,
): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(keys).every((key) => typeof value[key] === "number");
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
 * and a `memory` and a `retained` that are each `null`, or a well-formed block only when asked. Each
 * block lists its samples exactly when they were asked.
 *
 * @param value - The parsed result line.
 * @param asked - What the request asked the child to read.
 * @returns Whether `value` is that measurement.
 */
function isMeasured(
  value: unknown,
  asked: Pick<MeasureRequest, "time" | "memory" | "retained" | "rawSamples">,
): value is Measured {
  if (!isRecord(value) || value["status"] !== "ok") return false;
  const { time, memory, retained } = value;
  return (
    (asked.time ? isMeasuredTime(time, asked.rawSamples) : time === null) &&
    (memory === null || (asked.memory && isMeasuredBytes(memory, asked.rawSamples, true))) &&
    (retained === null || (asked.retained && isMeasuredBytes(retained, asked.rawSamples, false)))
  );
}

/**
 * Whether `time` holds what a timing child writes.
 *
 * @param time - The parsed result's `time` field.
 * @param listed - Whether the request asked for raw samples.
 * @returns Whether it holds numeric statistics and sampling, its checks, a `gc` block or `null`,
 *   and the raw samples {@link answersRawSamples} accepts.
 */
function isMeasuredTime(time: unknown, listed: boolean): boolean {
  if (!isRecord(time)) return false;
  const { stats, sampling, checks, gc, rawSamples } = time;
  return (
    hasNumbers(stats, STATISTIC_KEYS) &&
    answersRawSamples(rawSamples, listed, stats) &&
    hasNumbers(sampling, SAMPLING_NUMBER_KEYS) &&
    typeof sampling["callsPerSampleFixed"] === "boolean" &&
    hasNumbers(checks, { ratioToEmptyBody: true }) &&
    (gc === null || hasNumbers(gc, GC_NUMBER_KEYS))
  );
}

/**
 * Whether `block` is a well-formed `memory` or `retained` block.
 *
 * @param block - The parsed result's `memory` or `retained` field.
 * @param listed - Whether the request asked for raw samples.
 * @param nullStats - Whether the block's statistics may be `null`: a `memory` block's are when no
 *   pair was clean, a `retained` block's never are.
 * @returns Whether it holds numeric statistics, its calls per sample, and the raw samples
 *   {@link answersRawSamples} accepts.
 */
function isMeasuredBytes(block: unknown, listed: boolean, nullStats: boolean): boolean {
  if (!isRecord(block)) return false;
  const { stats, sampling, rawSamples } = block;
  return (
    ((nullStats && stats === null) || hasNumbers(stats, STATISTIC_KEYS)) &&
    answersRawSamples(rawSamples, listed, stats) &&
    hasNumbers(sampling, { callsPerSample: true })
  );
}

/**
 * Whether a block's `rawSamples` is what the request asked for.
 *
 * @param rawSamples - The block's `rawSamples` field.
 * @param listed - Whether the request asked for raw samples.
 * @param stats - The block's checked statistics, `null` when it kept no reading.
 * @returns When asked, whether it lists one number per sample the statistics count, none beside
 *   `null` statistics; otherwise whether it is `null`.
 */
function answersRawSamples(rawSamples: unknown, listed: boolean, stats: unknown): boolean {
  if (!listed) return rawSamples === null;
  const count = stats === null ? 0 : property(stats, "sampleCount");
  return (
    Array.isArray(rawSamples) && rawSamples.length === count && rawSamples.every(isFiniteNumber)
  );
}

/** Whether `value` is a once child's result: `status` `"ok"` and nothing else. */
function isRan(value: unknown): value is Ran {
  return isRecord(value) && value["status"] === "ok" && Object.keys(value).length === 1;
}
