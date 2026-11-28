// fallow-ignore-file code-duplication -- the pre-fix baseline, kept as it ran so the `baseline`
// sides read the reference the earlier rounds read; the check's own copy now lives in its bench file

// The timing accuracy check's baseline before it moved into repset's child, kept for the
// diagnosis's `baseline` sides: one body timed in a bare loop, nothing around the body call but the
// loop and the clock reads. It runs at the calls per sample and sample count repset's child
// reported, and prints `{"median": <ns per call>, "cpuStart", "cpuEnd", "threadCpus"}` on stdout:
// the CPU the process ran on before and after timing and the CPU each of its threads ran on after,
// each `null` where `/proc` does not exist.
//
//   <node --import tsx | bun> --expose-gc baseline-child.ts <body> <calls per sample> <samples>
//
// The `/proc` readers are `cpu-record.ts`'s, copied: importing them would load a module the
// baseline never loads, a second difference.
import { readdirSync, readFileSync } from "node:fs";

import { exposedGc, summarize } from "../../src/measure/measure.js";
import { WARMUP_MIN_MS, WARMUP_MIN_SAMPLES } from "../../src/measure/sampler.js";
import {
  BODIES,
  BODY_NAMES,
  type BodyName,
  buildState,
  positionSum,
  type State,
} from "../check-timing-accuracy/bodies.js";

declare global {
  /** Holds the moved positions after timing, so no engine treats the body's work as dead. */
  var benchSink: number | undefined;
}

/** Index of `processor` (field 39 of a `stat` file) among the fields after the command name. */
const PROCESSOR_INDEX_AFTER_NAME = 36;

/** Whether `error` is the error a read of a missing file throws. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Reads the CPU a process or thread last ran on from its `/proc` `stat` file: `cpu-record.ts`'s
 * `statCpu`, copied.
 *
 * @param path - The `stat` file to read.
 * @returns The `processor` field, or `null` when the stat file does not exist.
 * @throws Error naming the line read, when it holds no valid `processor` field.
 * @throws Whatever reading the file throws other than an `ENOENT` error, unwrapped.
 */
// fallow-ignore-next-line complexity -- a copy of `cpu-record.ts`'s `statCpu` (see the file header); it runs only in the spawned child, and coverage covers `src/` alone
function statCpu(path: string): number | null {
  let line: string;
  try {
    line = readFileSync(path, "utf8").trim();
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const nameEnd = line.lastIndexOf(")");
  const afterName = nameEnd === -1 ? "" : line.slice(nameEnd + 1);
  const processor = afterName.trim().split(/\s+/)[PROCESSOR_INDEX_AFTER_NAME];
  if (processor === undefined || !/^\d+$/.test(processor)) {
    throw new Error(`no processor field in ${path} line '${line}'`);
  }
  return Number(processor);
}

/**
 * Reads the CPU each thread of this process last ran on: `cpu-record.ts`'s `threadCpus`, copied.
 *
 * @returns Each thread's `processor` field in listing order, without the threads that ended between
 *   the listing and their stat read; `null` when `/proc/self/task` does not exist.
 * @throws Error naming the line read, when a stat line holds no valid `processor` field.
 * @throws Whatever listing or reading throws other than an `ENOENT` error, unwrapped.
 */
// fallow-ignore-next-line complexity -- a copy of `cpu-record.ts`'s `threadCpus` (see the file header); it runs only in the spawned child, and coverage covers `src/` alone
function threadCpus(): number[] | null {
  let threadIds: string[];
  try {
    threadIds = readdirSync("/proc/self/task");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const cpus: number[] = [];
  for (const threadId of threadIds) {
    const cpu = statCpu(`/proc/self/task/${threadId}/stat`);
    if (cpu !== null) cpus.push(cpu);
  }
  return cpus;
}

const [name = "", callsArg = "", samplesArg = ""] = process.argv.slice(2);
const calls = Number(callsArg);
const samples = Number(samplesArg);
if (!isBodyName(name)) throw new Error(`unknown body '${name}': expected ${BODY_NAMES.join(", ")}`);
if (!isPositiveInteger(calls)) throw new Error(`bad calls per sample '${callsArg}'`);
if (!isPositiveInteger(samples)) throw new Error(`bad sample count '${samplesArg}'`);
const collect = exposedGc();

const body = BODIES[name];
// The baseline loads Bun's `noInline` itself, never through repset's `runtimeNoInline`: the check
// compares repset with this loop, so a repset that stops keeping its body out of line must move
// repset's reading alone.
if ("Bun" in globalThis) {
  const { noInline } = await import("bun:jsc");
  noInline(body);
}

function isBodyName(value: string): value is BodyName {
  return BODY_NAMES.some((known) => known === value);
}

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/**
 * Runs a minor collection, then a full one, as repset does before its timed samples.
 *
 * The baseline runs its own copy of repset's `collectGarbage`, never the import: the check compares
 * repset with this loop, so a change to how repset collects must move repset's reading alone.
 *
 * @param gc - The engine's exposed collector.
 * @throws Whatever the collector throws, unwrapped.
 */
function collectGarbage(gc: NodeJS.GCFunction): void {
  gc({ type: "minor" });
  gc();
}

/**
 * Warms the body with the timed loop's own batches until both repset's warmup time and warmup
 * batch floor have passed, collects once, then times `samples` batches.
 *
 * The loops live in a function: top-level loops run several times slower on Node. Both stay
 * inline here, since this function is the baseline: a helper around the inner loop changes the code
 * the body call runs inside.
 *
 * @param state - The points the body moves.
 * @param gc - The engine's exposed collector.
 * @returns Each timed batch's span in milliseconds, in the order the batches ran.
 * @throws Whatever the exposed collector or the body throws, unwrapped.
 */
// fallow-ignore-next-line complexity -- the baseline's loops stay inline; see the doc comment
function run(state: State, gc: NodeJS.GCFunction): Float64Array {
  const warmEnd = performance.now() + WARMUP_MIN_MS;
  let warmed = 0;
  while (warmed < WARMUP_MIN_SAMPLES || performance.now() < warmEnd) {
    for (let call = 0; call < calls; call++) body(state);
    warmed += 1;
  }
  collectGarbage(gc);
  const spans = new Float64Array(samples);
  for (let sample = 0; sample < samples; sample++) {
    const start = performance.now();
    for (let call = 0; call < calls; call++) body(state);
    spans[sample] = performance.now() - start;
  }
  return spans;
}

const state = buildState();
const cpuStart = statCpu(`/proc/${process.pid}/stat`);
const spans = run(state, collect);
const cpuEnd = statCpu(`/proc/${process.pid}/stat`);
const cpus = threadCpus();
globalThis.benchSink = positionSum(state);
const { median } = summarize(spans, samples, calls);
process.stdout.write(`${JSON.stringify({ median, cpuStart, cpuEnd, threadCpus: cpus })}\n`);
