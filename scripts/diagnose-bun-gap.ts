/**
 * The Bun gap diagnosis: on Bun only, it times each body of the timing accuracy check at one call
 * per sample with repset, with the check's baseline child, with every baseline variant of
 * `diagnose-bun-gap/variant-child.ts`, with the check's baseline case run through repset's child
 * entry, with the baseline children of `diagnose-bun-gap/` that each add one piece of repset's
 * child, with the baseline child under a Node parent, and with repset's child started directly, and
 * appends one JSON line per process to the `--out` file. Each line holds the CPUs the process that
 * timed the body ran on: the children print them, and the bench file's cases append them to the
 * file `DIAGNOSE_CPU_FILE` names, a fresh one per reading.
 *
 *   node --import tsx scripts/diagnose-bun-gap.ts --out <file> [--cycles <n>] [--sides <list>]
 *     [--pin | --interleave [--seed <n>]] [--job <n>]
 *
 * `--interleave` runs half the cycles pinned and half unpinned, in an order drawn from `--seed`, or
 * from a seed the driver draws and records in the header.
 *
 * `--job` is the index of the CI matrix job the run belongs to, which the header records.
 *
 * Run it from the repository root, as the Taskfile does: every path it hands a child is relative to
 * the current directory, except repset's child entry and the bench file its requests name, which
 * are absolute because the child reads absolute paths only. It reads `dist/`, so build first.
 * Nothing in it runs two children at once: the diagnosis is a measurement, and a second process
 * would move every reading.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ChildRequest, MeasureRequest } from "../src/child-protocol.js";
import { isFailed, readResult, type ResultByMode } from "../src/child-result.js";
import { childRuntimeFlags, howItEnded } from "../src/children.js";
import { DEFAULT_MIN_SAMPLES, DEFAULT_MIN_TIME } from "../src/measure/measure.js";
import { property, thrownMessage, valueAt } from "../src/utils.js";
import { baselineMedian, baselineSpawn } from "./check-timing-accuracy.js";
import { BODY_NAMES, type BodyName, benchName } from "./check-timing-accuracy/bodies.js";
import { CPU_FILE_VAR } from "./diagnose-bun-gap/cpu-record.js";
import { applyAffinity, cycleSetups } from "./diagnose-bun-gap/cycle-setup.js";
import { headerRecord } from "./diagnose-bun-gap/header.js";
import { liveDependencies } from "./diagnose-bun-gap/live-dependencies.js";
import {
  BASELINE_PIECES,
  type BaselinePiece,
  parseOptions,
  type Side,
} from "./diagnose-bun-gap/options.js";

/** How one child process ended and what it printed on stdout. */
export interface ChildRun {
  /** Set when the process could not start. */
  readonly error?: Error | undefined;
  readonly status: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stdout: string;
  /** What the child wrote on file descriptor 3, when the spawn asked for it. */
  readonly result?: string | undefined;
  /** What the child wrote on stderr, when the spawn asked for its result. */
  readonly stderr?: string | undefined;
}

/** How a spawn sets up the child's descriptors and environment. */
export interface SpawnOptions {
  /**
   * Whether the child gets a pipe on file descriptor 3, read into `result`, and
   * one on stderr, read into `stderr`.
   */
  readonly result: boolean;
  /** The child's environment; the driver's own when absent. */
  readonly env?: NodeJS.ProcessEnv | undefined;
}

/** Runs `command` with `args` to its end, one process at a time. */
export type Spawner = (
  command: string,
  args: readonly string[],
  options?: SpawnOptions,
) => ChildRun;

/** What one repset run reports about its one process. */
export interface RepsetSample {
  /** Nanoseconds per call. */
  readonly median: number;
  readonly sampleCount: number;
}

/** What the diagnosis reads outside its child processes. */
export interface Readers {
  /**
   * Runs repset once on Bun, at one call per sample, on `body`; given a `cpuFile`, the bench file's
   * case appends its CPU record there.
   */
  readonly repset: (body: BodyName, cpuFile?: string) => RepsetSample;
  /** Returns the text of the file at a path, or `undefined` when it cannot be read. */
  readonly file: (path: string) => string | undefined;
}

