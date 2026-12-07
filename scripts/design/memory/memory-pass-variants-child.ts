/**
 * The memory pass variants probe's process: runs repset's memory pass once on one body of
 * `memory-pass-bodies.ts` under one variant of one measure, and writes what it read, as
 * `memory-pass-variants.ts` reads it, to a file.
 *
 *   node <repset's child flags> [<node flags>] memory-pass-variants-child.ts <measure> <body>
 *     <timing> <variant> <fill bytes> <reading file>
 *
 * It runs the pass through the built package, `measureMemory` with repset's sample reading and
 * collection detector, after repset's timing of the body for `after-timing`, and alone for `alone`.
 * The variants:
 *
 * - `collection`, `repset`: repset's forced collection before each sample, a minor one then a full
 *   one, from 64 calls per sample. `no-collection`: no collection before a sample, from 64.
 * - `start`, a whole number of 1 or more: repset's forced collection, from that many calls.
 * - `reading`, on a body of `READING_BODIES`: repset's forced collection, then a young filler of the
 *   fill bytes, before each sample, from 64 calls. `heap-used` reads each sample as the change in
 *   `process.memoryUsage().heapUsed` and counts no allocation, so the allocation budget never
 *   lowers its start; `repset` reads repset's own count. `repset <budget>` is `repset` under a
 *   sample allocation budget of `SAMPLE_BUDGETS`; a ` 1m` suffix changes nothing here, since
 *   the script starts its process with the semi-space flag.
 *
 * It writes the median bytes per call of the kept pairs, `null` when no pair was clean, the calls
 * per sample the pass ended at, and the pairs it flagged on its way there:
 * `{"reading": <bytes per call> | null, "callsPerSample": <n>, "flaggedPairs": <n>}`; under
 * `reading`, also the calls per sample its first sample took, the pass's wall time and the
 * process's peak resident memory: `"startCalls": <n>, "wallMs": <ms>, "peakResidentBytes": <n>`.
 * When the run fails, or the measure, body, timing or variant is not known, it writes
 * `{"error": "<phase>: <message>"}` and exits 1.
 *
 * It imports only built modules, the bodies and the start they share with the script, as repset's
 * own child does.
 */
import { writeFileSync } from "node:fs";

import type { MeasuredMemory } from "../../../dist/child-protocol.js";
import {
  type CollectionDetector,
  gcProfilerDetector,
  measureMemory,
  sampledHeapReading,
  type SampleReading,
} from "../../../dist/child.js";
import { type Case, collectGarbage, measure, MeasureError } from "../../../dist/measure/measure.js";
import { thrownMessage } from "../../../dist/utils.js";
import { BODIES, type PassBody, READING_BODIES } from "./memory-pass-bodies.js";
import { REPSET_START, SAMPLE_BUDGETS, START } from "./pass-start.js";

type Collector = NonNullable<typeof globalThis.gc>;

/** What a process writes once its pass ran. */
interface Written {
  readonly reading: number | null;
  readonly callsPerSample: number;
  readonly flaggedPairs: number;
}

