/**
 * The lines `memory-pass-variants.ts` keeps, one per process: what each names, what its pass read,
 * the file each goes to, and reading them back. The format is the one that script's module comment
 * describes.
 */
import { isCount, property } from "../../../src/utils.js";
import { failureIn, keptLinesIn, parsedKeptLine } from "../timing/process-rounds.js";

export const MEASURE_NAMES = ["collection", "start", "reading"] as const;

export type MeasureName = (typeof MEASURE_NAMES)[number];

/** The timings a round runs per body and variant, in order: after repset's timing, then alone. */
export const TIMINGS = ["after-timing", "alone"] as const;

export type Timing = (typeof TIMINGS)[number];

/** A kept file's name as `keptFile` writes it: a change to `keptFile` changes this pattern. */
const KEPT_FILE = new RegExp(`^(?:${MEASURE_NAMES.join("|")})-.+\\.jsonl$`, "u");

/** What a process's pass read: its median, `null` with no clean pair, its end count, its flags. */
interface PassOutcome {
  readonly reading: number | null;
  readonly callsPerSample: number;
  readonly flaggedPairs: number;
}

/**
 * What a `reading` process also kept: the calls per sample its pass started at, the pass's wall
 * time in milliseconds, and the process's peak resident memory in bytes.
 */
export interface PassCost {
  readonly startCalls: number;
  readonly wallMs: number;
  readonly peakResidentBytes: number;
}

/** One kept line's process. */
export interface KeptIdentity {
  readonly round: number;
  readonly measure: MeasureName;
  readonly body: string;
  readonly timing: Timing;
  readonly variant: string;
}

/** A kept line of a process whose pass ran; a `reading` line also holds the pass's cost. */
export interface ReadLine extends KeptIdentity, PassOutcome, Partial<PassCost> {
  readonly error: null;
}

/** A kept line of a process that failed. */
interface FailedLine extends KeptIdentity {
  readonly reading: null;
  readonly callsPerSample: null;
  readonly flaggedPairs: null;
  readonly error: string;
}

export type KeptLine = ReadLine | FailedLine;

/** What a kept line holds of its process beside its identity. */
type KeptOutcome = Omit<ReadLine, keyof KeptIdentity> | Omit<FailedLine, keyof KeptIdentity>;

/** The outcome fields a failed line holds as `null`. */
const FAILED_FIELDS = ["reading", "callsPerSample", "flaggedPairs"];

/** Whether `name` is one of {@link MEASURE_NAMES}. */
export function isMeasure(name: unknown): name is MeasureName {
  return MEASURE_NAMES.some((measure) => measure === name);
}

function isTiming(name: unknown): name is Timing {
  return TIMINGS.some((timing) => timing === name);
}

/** The name of the file that keeps a process's line, a space in a variant's name written `-`. */
export function keptFile({ measure, body, timing, variant }: Omit<KeptIdentity, "round">): string {
  return `${measure}-${body}-${timing}-${variant.replaceAll(" ", "-")}.jsonl`;
}

