/**
 * The report's types: the JSON document a run returns, under the names the report format gives,
 * and the check that a parsed document is one.
 *
 * Every key is always present, with `null` where a value does not apply, so a reader checks
 * `schema` and never a key.
 */

import type {
  ChildError,
  ListedCase,
  MeasuredBytes,
  MeasuredRetained,
  MeasuredTime,
} from "./child-protocol.js";
import type { Runtime, RuntimeEntry } from "./measure/runtime.js";
import type { Measure } from "./options.js";
import type { NotComparedReason, ResultCheck } from "./returned-value-comparison.js";
import { isRecord } from "./utils.js";

/** Every option that shaped the run, after the caller's options and the config were merged. */
export interface ReportOptions {
  /** As the caller or the config file wrote them. */
  readonly runtimes: readonly RuntimeEntry[];
  /** What the run measured of each case, in the order the caller or the config file wrote it. */
  readonly measure: readonly Measure[];
  /** The positional files as the caller gave them, or `null` when `include` chose the files. */
  readonly files: readonly string[] | null;
  readonly filter: string | null;
  readonly minTime: number;
  readonly minSampleCount: number;
  /** The `contestRepetitionCount` option, or `null` when each contest's size sets its count. */
  readonly contestRepetitionCount: number | null;
  readonly debug: boolean;
  /** The seed of the repetition orders, or `null` when the run holds no contest. */
  readonly seed: number | null;
  readonly timeout: number;
  /** The module Node children import first, as the config file or the caller wrote it. */
  readonly nodeImport: string | null;
  readonly rawSamples: false;
}

/** The host the run measured on. */
export interface Host {
  readonly os: string;
  readonly arch: string;
  /**
   * The first listed CPU's model, its whitespace tidied, or `null` when the OS lists no CPU or that
   * model is blank.
   */
  readonly cpu: string | null;
  /** The number of logical CPUs, or `null` when the OS lists none. */
  readonly coreCount: number | null;
}

/** Why a case failed, with the tail of its child's stdout and stderr. */
export interface ResultError extends ChildError {
  readonly output: string;
}

/**
 * One measuring child of a case: its repetition and its order in it, both from 1 for a contender
 * and `null` for a plain case, which has no repetition.
 */
interface MeasurementPlace {
  readonly repetition: number | null;
  readonly orderInRepetition: number | null;
}

/**
 * The measurement of one measuring child that measured its case; its `time.gc` is `null` unless the
 * `debug` option is on, whatever the runtime delivers. `time` is `null` when `measure` holds no
 * `time`; `memory` and `retained` are each `null` when `measure` does not hold it, on a runtime
 * with no heap reading, and in a contender's measurements after its first repetition, the one that
 * reads them.
 */
export interface CaseMeasurement extends MeasurementPlace {
  readonly time: MeasuredTime | null;
  readonly memory: MeasuredBytes | null;
  readonly retained: MeasuredRetained | null;
}

/** The measurement of the measuring child that failed, holding `null` for what it did not read. */
interface FailedMeasurement extends MeasurementPlace {
  readonly time: null;
  readonly memory: null;
  readonly retained: null;
}

/** A case's headline time, in nanoseconds per call, over the measurements that timed it. */
export interface HeadlineTime {
  readonly unit: "ns/call";
  /** The median of the measurements' medians. */
  readonly median: number;
  /**
   * The coarsest timer step per call among the measurements: the largest `timerResolutionNs /
   * callsPerSample`.
   */
  readonly resolution: number;
}

/**
 * A case's headline memory or retained bytes: the median heap bytes one call allocates, or that
 * each further call leaves alive, from the measurement that read them. A memory median is `null`
 * when no pair of samples was clean; a retained median never is.
 */
export interface HeadlineMemory {
  readonly unit: "B/call";
  readonly median: number | null;
}

/**
 * The runtime a result or a contest ran on. `entry` tells apart two entries of `runtimes` on one
 * runtime, such as `chromium` and `chromium@160`, even when both report the same version.
 */
export interface ResultRuntime {
  readonly name: Runtime;
  /** The exact version the runtime reported. */
  readonly version: string;
  /** The entry of `runtimes` it ran for, as written. */
  readonly entry: RuntimeEntry;
}

/** What every result holds, whether its case was measured or failed. */
export interface ResultBase extends Pick<ListedCase, "id" | "name" | "contender" | "setupPerCall"> {
  readonly params: Readonly<Record<string, never>>;
  /** The benchmark file, relative to the working directory, with `/` separators. */
  readonly file: string;
  readonly runtime: ResultRuntime;
}

/**
 * A case that was measured, one measurement per measuring child. `time` is `null` when `measure`
 * holds no `time`; `memory` and `retained` are each `null` when no measurement read it.
 */
export interface MeasuredResult extends ResultBase {
  readonly status: "ok";
  readonly error: null;
  readonly time: HeadlineTime | null;
  readonly memory: HeadlineMemory | null;
  readonly retained: HeadlineMemory | null;
  readonly measurements: readonly [CaseMeasurement, ...CaseMeasurement[]];
}

