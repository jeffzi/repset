/**
 * Reading a child's result: the one line a process writes on file descriptor {@link RESULT_FD}, or
 * the value a page answers with, checked against the shape its request's mode asks for.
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
import { isRecord, thrownMessage } from "./utils.js";

/** How much of a result that does not answer its request a failure message quotes. */
const QUOTED_LINE_CHARS = 200;

export type Mode = ChildRequest["mode"];

/** The result a child that succeeded gives, by the mode of its request. */
export interface ResultByMode {
  readonly list: Listed;
  readonly measure: Measured;
  readonly once: Ran;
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

const CHILD_PHASES: ReadonlySet<string> = new Set(Object.keys(CHILD_PHASE_KEYS));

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
  // `JSON.stringify` returns `undefined`, not text, for `undefined`, which a page can answer with.
  const quoted = value === undefined ? "undefined" : JSON.stringify(value);
  return `its result does not answer a ${mode} request: ${quoted.slice(0, QUOTED_LINE_CHARS)}`;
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
    CHILD_PHASES.has(error["phase"]) &&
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