/** Whether `value` is a reading: a finite number, or `null` when no pair was clean. */
function isReading(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

/**
 * Reads what a `reading` pass cost.
 *
 * @param value - What a child wrote once its pass ran, or a kept line.
 * @returns The calls per sample the pass started at, its wall time and the process's peak, or
 *   `undefined` when the calls are not a whole number of 1 or more, the wall time is not a finite
 *   number of 0 or more, or the peak is not a whole number of 0 or more.
 */
function passCostOf(value: unknown): PassCost | undefined {
  const startCalls = property(value, "startCalls");
  const wallMs = property(value, "wallMs");
  const peakResidentBytes = property(value, "peakResidentBytes");
  const timed = typeof wallMs === "number" && Number.isFinite(wallMs) && wallMs >= 0;
  if (!isCount(startCalls, 1) || !timed || !isCount(peakResidentBytes, 0)) return undefined;
  return { startCalls, wallMs, peakResidentBytes };
}

/**
 * Reads what a pass read.
 *
 * @param value - What a child wrote once its pass ran, or a kept line.
 * @param measure - The measure the pass ran under.
 * @returns The reading, the calls per sample the pass ended at and the pairs it flagged, and under
 *   `reading` also what the pass cost (see {@link passCostOf}); `undefined` when the reading is not
 *   a finite number or `null`, the calls are not a whole number of 1 or more, the flagged pairs are
 *   not a whole number of 0 or more, or a `reading` pass's cost is not one.
 */
export function passOutcomeOf(
  value: unknown,
  measure: MeasureName,
): (PassOutcome & Partial<PassCost>) | undefined {
  const reading = property(value, "reading");
  const callsPerSample = property(value, "callsPerSample");
  const flaggedPairs = property(value, "flaggedPairs");
  if (!isReading(reading) || !isCount(callsPerSample, 1) || !isCount(flaggedPairs, 0)) {
    return undefined;
  }
  const outcome = { reading, callsPerSample, flaggedPairs };
  if (measure !== "reading") return outcome;
  const cost = passCostOf(value);
  return cost === undefined ? undefined : { ...outcome, ...cost };
}

/** The outcome of a process that failed: its error, and no reading. */
export function failedOutcome(error: string): Omit<FailedLine, keyof KeptIdentity> {
  return { reading: null, callsPerSample: null, flaggedPairs: null, error };
}

/**
 * Reads one kept line.
 *
 * @param text - The line.
 * @param name - The name of the file it is in.
 * @returns The line, or `undefined` when it is not JSON, its round is not a whole number of 1 or
 *   more, its measure, body, timing and variant do not name its file, or it holds neither what a
 *   pass read nor an error alone.
 */
function keptLineFrom(text: string, name: string): KeptLine | undefined {
  return parsedKeptLine(
    text,
    (value) => keptIdentityOf(value, name),
    (value, { measure }) => keptOutcomeOf(value, measure),
  );
}

/**
 * Reads what a kept line names: its round, measure, body, timing and variant.
 *
 * @param value - The parsed line.
 * @param name - The name of the file it is in.
 * @returns The five, or `undefined` when the round is not a whole number of 1 or more, or the
 *   measure, body, timing and variant do not name the file.
 */
function keptIdentityOf(value: unknown, name: string): KeptIdentity | undefined {
  const [round, measure, body, timing, variant] = [
    "round",
    "measure",
    "body",
    "timing",
    "variant",
  ].map((key) => property(value, key));
  if (!isCount(round, 1) || !isMeasure(measure) || !isTiming(timing)) return undefined;
  if (typeof body !== "string" || typeof variant !== "string") return undefined;
  const identity = { round, measure, body, timing, variant };
  return keptFile(identity) === name ? identity : undefined;
}

/**
 * Reads what a kept line holds of its process's end.
 *
 * @param value - The parsed line.
 * @param measure - The measure the line names.
 * @returns What a pass read with a `null` error, or an error with no reading; `undefined` when the
 *   line holds neither alone.
 */
function keptOutcomeOf(value: unknown, measure: MeasureName): KeptOutcome | undefined {
  if (property(value, "error") === null) {
    const outcome = passOutcomeOf(value, measure);
    return outcome === undefined ? undefined : { ...outcome, error: null };
  }
  const error = failureIn(value, FAILED_FIELDS);
  return error === undefined ? undefined : failedOutcome(error);
}

/**
 * Reads every kept line in `dir`.
 *
 * @param dir - The directory `--out` kept them in.
 * @returns The lines, file by file in the directory's order.
 * @throws Error naming `dir` when it keeps no file, or naming the file and line that is not a kept
 *   line (see {@link keptLineFrom}).
 * @throws The filesystem error from reading `dir` or a kept file.
 */
export function keptLines(dir: string): KeptLine[] {
  return keptLinesIn(dir, KEPT_FILE, keptLineFrom, "<measure>-<body>-<timing>-<variant>.jsonl");
}