/**
 * A case that failed: `error` says why, and its measurements are those of the children that ran,
 * the failed one last, holding `null` for the time it did not take.
 */
export interface FailedResult extends ResultBase {
  readonly status: "failed";
  readonly error: ResultError;
  readonly time: null;
  readonly memory: null;
  readonly retained: null;
  readonly measurements: readonly [...CaseMeasurement[], FailedMeasurement];
}

/** One case's result on one runtime. */
export type Result = MeasuredResult | FailedResult;

/**
 * A contender of a judged contest, or of one that cannot be judged with `ratio` and `rank` `null`;
 * a failed contender has a `null` time, memory and retained too. Its `time`, `memory` and
 * `retained` are its result's.
 */
export interface ContestContender {
  readonly id: string;
  readonly time: HeadlineTime | null;
  readonly memory: HeadlineMemory | null;
  readonly retained: HeadlineMemory | null;
  /** Its pair's ratio with the fastest contender, 1 for the fastest itself. */
  readonly ratio: number | null;
  /** 1 plus the number of contenders proven faster. */
  readonly rank: number | null;
  /** Why its result could not be compared with the others', or `null` for any other contender. */
  readonly notCompared: NotComparedReason | null;
}

/** The verdict on two contenders of a contest, `a` the earlier in the contest's contenders. */
export interface ContestPair {
  readonly a: string;
  readonly b: string;
  /** The exp of the Hodges–Lehmann estimate of the per-repetition `ln(median_b / median_a)`. */
  readonly ratio: number;
  /** The exact signed-rank interval of `ratio` at the level `1 − 0.05 / pairs`. */
  readonly interval: readonly [number, number];
  /** The exact two-sided signed-rank p value over the repetitions. */
  readonly p: number;
  /** `p` adjusted by Holm's over the contest's pairs. */
  readonly pAdjusted: number;
  /** The faster contender's case id, or `null` when the pair is tied. */
  readonly faster: string | null;
  /**
   * Why the pair has no verdict:
   *
   * - `"repetitions"`: `pAdjusted` is above 0.05, so the repetitions did not tell the contenders
   *   apart.
   * - `"timer"`: `pAdjusted` is at most 0.05, but `max(ratio, 1 / ratio) − 1` is at most 1.25
   *   timer resolutions per call, a gap too small for the timer to measure: 1.25 times the larger
   *   of the two contenders' `time.resolution`, as a share of the smaller `time.median`.
   * - `null`: the pair is proven, and `faster` names the faster contender.
   */
  readonly tie: "repetitions" | "timer" | null;
}

/** One contest on one runtime: its contenders, and a verdict per pair of those that never failed. */
export interface Contest {
  readonly name: string;
  readonly params: Readonly<Record<string, never>>;
  readonly runtime: ResultBase["runtime"];
  readonly repetitionCount: number;
  /**
   * Whether the contenders that finished returned the same result: a contest whose results are
   * `"different"` is not judged. `"skipped"` when a result could not be compared and no two others
   * differ, `null` when there was nothing to compare.
   */
  readonly resultCheck: ResultCheck | null;
  /**
   * Sorted by rank then median, by median alone when not judged, in run order when not timed, the
   * failed ones last.
   */
  readonly contenders: readonly ContestContender[];
  readonly pairs: readonly ContestPair[];
}

/** The JSON document `run` returns; `schema` names its format version. */
export interface Report {
  readonly schema: 1;
  /** The version of repset that wrote the report. */
  readonly repset: string;
  /** When the run was called, as an ISO 8601 time. */
  readonly startedAt: string;
  /**
   * Whether the run ended before every case ran, stopped by a signal or by a failed write to stdout
   * or stderr. The file `--output` names holds `true` until the run ends, so a file left by a
   * killed command reads as partial.
   */
  readonly interrupted: boolean;
  readonly options: ReportOptions;
  readonly host: Host;
  /** The results that finished, in run order. */
  readonly results: readonly Result[];
  /** The contests that finished, in run order. */
  readonly contests: readonly Contest[];
}

const REPORT_SCHEMA: Report["schema"] = 1;

/**
 * Checks that `value` is a report, trusting the rest of its shape once `schema` names the format
 * repset writes.
 *
 * @param value - A parsed JSON document.
 * @returns Whether `value` has repset's `schema` and `results` and `contests` arrays, which narrows
 *   it to `Report`.
 */
export function isReport(value: unknown): value is Report {
  return (
    isRecord(value) &&
    value["schema"] === REPORT_SCHEMA &&
    Array.isArray(value["results"]) &&
    Array.isArray(value["contests"])
  );
}

/**
 * Finds the first failed result of a report.
 *
 * @param report - The report whose results are searched, in order.
 * @returns The first result whose status is `failed`, or `undefined` when none failed.
 */
export function firstFailedResult(report: Report): FailedResult | undefined {
  return report.results.find((result): result is FailedResult => result.status === "failed");
}