/** The machine and process the diagnosis runs in. */
export interface Environment {
  /** The executable the baseline, variant and repset children start on, and its version. */
  readonly bun: { readonly executable: string; readonly version: string };
  readonly variables: Readonly<Record<string, string | undefined>>;
  /** The driver's own process id, which pinning applies to. */
  readonly pid: number;
  readonly cpuCount: number;
  readonly kernel: string;
  readonly nodeVersion: string;
  readonly now: () => Date;
  /** Draws the seed of an interleaved run that `--seed` does not give: a non-negative safe integer. */
  readonly drawSeed: () => number;
}

/** Everything {@link runDiagnosis} reads, starts and writes through. */
export interface Dependencies {
  readonly readers: Readers;
  readonly spawn: Spawner;
  /** Appends without truncating, once per record, so a stopped run keeps every finished record. */
  readonly append: (path: string, text: string) => void;
  /** Creates an empty directory of its own under the system's temporary directory and returns its path. */
  readonly temporaryDirectory: () => string;
  /** Removes a path and everything under it, and nothing when it does not exist. */
  readonly remove: (path: string) => void;
  readonly environment: Environment;
}

/** The CPUs the process that timed the body ran on, `null` where it reports none. */
interface Cpus {
  readonly cpuStart: number | null;
  readonly cpuEnd: number | null;
  /** The CPU each of the process's threads last ran on, at its end. */
  readonly threadCpus: readonly number[] | null;
}

/** What one process reports, as a reading record carries it. */
interface Measured extends Cpus {
  readonly median: number;
  readonly sampleCount: number;
  readonly firstHalfMedian: number | null;
  readonly secondHalfMedian: number | null;
  readonly p75: number | null;
  readonly p99: number | null;
}

const PIECE_NAMES: ReadonlySet<string> = new Set(BASELINE_PIECES);

const DIAGNOSE_DIR = join("scripts", "diagnose-bun-gap");
const BASELINE_CHILD = join(DIAGNOSE_DIR, "baseline-child.ts");
const VARIANT_CHILD = join(DIAGNOSE_DIR, "variant-child.ts");
const NODE_PARENT = join(DIAGNOSE_DIR, "node-parent.ts");
// Repset's child reads absolute paths only: its request names an absolute `file`.
const CHILD_ENTRY = fileURLToPath(new URL("../dist/child.js", import.meta.url));
const ABSOLUTE_BENCH_FILE = fileURLToPath(
  new URL("check-timing-accuracy/timing-accuracy.bench.ts", import.meta.url),
);

/**
 * The reading fields a side leaves null unless its process reports them: the variant children
 * report all seven, the baseline child and the bench file's cases the three CPU fields,
 * `baseline-proc` only `cpuStart` and `cpuEnd`.
 */
const NOT_REPORTED = {
  firstHalfMedian: null,
  secondHalfMedian: null,
  p75: null,
  p99: null,
  cpuStart: null,
  cpuEnd: null,
  threadCpus: null,
} as const;

function isBaselinePiece(side: Side): side is BaselinePiece {
  return PIECE_NAMES.has(side);
}

/**
 * Runs `read`, prefixing what it throws with `label`.
 *
 * @param label - What `read` reads, which the error names first.
 * @param read - The read to run.
 * @returns What `read` returns.
 * @throws Error starting with `label`, whose cause is what `read` threw.
 */
function labeled<T>(label: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new Error(`${label}: ${thrownMessage(error)}`, { cause: error });
  }
}

function exitOf(subject: string, run: ChildRun): string {
  return howItEnded(subject, { kind: "exit", code: run.status, signal: run.signal ?? null });
}

/** Throws when the child process could not start. */
function assertStarted(run: ChildRun): void {
  if (run.error !== undefined) {
    throw new Error(`cannot start the child: ${run.error.message}`, { cause: run.error });
  }
}

