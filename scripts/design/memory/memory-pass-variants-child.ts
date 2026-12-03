/**
 * The memory pass variants probe's process: runs repset's memory pass once on one body of
 * `memory-pass-bodies.ts` under one variant of one measure, and writes what it read, as
 * `memory-pass-variants.ts` reads it, to a file.
 *
 *   node <repset's child flags> memory-pass-variants-child.ts <measure> <body> <timing> <variant>
 *     <reading file>
 *
 * It runs the pass through the built package, `measureMemory` with repset's heap reading and
 * collection detector, after repset's timing of the body for `after-timing`, and alone for `alone`.
 * The variants:
 *
 * - `collection`, `repset`: repset's forced collection before each sample, a minor one then a full
 *   one, from 64 calls per sample. `no-collection`: no collection before a sample, from 64.
 * - `start`, a whole number of 1 or more: repset's forced collection, from that many calls.
 *
 * It writes the median bytes per call of the kept pairs, `null` when no pair was clean, the calls
 * per sample the pass ended at, and the pairs it flagged on its way there:
 * `{"reading": <bytes per call> | null, "callsPerSample": <n>, "flaggedPairs": <n>}`. When the run
 * fails, or the measure, body, timing or variant is not known, it writes
 * `{"error": "<phase>: <message>"}` and exits 1.
 *
 * It imports only built modules, the bodies and the start they share with the script, as repset's
 * own child does.
 */
import { writeFileSync } from "node:fs";

import { type CollectionDetector, gcProfilerDetector, measureMemory } from "../../../dist/child.js";
import { type Case, collectGarbage, measure, MeasureError } from "../../../dist/measure/measure.js";
import { thrownMessage } from "../../../dist/utils.js";
import { BODIES } from "./memory-pass-bodies.js";
import { REPSET_START, START } from "./pass-start.js";

type Collector = NonNullable<typeof globalThis.gc>;

/** What a process writes once its pass ran. */
interface Written {
  readonly reading: number | null;
  readonly callsPerSample: number;
  readonly flaggedPairs: number;
}

/** A detector builder that counts the pairs it flagged, and the count so far. */
interface FlagCount {
  readonly detector: () => Promise<CollectionDetector>;
  readonly flaggedPairs: () => number;
}

/**
 * Wraps a detector builder to count the flagged pairs: the pass samples the body, then the empty
 * function, so every two samples make one pair, flagged when either sample counted a collection.
 * The wrapper allocates nothing between a sample's two readings, so it leaves them as they are.
 *
 * @param build - Builds the detector to wrap.
 * @returns The wrapping builder, whose detectors pass each count on, and the flagged pairs so far
 *   over every detector it built.
 */
export function countingFlaggedPairs(build: () => Promise<CollectionDetector>): FlagCount {
  let samples = 0;
  let flagged = 0;
  let pairFlagged = false;
  return {
    detector: async () => {
      const inner = await build();
      return {
        start: () => {
          inner.start();
        },
        stop: () => {
          const counted = inner.stop();
          pairFlagged ||= counted > 0;
          samples += 1;
          if (samples % 2 === 0) {
            if (pairFlagged) flagged += 1;
            pairFlagged = false;
          }
          return counted;
        },
      };
    },
    flaggedPairs: () => flagged,
  };
}

/** Collects nothing: the `no-collection` variant's step before each sample. */
function noCollection(): void {
  // The pass samples straight after the previous sample, with no collection.
}

/** The pass's settings under a variant: the collection before each sample, the calls it starts at. */
interface PassSettings {
  readonly collect: (gc: Collector) => void;
  readonly startCalls: number;
}

/**
 * Reads the pass's settings under a variant of a measure.
 *
 * @param measureName - `collection` or `start`.
 * @param variant - The variant of the measure.
 * @returns The collection before each sample and the calls per sample the pass starts at.
 * @throws Error naming the measure and variant when either is not known.
 */
export function settingsOf(measureName: string, variant: string): PassSettings {
  if (measureName === "collection" && variant === "repset") {
    return { collect: collectGarbage, startCalls: REPSET_START };
  }
  if (measureName === "collection" && variant === "no-collection") {
    return { collect: noCollection, startCalls: REPSET_START };
  }
  if (measureName === "start" && START.test(variant)) {
    return { collect: collectGarbage, startCalls: Number(variant) };
  }
  throw new Error(`no variant ${variant} of measure ${measureName}`);
}

/**
 * Finds a body of `memory-pass-bodies.ts`.
 *
 * @param body - The body's name.
 * @returns Its case.
 * @throws Error naming `body` when no body has that name.
 */
function caseOf(body: string): Case<unknown> {
  const found = BODIES.find(({ name }) => name === body);
  if (found === undefined) throw new Error(`memory-pass-bodies.ts holds no body ${body}`);
  return found.benchmark;
}

/**
 * Runs the pass once on a body.
 *
 * @param measureName - `collection` or `start`.
 * @param body - The body's name.
 * @param timing - `after-timing`, repset's timing of the body first, or `alone`.
 * @param variant - The variant of the measure.
 * @returns What the pass read.
 * @throws Error naming what is not known: the measure, variant, body or timing.
 * @throws MeasureError from the timing or the pass, as `measure` and `measureMemory` throw it.
 */
async function passReading(
  measureName: string,
  body: string,
  timing: string,
  variant: string,
): Promise<Written> {
  const settings = settingsOf(measureName, variant);
  return passReadingOf(caseOf(body), timing, settings);
}

/**
 * Runs the pass once on a case, with repset's heap reading and collection detector.
 *
 * @param benchmark - The case to read.
 * @param timing - `after-timing`, repset's timing of the case first, or `alone`.
 * @param settings - The collection before each sample and the calls per sample the pass starts at.
 * @returns What the pass read.
 * @throws Error naming the timing when it is not known.
 * @throws MeasureError from the timing or the pass, as `measure` and `measureMemory` throw it.
 */
export async function passReadingOf(
  benchmark: Case<unknown>,
  timing: string,
  { collect, startCalls }: PassSettings,
): Promise<Written> {
  if (timing === "after-timing") await measure(benchmark);
  else if (timing !== "alone") throw new Error(`no timing ${timing}`);
  const counting = countingFlaggedPairs(gcProfilerDetector);
  const memory = await measureMemory(
    benchmark,
    { detector: counting.detector },
    collect,
    startCalls,
  );
  return {
    reading: memory.stats?.median ?? null,
    callsPerSample: memory.sampling.callsPerSample,
    flaggedPairs: counting.flaggedPairs(),
  };
}

/** Names what failed: a run's phase and message, or the message of anything else thrown. */
function failureOf(error: unknown): string {
  return error instanceof MeasureError
    ? `${error.phase}: ${error.message}`
    : `child: ${thrownMessage(error)}`;
}

if (import.meta.main) {
  const [measureName = "", body = "", timing = "", variant = "", readingPath = ""] =
    process.argv.slice(2);
  try {
    writeFileSync(
      readingPath,
      JSON.stringify(await passReading(measureName, body, timing, variant)),
    );
  } catch (error) {
    writeFileSync(readingPath, JSON.stringify({ error: failureOf(error) }));
    process.exitCode = 1;
  }
}