/** What a `reading` process writes once its pass ran. */
interface ReadingWritten extends Written {
  readonly startCalls: number;
  readonly wallMs: number;
  readonly peakResidentBytes: number;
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

/** The `reading` pass's settings under a variant: also its sample reading and allocation budget. */
interface ReadingSettings extends PassSettings {
  readonly reading: () => Promise<SampleReading>;
  readonly sampleAllocations: number | undefined;
}

/** Where the young filler before a `reading` sample stays alive until the next sample's collection. */
const filler: { value: unknown } = { value: undefined };

/** The most slots of one filler piece: 64 KiB of slots, so no piece reaches the large-object space. */
const FILLER_PIECE_SLOTS = 8192;

/** The bytes of an array's two headers, which `memory-pass-bodies.ts` counts beside its slots. */
const ARRAY_HEADERS = 48;

/**
 * Allocates about `bytes` of young arrays, each under the 128 KiB past which an array goes to the
 * large-object space and moves nothing in the young generation.
 *
 * @param bytes - The bytes to allocate, 0 or more.
 * @returns The arrays, which the caller keeps alive.
 */
function youngFiller(bytes: number): unknown[][] {
  const pieces: unknown[][] = [];
  let left = bytes;
  while (left > ARRAY_HEADERS) {
    const slots = Math.min(FILLER_PIECE_SLOTS, Math.floor((left - ARRAY_HEADERS) / 8));
    pieces.push(Array.from({ length: slots }));
    left -= ARRAY_HEADERS + 8 * slots;
  }
  return pieces;
}

/**
 * The collection before a `reading` sample: repset's forced collection, then a young filler, so a
 * process starts its samples `fill` bytes further along a young-generation page.
 *
 * @param fill - The filler's bytes.
 * @returns The step, handed the exposed collector.
 */
function collectThenFill(fill: number): (gc: Collector) => void {
  return (gc) => {
    filler.value = undefined;
    collectGarbage(gc);
    filler.value = youngFiller(fill);
  };
}

/**
 * Reads each sample as the change in `heapUsed`, and counts no allocation, so the pass starts at
 * its starting calls whatever a call allocates.
 *
 * @returns The reading.
 */
function heapUsedReading(): Promise<SampleReading> {
  let started = 0;
  return Promise.resolve({
    start: () => {
      started = process.memoryUsage().heapUsed;
    },
    stop: () => process.memoryUsage().heapUsed - started,
    allocations: (call) => {
      call();
      return 0;
    },
  });
}

/**
 * Reads the young filler's bytes the script passes.
 *
 * @param fill - The bytes, as text.
 * @returns The bytes.
 * @throws Error naming `fill` when it is not a whole number of 0 or more.
 */
function fillBytesOf(fill: string): number {
  const bytes = Number(fill);
  if (fill === "" || !Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`no fill ${fill}`);
  return bytes;
}

/**
 * What a `reading` variant sets: its sample reading, and its sample allocation budget, repset's own
 * when `undefined`.
 */
type ReadingVariant = Pick<ReadingSettings, "reading" | "sampleAllocations">;

/**
 * The `reading` variants by name: `heap-used` and `repset`, alone or followed by ` 1m`, which the
 * script runs with a 1 MiB semi-space and the child reads alike, and `repset <budget>` for each
 * budget of `SAMPLE_BUDGETS`.
 */
const READING_VARIANT_SETTINGS: ReadonlyMap<string, ReadingVariant> = new Map([
  ...["", " 1m"].flatMap((suffix): [string, ReadingVariant][] => [
    [`heap-used${suffix}`, { reading: heapUsedReading, sampleAllocations: undefined }],
    [`repset${suffix}`, { reading: sampledHeapReading, sampleAllocations: undefined }],
  ]),
  ...[...SAMPLE_BUDGETS].map(([label, budget]): [string, ReadingVariant] => [
    `repset ${label}`,
    { reading: sampledHeapReading, sampleAllocations: budget },
  ]),
]);

/**
 * Reads a `reading` variant (see {@link READING_VARIANT_SETTINGS}).
 *
 * @param variant - The variant's name.
 * @returns Its sample reading and sample allocation budget.
 * @throws Error naming the variant when it is not known.
 */
function readingVariantOf(variant: string): ReadingVariant {
  const settings = READING_VARIANT_SETTINGS.get(variant);
  if (settings === undefined) throw new Error(`no variant ${variant} of measure reading`);
  return settings;
}

/**
 * Reads the `reading` pass's settings under a variant.
 *
 * @param variant - The variant (see {@link readingVariantOf}).
 * @param fill - The young filler's bytes before each sample, as the script passes it.
 * @returns The collection and filler before each sample, the calls per sample the pass starts at,
 *   the sample reading, and the sample allocation budget, repset's own when `undefined`.
 * @throws Error naming the variant when it is not known, or the fill when it is not a whole number
 *   of 0 or more.
 */
export function readingSettingsOf(variant: string, fill: string): ReadingSettings {
  const collect = collectThenFill(fillBytesOf(fill));
  return { collect, startCalls: REPSET_START, ...readingVariantOf(variant) };
}

/**
 * Finds a body of `memory-pass-bodies.ts`.
 *
 * @param bodies - The bodies to look in.
 * @param body - The body's name.
 * @returns Its case.
 * @throws Error naming `body` when no body has that name.
 */
function caseOf(bodies: readonly PassBody[], body: string): Case<unknown> {
  const found = bodies.find(({ name }) => name === body);
  if (found === undefined) throw new Error(`memory-pass-bodies.ts holds no body ${body}`);
  return found.benchmark;
}

/**
 * What the script asks of a process, as its arguments give it: the measure, `collection`, `start`
 * or `reading`; the body's name; the timing, `after-timing` or `alone`; the variant of the measure;
 * and the young filler's bytes before each `reading` sample.
 */
interface PassRequest {
  readonly measureName: string;
  readonly body: string;
  readonly timing: string;
  readonly variant: string;
  readonly fill: string;
}

/**
 * Runs the pass once on a body.
 *
 * @param request - The measure, body, timing, variant and fill.
 * @returns What the pass read.
 * @throws Error naming what is not known: the measure, variant, body, timing or `reading`'s fill.
 * @throws MeasureError from the timing or the pass, as `measure` and `measureMemory` throw it.
 */
async function passReading({
  measureName,
  body,
  timing,
  variant,
  fill,
}: PassRequest): Promise<Written | ReadingWritten> {
  if (measureName === "reading") {
    const settings = readingSettingsOf(variant, fill);
    return readingPassOf(caseOf(READING_BODIES, body), timing, settings);
  }
  const settings = settingsOf(measureName, variant);
  return passReadingOf(caseOf(BODIES, body), timing, settings);
}

/**
 * Runs repset's timing of a case first when the timing asks for it.
 *
 * @param benchmark - The case.
 * @param timing - `after-timing`, repset's timing of the case first, or `alone`.
 * @throws Error naming the timing when it is not known.
 * @throws MeasureError from the timing, as `measure` throws it.
 */
async function timeFirst(benchmark: Case<unknown>, timing: string): Promise<void> {
  if (timing === "after-timing") await measure(benchmark);
  else if (timing !== "alone") throw new Error(`no timing ${timing}`);
}

/**
 * A case whose body counts its calls, and a sample reading that keeps the most calls any one sample
 * took: the calls per sample the pass started at, since the pass only ever halves them. The
 * counting stores a small integer and allocates nothing, so it leaves every reading as it is.
 *
 * @param benchmark - The case to count the calls of.
 * @param build - Builds the sample reading to wrap.
 * @returns The counting case, the wrapping reading's builder, and the most calls so far.
 */
function countingSampleCalls(
  benchmark: Case<unknown>,
  build: () => Promise<SampleReading>,
): {
  readonly benchmark: Case<unknown>;
  readonly reading: () => Promise<SampleReading>;
  readonly most: () => number;
} {
  let calls = 0;
  let atStart = 0;
  let most = 0;
  const { fn } = benchmark;
  return {
    benchmark: {
      ...benchmark,
      fn: (state) => {
        calls += 1;
        return fn(state);
      },
    },
    reading: async () => {
      const inner = await build();
      return {
        start: () => {
          atStart = calls;
          inner.start();
        },
        stop: () => {
          const bytes = inner.stop();
          most = Math.max(most, calls - atStart);
          return bytes;
        },
        allocations: (call) => inner.allocations(call),
        end: () => inner.end?.(),
      };
    },
    most: () => most,
  };
}

/**
 * Runs the `reading` pass once on a case, with the variant's sample reading and repset's collection
 * detector, timing the pass alone.
 *
 * @param benchmark - The case to read.
 * @param timing - `after-timing`, repset's timing of the case first, or `alone`.
 * @param settings - The collection and filler before each sample, the calls per sample the pass
 *   starts at, the sample reading and the sample allocation budget.
 * @returns What the pass read, the calls per sample it started at, its wall time in milliseconds,
 *   and the process's peak resident memory in bytes.
 * @throws Error naming the timing when it is not known.
 * @throws MeasureError from the timing or the pass, as `measure` and `measureMemory` throw it.
 */
async function readingPassOf(
  benchmark: Case<unknown>,
  timing: string,
  settings: ReadingSettings,
): Promise<ReadingWritten> {
  await timeFirst(benchmark, timing);
  const counting = countingFlaggedPairs(gcProfilerDetector);
  const calls = countingSampleCalls(benchmark, settings.reading);
  const began = performance.now();
  const memory = await measureMemory(
    calls.benchmark,
    {
      reading: calls.reading,
      detector: counting.detector,
      sampleAllocations: settings.sampleAllocations,
    },
    settings.collect,
    settings.startCalls,
  );
  const wallMs = performance.now() - began;
  return {
    ...writtenOf(memory, counting),
    startCalls: calls.most(),
    wallMs,
    peakResidentBytes: process.resourceUsage().maxRSS * 1024,
  };
}

/** What a pass read: the median of the kept pairs, the calls it ended at and the pairs it flagged. */
function writtenOf(memory: MeasuredMemory, counting: FlagCount): Written {
  return {
    reading: memory.stats?.median ?? null,
    callsPerSample: memory.sampling.callsPerSample,
    flaggedPairs: counting.flaggedPairs(),
  };
}

/**
 * Runs the pass once on a case, with repset's sample reading and collection detector.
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
  await timeFirst(benchmark, timing);
  const counting = countingFlaggedPairs(gcProfilerDetector);
  const memory = await measureMemory(
    benchmark,
    { detector: counting.detector },
    collect,
    startCalls,
  );
  return writtenOf(memory, counting);
}

/** Names what failed: a run's phase and message, or the message of anything else thrown. */
function failureOf(error: unknown): string {
  return error instanceof MeasureError
    ? `${error.phase}: ${error.message}`
    : `child: ${thrownMessage(error)}`;
}

if (import.meta.main) {
  const [measureName = "", body = "", timing = "", variant = "", fill = "", readingPath = ""] =
    process.argv.slice(2);
  try {
    writeFileSync(
      readingPath,
      JSON.stringify(await passReading({ measureName, body, timing, variant, fill })),
    );
  } catch (error) {
    writeFileSync(readingPath, JSON.stringify({ error: failureOf(error) }));
    process.exitCode = 1;
  }
}