/**
 * Checks one child run and parses its last stdout line.
 *
 * @param run - The child's run.
 * @returns The parsed line, which holds a finite numeric `median`.
 * @throws Error when the child could not start, ended otherwise than with status 0, or printed no
 *   JSON line holding a finite median.
 */
function childOutput(run: ChildRun): unknown {
  assertStarted(run);
  if (run.status !== 0) {
    throw new Error(exitOf("the child", run));
  }
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  let printed: unknown;
  try {
    printed = JSON.parse(line);
  } catch {
    printed = undefined;
  }
  const median = property(printed, "median");
  if (typeof median !== "number" || !Number.isFinite(median)) {
    throw new Error("the child printed no finite median");
  }
  return printed;
}

function numberField(printed: unknown, key: string): number {
  const value = property(printed, key);
  if (typeof value !== "number") throw new Error(`the child printed no numeric ${key}`);
  return value;
}

function nullableField(printed: unknown, key: string): number | null {
  return property(printed, key) === null ? null : numberField(printed, key);
}

function nullableNumbersField(printed: unknown, key: string): readonly number[] | null {
  const value = property(printed, key);
  if (value === null) return null;
  if (!Array.isArray(value) || !value.every((item): item is number => typeof item === "number")) {
    throw new Error(`the child printed no list of numbers as ${key}`);
  }
  return value;
}

/** The three CPU fields of what a child printed or appended. */
function cpusOf(printed: unknown): Cpus {
  return {
    cpuStart: nullableField(printed, "cpuStart"),
    cpuEnd: nullableField(printed, "cpuEnd"),
    threadCpus: nullableNumbersField(printed, "threadCpus"),
  };
}

/**
 * Reads the one CPU record a process appended to its CPU file.
 *
 * @param text - The file's text; empty when the file does not exist.
 * @returns The record's CPUs.
 * @throws Error when the text holds no record or more than one, or its record does not parse or
 *   holds a CPU field of the wrong type.
 */
function cpuRecord(text: string): Cpus {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const [line] = lines;
  if (line === undefined || lines.length > 1) {
    throw new Error(`the child appended ${lines.length} CPU records, not one`);
  }
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch (error) {
    throw new Error(`the child's CPU record does not parse: ${thrownMessage(error)}`, {
      cause: error,
    });
  }
  return cpusOf(record);
}

/**
 * Runs `read` with a fresh CPU file for the bench file's case to append its record to, then reads
 * that record and removes the file's directory.
 *
 * @param dependencies - The temporary directory maker, the file reader and the remover.
 * @param read - Times the body in a process told to record its CPUs in the file it is given.
 * @returns What `read` measured, with the recorded CPUs and `null` for what such a process does
 *   not report.
 * @throws Whatever `read` throws, or an Error as {@link cpuRecord} says.
 * @throws Whatever creating or removing the directory throws.
 */
function readRecorded(
  dependencies: Dependencies,
  read: (cpuFile: string) => RepsetSample,
): Measured {
  const directory = dependencies.temporaryDirectory();
  try {
    const cpuFile = join(directory, "cpu.jsonl");
    const { median, sampleCount } = read(cpuFile);
    const cpus = cpuRecord(dependencies.readers.file(cpuFile) ?? "");
    return { median, sampleCount, ...NOT_REPORTED, ...cpus };
  } finally {
    dependencies.remove(directory);
  }
}

/** Starts the bun executable on `args`, after the flags repset's own children start with. */
function spawnOnBun(
  dependencies: Dependencies,
  args: readonly string[],
  options?: SpawnOptions,
): ChildRun {
  return dependencies.spawn(
    dependencies.environment.bun.executable,
    [...childRuntimeFlags("bun", undefined), ...args],
    options,
  );
}

/**
 * Starts repset's child entry on Bun with `request`, as repset's parent starts it, with a pipe for
 * the result on file descriptor 3.
 *
 * @param dependencies - The spawner and the bun executable.
 * @param request - What the child is asked to do.
 * @param env - The child's environment; the driver's own when absent.
 * @returns The run of a child that started.
 * @throws Error when the child could not start.
 */
function spawnChildEntry(
  dependencies: Dependencies,
  request: ChildRequest,
  env?: NodeJS.ProcessEnv,
): ChildRun {
  const run = spawnOnBun(dependencies, [CHILD_ENTRY, JSON.stringify(request)], {
    result: true,
    env,
  });
  assertStarted(run);
  return run;
}

/**
 * Starts one bun child on `script` with `args`, with the flags repset's own children start with.
 *
 * @param dependencies - The spawner and the bun executable.
 * @param script - The child script's path.
 * @param args - The arguments after the script path.
 * @returns The child's parsed output line.
 * @throws Error when the child fails as {@link childOutput} says.
 */
function runBunChild(dependencies: Dependencies, script: string, args: readonly string[]): unknown {
  return childOutput(spawnOnBun(dependencies, [script, ...args]));
}

/**
 * Starts repset's child entry on Bun with `request`, as repset's parent starts it, and reads the
 * result it writes on file descriptor 3.
 *
 * @param dependencies - The spawner and the bun executable.
 * @param request - What the child is asked to do.
 * @param env - The child's environment; the driver's own when absent.
 * @returns The result the child wrote.
 * @throws Error when the child could not start, wrote no result or one that does not answer
 *   `request`, or wrote a failed result.
 */
function runRepsetChild<R extends ChildRequest>(
  dependencies: Dependencies,
  request: R,
  env?: NodeJS.ProcessEnv,
): ResultByMode[R["mode"]] {
  const run = spawnChildEntry(dependencies, request, env);
  const read = readResult(run.result ?? "", request);
  if (typeof read === "string") throw new Error(`${exitOf("the child", run)}: ${read}`);
  if (isFailed(read)) {
    throw new Error(`the child failed in phase ${read.error.phase}: ${read.error.message}`);
  }
  return read;
}

/**
 * Lists the bench file's cases through repset's child and picks the one the repset side times.
 *
 * @param dependencies - The spawner and the bun executable.
 * @param body - The body whose case to pick.
 * @returns The id of the one listed case named as the repset side filters `body`.
 * @throws Error when the list request fails as {@link runRepsetChild} says, or lists no case or
 *   more than one by that name.
 */
function listedCaseId(dependencies: Dependencies, body: BodyName): string {
  const name = benchName(body);
  const listed = runRepsetChild(dependencies, { mode: "list", file: ABSOLUTE_BENCH_FILE });
  const matches = listed.cases.filter((listedCase) => listedCase.name === name);
  const [only] = matches;
  if (only === undefined || matches.length > 1) {
    throw new Error(`the bench file lists ${matches.length} cases named '${name}', not one`);
  }
  return only.id;
}

/**
 * Times one case at one call per sample through repset's child, started directly.
 *
 * @param dependencies - The spawner and the bun executable.
 * @param id - The case's id, as the list request gave it.
 * @param cpuFile - The file the case appends its CPU record to.
 * @returns The median and sample count the child measured.
 * @throws Error when the child fails as {@link runRepsetChild} says, or its timing holds no finite
 *   median.
 */
function readRepsetChild(dependencies: Dependencies, id: string, cpuFile: string): RepsetSample {
  const request: MeasureRequest = {
    mode: "measure",
    file: ABSOLUTE_BENCH_FILE,
    id,
    minTime: DEFAULT_MIN_TIME,
    minSamples: DEFAULT_MIN_SAMPLES,
    callsPerSample: 1,
    time: true,
    memory: false,
  };
  const env = { ...process.env, [CPU_FILE_VAR]: cpuFile };
  const stats = runRepsetChild(dependencies, request, env).time?.stats;
  if (stats === undefined || !Number.isFinite(stats.median)) {
    throw new Error("the child wrote no finite median");
  }
  return { median: stats.median, sampleCount: stats.sampleCount };
}

/**
 * Times `body`'s baseline case at one call per sample through repset's child entry on Bun, as the
 * timing accuracy check reads its baseline.
 *
 * @param dependencies - The spawner and the bun executable.
 * @param body - The body whose baseline case to run.
 * @param sampleCount - The sample count to run the case at.
 * @param cpuFile - The file the case appends its CPU record to.
 * @returns The median the case printed, in nanoseconds per call.
 * @throws Error when the child could not start, or as {@link baselineMedian} says.
 */
function readChildBaseline(
  dependencies: Dependencies,
  body: BodyName,
  sampleCount: number,
  cpuFile: string,
): number {
  const { request, env } = baselineSpawn(body, { callsPerSample: 1, sampleCount });
  const run = spawnChildEntry(dependencies, request, { ...env, [CPU_FILE_VAR]: cpuFile });
  return baselineMedian("repset's child entry", {
    status: run.status,
    signal: run.signal ?? null,
    written: run.result ?? "",
    stdout: run.stdout,
    stderr: run.stderr ?? "",
  });
}

/** What every reading of one body shares, fixed before the first cycle. */
interface BodySetup {
  /** The sample count baseline and variant children run at. */
  readonly sampleCount: number;
  /** The id of the body's case, which repset-child-direct measures; `undefined` when it does not run. */
  readonly caseId: string | undefined;
}

/**
 * Starts the side's process, or calls the repset reader, and turns what it reports into one
 * reading's fields.
 *
 * @param dependencies - The readers and the spawner.
 * @param side - The side to read.
 * @param body - The body to time.
 * @param setup - The body's fixed sample count and listed case id.
 * @returns What the process reported, with `null` for what its side does not report.
 * @throws Whatever the repset reader throws, or an Error when a child fails, a process that timed
 *   through the bench file left no single CPU record (see {@link readRecorded}), or
 *   repset-child-direct runs without a listed case id.
 */
function readSide(
  dependencies: Dependencies,
  side: Side,
  body: BodyName,
  setup: BodySetup,
): Measured {
  const { sampleCount, caseId } = setup;
  if (side === "repset") {
    return readRecorded(dependencies, (cpuFile) => dependencies.readers.repset(body, cpuFile));
  }
  if (side === "repset-child-direct") {
    if (caseId === undefined) throw new Error("no case id was listed for the body");
    return readRecorded(dependencies, (cpuFile) => readRepsetChild(dependencies, caseId, cpuFile));
  }
  if (side === "child-baseline" || side === "child-baseline-again") {
    return readRecorded(dependencies, (cpuFile) => ({
      median: readChildBaseline(dependencies, body, sampleCount, cpuFile),
      sampleCount,
    }));
  }
  return readScriptSide(dependencies, side, [body, "1", String(sampleCount)], sampleCount);
}

/**
 * Starts the side's own script on Bun — the baseline child (`baseline-child.ts`), a baseline piece
 * or the variant child — or the baseline child under a Node parent, and turns what it prints into
 * one reading's fields.
 *
 * @param dependencies - The spawner and the bun executable.
 * @param side - The side to read: one that starts a script of its own.
 * @param args - The body, the calls per sample and the sample count, as the scripts take them.
 * @param sampleCount - The sample count the script runs at.
 * @returns What the script reported, with `null` for what its side does not report.
 * @throws Error when the child fails as {@link childOutput} says or prints a field of the wrong
 *   type.
 */
function readScriptSide(
  dependencies: Dependencies,
  side: Side,
  args: readonly string[],
  sampleCount: number,
): Measured {
  if (side === "baseline" || side === "baseline-again" || side === "baseline-under-parent") {
    const printed =
      side === "baseline-under-parent"
        ? childOutput(dependencies.spawn(process.execPath, [NODE_PARENT, BASELINE_CHILD, ...args]))
        : runBunChild(dependencies, BASELINE_CHILD, args);
    return {
      median: numberField(printed, "median"),
      sampleCount,
      ...NOT_REPORTED,
      ...cpusOf(printed),
    };
  }
  if (isBaselinePiece(side)) {
    const printed = runBunChild(dependencies, join(DIAGNOSE_DIR, `${side}.ts`), args);
    const cpus =
      side === "baseline-proc"
        ? { cpuStart: nullableField(printed, "cpuStart"), cpuEnd: nullableField(printed, "cpuEnd") }
        : {};
    return { median: numberField(printed, "median"), sampleCount, ...NOT_REPORTED, ...cpus };
  }
  const printed = runBunChild(dependencies, VARIANT_CHILD, [side, ...args]);
  return {
    median: numberField(printed, "median"),
    sampleCount: numberField(printed, "sampleCount"),
    firstHalfMedian: nullableField(printed, "firstHalfMedian"),
    secondHalfMedian: nullableField(printed, "secondHalfMedian"),
    p75: nullableField(printed, "p75"),
    p99: nullableField(printed, "p99"),
    ...cpusOf(printed),
  };
}

/**
 * Appends a header record, then one reading record per side, body and cycle, to the `--out` file.
 *
 * Before the first cycle, one unrecorded repset reading per body fixes the sample count that
 * body's baseline and variant children run at, and when repset-child-direct runs, one list request
 * per body picks the case it measures. Without `--interleave`, cycle `k` of each body runs the
 * sides rotated left by `k`, so each side holds each position equally often. With `--interleave`,
 * each cycle rotates by its index within its pinned or unpinned half. The bodies alternate cycle by
 * cycle. With `--pin`, the driver pins itself to CPU `k mod cpuCount` before cycle `k` of each body. With
 * `--interleave`, it reads its starting affinity once, then runs the cycles in the order
 * {@link cycleSetups} plans, pinning before each body of a pinned cycle and setting the
 * starting affinity back before each body of an unpinned one.
 *
 * @param argv - The arguments after the script path.
 * @param dependencies - What the diagnosis reads, starts and writes through.
 * @throws Error when the arguments are bad (see {@link parseOptions}).
 * @throws Error naming the side, body and cycle when a process fails or a process that timed through
 *   the bench file appended no single CPU record, or the side, body and `list` when a list request
 *   fails; the records appended before it stay in the file.
 * @throws Error naming the body when its unrecorded repset reading fails.
 * @throws Error naming the CPU when pinning fails.
 * @throws Error when the commit cannot be read.
 * @throws Error naming the driver's process id when an interleaved run cannot read its starting
 *   affinity, or the CPU list when it cannot set it back.
 * @throws Whatever `append` throws.
 */
export function runDiagnosis(argv: readonly string[], dependencies: Dependencies): void {
  const { environment } = dependencies;
  const parsed = parseOptions(argv);
  const seed = parsed.interleave ? (parsed.seed ?? environment.drawSeed()) : null;
  const options = { ...parsed, seed };
  const write = (record: Record<string, unknown>): void => {
    dependencies.append(options.out, `${JSON.stringify(record)}\n`);
  };
  const fixedCount = (body: BodyName): number =>
    labeled(`repset ${body}, the unrecorded reading`, () => dependencies.readers.repset(body))
      .sampleCount;
  const sampleCounts = { each: fixedCount("each"), inlined: fixedCount("inlined") };
  const caseId = (body: BodyName): string | undefined =>
    options.sides.includes("repset-child-direct")
      ? labeled(`repset-child-direct ${body} list`, () => listedCaseId(dependencies, body))
      : undefined;
  const caseIds = { each: caseId("each"), inlined: caseId("inlined") };
  write(headerRecord(dependencies, options, sampleCounts));
  const sideCount = options.sides.length;
  const setups = cycleSetups(dependencies, options);
  for (const [cycle, { rotation, affinity }] of setups.entries()) {
    for (const body of BODY_NAMES) {
      const pinnedCpu = applyAffinity(dependencies, affinity);
      for (let position = 0; position < sideCount; position += 1) {
        const side = valueAt(options.sides, (rotation + position) % sideCount);
        const measured = labeled(`${side} ${body} cycle ${cycle}`, () =>
          readSide(dependencies, side, body, {
            sampleCount: sampleCounts[body],
            caseId: caseIds[body],
          }),
        );
        const time = environment.now().toISOString();
        write({ kind: "reading", cycle, position, body, side, ...measured, pinnedCpu, time });
      }
    }
  }
}

if (import.meta.main) {
  runDiagnosis(process.argv.slice(2), await liveDependencies());
}
