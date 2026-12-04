/**
 * Runs repset's memory pass with one step changed, on the bodies of `memory-pass-bodies.ts`: one
 * pass per fresh process, each process started by `memory-pass-variants-child.ts` with the runtime
 * flags repset's children get. Every variant runs twice per body and round, each time in a process
 * of its own: after repset's timing of the body, `after-timing`, as repset runs the pass, and with
 * the pass alone, `alone`.
 *
 *   node --import tsx scripts/design/memory/memory-pass-variants.ts --measure <name>
 *     [--starts <list>] [--runtime node] [--rounds <n>] [--wait-quiet [--allow-loaded]]
 *     [--out <dir> [--resume]] [--table <name>]
 *   node --import tsx scripts/design/memory/memory-pass-variants.ts --from <dir> [--table <name>]
 *
 * The measures (memory records 4 and 5 in `docs/design/memory.md`):
 *
 * - `collection`: the pass with repset's forced collection before each sample, `repset`, against
 *   `no-collection`, the pass with none, both from 64 calls per sample.
 * - `start`: the pass from each starting calls per sample `--starts` lists, whole numbers of 1 or
 *   more (default 1,4,16,64), one variant per start, named by it.
 *
 * The pass runs on Node alone: `--runtime` naming a runtime with no heap reading, as Bun has none,
 * exits 2. `--rounds` sets how many accepted rounds the series holds (default 59, at most 100):
 * with none of 59 processes outside a body's band, the exact bound on the share outside it is under
 * 5 %.
 * Each round runs one process per body, timing and variant, the variants' order reversed in even
 * rounds. Rounds follow the rules of `count.ts`'s rounds: `--wait-quiet`, `--allow-loaded` and
 * `--resume` act on each round as they do there, a round rejected for its end load runs again, and
 * one rejected on its third try is lost and a further round takes its place.
 *
 * A body that throws, or a process that exits non-zero or leaves no reading, is kept as failed with
 * its error and does not stop the series; a process that cannot start does. `--out` keeps, for each
 * measure, body, timing and variant, `<measure>-<body>-<timing>-<variant>.jsonl`, one line per
 * process of an accepted round:
 *
 *   {"round": <n>, "measure": <name>, "body": <name>, "timing": <name>, "variant": <name>,
 *    "reading": <bytes per call> | null, "callsPerSample": <n> | null,
 *    "flaggedPairs": <n> | null, "error": <text> | null}
 *
 * where `error` is `null` exactly when the pass ran; `reading` is then `null` when no pair was
 * clean. Each accepted round also keeps `round-NN.json`, and the lines of the rounds set aside move
 * to `rejected/`, as `measure-empty-body-ratio.ts` keeps them. No kept file names an absolute path.
 *
 * The header, kept as `header.txt` in `--out` and printed before the tables, is the one `count.ts`
 * keeps, with the measure, its variants, the timings and the bodies. `--table` prints one table
 * alone, after the header; `--from` prints the same header and tables from a kept directory without
 * measuring. It exits 0 once printed, and 2 on bad arguments, a directory it may not use, an
 * unreadable kept file or header, a wait that ran out, tries spent short of the rounds asked, a
 * process that cannot start, or, once printed, when a process it just measured failed, naming each;
 * `--from` names a kept failed process and still exits 0. The tables,
 * each over the processes whose pass ran:
 *
 * - `collection`: per body, timing and variant, the processes, the calls per sample the pass ended
 *   at (lowest, median), the processes that ended under the 64 they started at, the pairs flagged
 *   on the way, and the median bytes per call.
 * - `start`: per body, timing and start, for a body of known size the processes whose reading lies
 *   within its band (memory record 12: the larger of 8 bytes per call and 0.2 % of its size) as
 *   `k of n`, the exact 95 % lower bound on that share, and the widest miss from the size; for a
 *   body of no known size its lowest and highest reading in place of the share; then the calls per
 *   sample the pass ended at (lowest, median).
 * - `rejected`: each try rejected for its end load and each round lost, with both loads.
 */
import { appendFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { hasHeapReading } from "../../../src/measure/runtime.js";
import { medianOf } from "../../../src/run.js";
import { aligned, isCount, property, valueAt } from "../../../src/utils.js";
import type { RunEnd } from "../../check-timing-accuracy.js";
import { CONSOLE_OUTPUT } from "../contests/command.js";
import { rejectedTable, triesOf } from "../contests/count-tables.js";
import { percentOf } from "../contests/report.js";
import { type RoundScript, runRounds, type RoundsInput } from "../contests/round-series.js";
import { shareBound } from "../contests/share-bound.js";
import {
  acceptedRounds,
  checkRounds,
  distinctListOf,
  errorOf,
  exitedCleanly,
  failureIn,
  failuresIn,
  inRoundOrder,
  keptLinesIn,
  markRound,
  parsedLine,
  type Places,
  READING_FILE,
  ROUND_FILE,
  roundFile,
  runChild,
  runtimesOf,
  setAsideUnaccepted,
  writtenAt,
} from "../timing/process-rounds.js";
import { BODIES } from "./memory-pass-bodies.js";
import { REPSET_START, START } from "./pass-start.js";

const PROGRAM = "memory-pass-variants.ts";

const USAGE = [
  `usage: ${PROGRAM} --measure <name> [--starts <list>] [--runtime node] [--rounds <n>]`,
  "         [--wait-quiet [--allow-loaded]] [--out <dir> [--resume]] [--table <name>]",
  `       ${PROGRAM} --from <dir> [--table <name>]`,
].join("\n");

const CHILD_ENTRY = fileURLToPath(new URL("memory-pass-variants-child.ts", import.meta.url));

const DEFAULT_PASS_ROUNDS = "59";

const DEFAULT_STARTS = "1,4,16,64";

/** The band's floor around a body's size, in bytes per call (memory record 12). */
const BAND_FLOOR = 8;

/** The band's fraction of a body's size (memory record 12). */
const BAND_FRACTION = 0.002;

/** `collection`'s variants, in an odd round's order: repset's own first. */
const COLLECTION_VARIANTS = ["repset", "no-collection"];

/** The timings a round runs per body and variant, in order: after repset's timing, then alone. */
const TIMINGS = ["after-timing", "alone"] as const;

type Timing = (typeof TIMINGS)[number];

const MEASURE_NAMES = ["collection", "start"] as const;

type MeasureName = (typeof MEASURE_NAMES)[number];

const TABLES = ["collection", "start", "rejected"] as const;

type TableName = (typeof TABLES)[number];

/** A kept file's name as `keptFile` writes it: a change to `keptFile` changes this pattern. */
const KEPT_FILE = /^(?:collection|start)-.+\.jsonl$/u;

/** One process of the series: its round, what it runs, and where it writes its reading. */
export interface PassProcess {
  readonly round: number;
  readonly measure: MeasureName;
  readonly body: string;
  readonly timing: Timing;
  readonly variant: string;
  readonly readingPath: string;
}

/**
 * Runs one process of the series, which writes what its pass read to the process's `readingPath`.
 *
 * @param passProcess - The process to run.
 * @returns How the process ended, at once or once it ends.
 * @throws Error naming the process when it cannot start.
 */
type RunProcess = (passProcess: PassProcess) => RunEnd | Promise<RunEnd>;

/** What {@link runMemoryPassVariants} runs and where it prints. */
interface VariantsInput extends RoundsInput {
  readonly runProcess: RunProcess;
}

interface Measurement {
  readonly measure: MeasureName;
  /** In an odd round's order, each different: `--starts`' for `start`. */
  readonly variants: readonly string[];
}

/** What a process's pass read: its median, `null` with no clean pair, its end count, its flags. */
interface PassOutcome {
  readonly reading: number | null;
  readonly callsPerSample: number;
  readonly flaggedPairs: number;
}

/** One kept line's process. */
interface KeptIdentity {
  readonly round: number;
  readonly measure: MeasureName;
  readonly body: string;
  readonly timing: Timing;
  readonly variant: string;
}

/** A kept line of a process whose pass ran. */
interface ReadLine extends KeptIdentity, PassOutcome {
  readonly error: null;
}

/** A kept line of a process that failed. */
interface FailedLine extends KeptIdentity {
  readonly reading: null;
  readonly callsPerSample: null;
  readonly flaggedPairs: null;
  readonly error: string;
}

type KeptLine = ReadLine | FailedLine;

/** What a kept line holds of its process beside its identity. */
type KeptOutcome = Omit<ReadLine, keyof KeptIdentity> | Omit<FailedLine, keyof KeptIdentity>;

/** The outcome fields a failed line holds as `null`. */
const FAILED_FIELDS = ["reading", "callsPerSample", "flaggedPairs"];

function isMeasure(name: unknown): name is MeasureName {
  return MEASURE_NAMES.some((measure) => measure === name);
}

function isTiming(name: unknown): name is Timing {
  return TIMINGS.some((timing) => timing === name);
}

function keptFile({ measure, body, timing, variant }: Omit<KeptIdentity, "round">): string {
  return `${measure}-${body}-${timing}-${variant}.jsonl`;
}

function processName({ round, body, timing, variant }: Omit<KeptIdentity, "measure">): string {
  return `round ${String(round)}, ${body}, ${timing}, ${variant}`;
}

/**
 * Reads the series to measure from its options.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @returns The series.
 * @throws Error naming `--measure` when it names no measure, `--starts` when the measure is not
 *   `start` or a start is not a whole number of 1 or more or comes twice, `--rounds` when it is not
 *   a whole number from 1 to 100, and `--runtime` when it names a runtime twice, one not known, or
 *   one with no heap reading.
 */
function measurementOf(valueOf: (option: string) => string | undefined): Measurement {
  const measure = valueOf("measure");
  if (!isMeasure(measure)) {
    throw new Error(`--measure needs ${MEASURE_NAMES.join(" or ")}, got ${measure ?? "none"}`);
  }
  const variants = variantsOf(measure, valueOf("starts"));
  checkRounds(valueOf("rounds"));
  const refused = runtimesOf(valueOf("runtime") ?? "node").filter(
    (runtime) => !hasHeapReading(runtime),
  );
  if (refused.length > 0) {
    throw new Error(`--runtime ${refused.join(", ")} has no heap reading: the pass runs on node`);
  }
  return { measure, variants };
}

/**
 * Reads the variants of a measure from `--starts`.
 *
 * @param measure - The measure.
 * @param starts - The value of `--starts`, `undefined` when absent.
 * @returns `collection`'s variants, or the starts `--starts` lists, {@link DEFAULT_STARTS} when
 *   absent.
 * @throws Error naming `--starts` when the measure is not `start`, or a start is not a whole number
 *   of 1 or more or comes twice.
 */
function variantsOf(measure: MeasureName, starts: string | undefined): readonly string[] {
  if (measure === "collection") {
    if (starts !== undefined) throw new Error("--starts applies to --measure start alone");
    return COLLECTION_VARIANTS;
  }
  return distinctListOf("starts", starts ?? DEFAULT_STARTS, START, "whole numbers of 1 or more");
}

/** Whether `value` is a reading: a finite number, or `null` when no pair was clean. */
function isReading(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

/**
 * Reads what a pass read.
 *
 * @param value - What a child wrote once its pass ran, or a kept line.
 * @returns The reading, the calls per sample the pass ended at and the pairs it flagged, or
 *   `undefined` when the reading is not a finite number or `null`, the calls are not a whole number
 *   of 1 or more, or the flagged pairs are not a whole number of 0 or more.
 */
function passOutcomeOf(value: unknown): PassOutcome | undefined {
  const reading = property(value, "reading");
  const callsPerSample = property(value, "callsPerSample");
  const flaggedPairs = property(value, "flaggedPairs");
  if (!isReading(reading) || !isCount(callsPerSample, 1) || !isCount(flaggedPairs, 0)) {
    return undefined;
  }
  return { reading, callsPerSample, flaggedPairs };
}

/** The outcome of a process that failed: its error, and no reading. */
function failedOutcome(error: string): Omit<FailedLine, keyof KeptIdentity> {
  return { reading: null, callsPerSample: null, flaggedPairs: null, error };
}

/**
 * Turns what one process left into its kept line.
 *
 * @param passProcess - The process.
 * @param end - How it ended.
 * @param places - The repository and the directory, each absolute, cut out of an error.
 * @returns The line: what the pass read when the process exited 0 and wrote it, otherwise the error
 *   it wrote, or how it ended.
 */
function keptLineOf(passProcess: PassProcess, end: RunEnd, places: Places): KeptLine {
  const { round, measure, body, timing, variant, readingPath } = passProcess;
  const written = writtenAt(readingPath);
  const read = exitedCleanly(end) ? passOutcomeOf(written) : undefined;
  const outcome =
    read === undefined ? failedOutcome(errorOf(written, end, places)) : { ...read, error: null };
  return { round, measure, body, timing, variant, ...outcome };
}

/**
 * Runs one try of a round: one process per body, timing and variant, the variants in reverse order
 * in an even round, keeping each process's line as it ends, then the round's marker file.
 *
 * @param measurement - The series.
 * @param dir - The directory that keeps the lines.
 * @param round - The round.
 * @param context - Runs each process; the repository whose paths an error loses.
 * @throws Error from `runProcess` when a process cannot start.
 * @throws The error `setAsideUnaccepted` throws.
 * @throws The filesystem error from reading or writing the directory.
 */
async function measureRound(
  measurement: Measurement,
  dir: string,
  round: number,
  context: { readonly runProcess: RunProcess; readonly root: string },
): Promise<void> {
  setAsideUnaccepted(dir);
  const { measure, variants } = measurement;
  const ordered = inRoundOrder(variants, round);
  const readingPath = join(dir, READING_FILE);
  const places = { root: context.root, dir: resolve(dir) };
  for (const { name: body } of BODIES) {
    for (const timing of TIMINGS) {
      for (const variant of ordered) {
        rmSync(readingPath, { force: true });
        const passProcess = { round, measure, body, timing, variant, readingPath };
        const end = await context.runProcess(passProcess);
        const line = keptLineOf(passProcess, end, places);
        rmSync(readingPath, { force: true });
        appendFileSync(join(dir, keptFile(passProcess)), `${JSON.stringify(line)}\n`);
      }
    }
  }
  markRound(dir, round, BODIES.length * TIMINGS.length * variants.length);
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
  const value = parsedLine(text);
  const identity = keptIdentityOf(value, name);
  const outcome = keptOutcomeOf(value);
  return identity === undefined || outcome === undefined ? undefined : { ...identity, ...outcome };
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
 * @returns What a pass read with a `null` error, or an error with no reading; `undefined` when the
 *   line holds neither alone.
 */
function keptOutcomeOf(value: unknown): KeptOutcome | undefined {
  if (property(value, "error") === null) {
    const outcome = passOutcomeOf(value);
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
function keptLines(dir: string): KeptLine[] {
  return keptLinesIn(dir, KEPT_FILE, keptLineFrom, "<measure>-<body>-<timing>-<variant>.jsonl");
}

/** Where a row sorts: its body's place in the bodies, its timing's, then its variant's. */
function rowRank({ body, timing, variant }: KeptIdentity): number[] {
  const collection = COLLECTION_VARIANTS.indexOf(variant);
  return [
    BODIES.findIndex(({ name }) => name === body),
    TIMINGS.indexOf(timing),
    collection === -1 ? Number(variant) : collection,
  ];
}

/** The kept lines of `measure`, one group per body, timing and variant, in the bodies' order. */
function groupsOf(lines: readonly KeptLine[], measure: MeasureName): KeptLine[][] {
  const groups = Map.groupBy(
    lines.filter((line) => line.measure === measure),
    ({ body, timing, variant }) => JSON.stringify([body, timing, variant]),
  );
  return [...groups.values()].toSorted((left, right) => {
    const leftRank = rowRank(valueAt(left, 0));
    const rightRank = rowRank(valueAt(right, 0));
    return leftRank.map((rank, at) => rank - valueAt(rightRank, at)).find((gap) => gap !== 0) ?? 0;
  });
}

/** The lines of a group whose pass ran. */
function readLines(group: readonly KeptLine[]): ReadLine[] {
  return group.filter((line): line is ReadLine => line.error === null);
}

/** A group's lowest and median calls per sample the pass ended at, `n/a` when no pass ran. */
function callsCells(read: readonly ReadLine[]): [string, string] {
  if (read.length === 0) return ["n/a", "n/a"];
  const calls = read.map(({ callsPerSample }) => callsPerSample);
  return [String(Math.min(...calls)), String(medianOf(calls))];
}

/** The readings of the lines that kept a clean pair. */
function readingsOf(read: readonly ReadLine[]): number[] {
  return read.flatMap(({ reading }) => (reading === null ? [] : [reading]));
}

/**
 * The `collection` table: per body, timing and variant, the processes, their end counts, those
 * that ended under {@link REPSET_START}, the flagged pairs and the median bytes per call.
 *
 * @param lines - Every kept line.
 * @returns The table's lines; none when no line is `collection`'s.
 */
function collectionTable(lines: readonly KeptLine[]): string[] {
  const rows = groupsOf(lines, "collection").map((group) => {
    const { body, timing, variant } = valueAt(group, 0);
    const read = readLines(group);
    const readings = readingsOf(read);
    const [lowest, median] = callsCells(read);
    return [
      body,
      timing,
      variant,
      String(read.length),
      lowest,
      median,
      String(read.filter(({ callsPerSample }) => callsPerSample < REPSET_START).length),
      String(read.reduce((sum, { flaggedPairs }) => sum + flaggedPairs, 0)),
      readings.length === 0 ? "n/a" : medianOf(readings).toFixed(1),
    ];
  });
  if (rows.length === 0) return [];
  return [
    "# collection: calls per sample ended at (lowest, median); median bytes per call",
    ...aligned(
      [
        "body",
        "timing",
        "variant",
        "processes",
        "lowest",
        "median",
        "under 64",
        "flagged",
        "bytes",
      ],
      rows,
    ),
  ];
}

/** The band around a body's size, in bytes per call: the larger of the floor and the size's fraction. */
export function bandOf(size: number): number {
  return Math.max(BAND_FLOOR, BAND_FRACTION * size);
}

/**
 * A group's band cells: for a body of known size, the processes within its band as `k of n`, the
 * exact lower bound on that share and the widest miss; for one of no known size, its lowest and
 * highest reading, then `-` twice.
 *
 * @param size - The body's bytes per call, `null` when unknown.
 * @param read - The group's lines whose pass ran.
 * @returns The three cells.
 */
function bandCells(size: number | null, read: readonly ReadLine[]): [string, string, string] {
  const readings = readingsOf(read);
  if (size === null) {
    if (readings.length === 0) return ["n/a", "-", "-"];
    const range = `${Math.min(...readings).toFixed(1)} to ${Math.max(...readings).toFixed(1)}`;
    return [range, "-", "-"];
  }
  const band = bandOf(size);
  const misses = readings.map((reading) => Math.abs(reading - size));
  const within = misses.filter((miss) => miss <= band).length;
  const n = read.length;
  return [
    `${String(within)} of ${String(n)}`,
    n === 0 ? "-" : percentOf(1 - shareBound(n - within, n), 2),
    misses.length === 0 ? "n/a" : Math.max(...misses).toFixed(1),
  ];
}

/**
 * The `start` table: per body, timing and start, the band cells (see {@link bandCells}) and the end
 * counts.
 *
 * @param lines - Every kept line.
 * @returns The table's lines; none when no line is `start`'s.
 */
function startTable(lines: readonly KeptLine[]): string[] {
  const rows = groupsOf(lines, "start").map((group) => {
    const { body, timing, variant } = valueAt(group, 0);
    const size = BODIES.find(({ name }) => name === body)?.bytesPerCall ?? null;
    const read = readLines(group);
    const [inBand, bound, miss] = bandCells(size, read);
    const [lowest, median] = callsCells(read);
    return [body, timing, variant, inBand, bound, miss, lowest, median];
  });
  if (rows.length === 0) return [];
  return [
    "# start: k of n in band, exact 95 % lower bound, widest miss; no known size: reading range",
    ...aligned(["body", "timing", "start", "in band", "bound", "miss", "lowest", "median"], rows),
  ];
}

/**
 * Reads what `dir` keeps and builds each table's printer.
 *
 * @param dir - The directory `--out` kept the lines in.
 * @param header - The header kept in `dir`.
 * @returns Each table's printer by name; one prints no line when it has none.
 * @throws Error naming the kept file that is missing or unreadable (see {@link keptLines}).
 * @throws The filesystem error from listing `dir`.
 */
function tablesOf(dir: string, header: string): Record<TableName, () => string[]> {
  const kept = keptLines(dir);
  return {
    collection: () => collectionTable(kept),
    start: () => startTable(kept),
    rejected: () => rejectedTable(acceptedRounds(dir), triesOf(header)),
  };
}

/**
 * Names each failed process `dir` keeps.
 *
 * @param dir - The directory `--out` kept the lines in.
 * @returns One line per failed process: its round, body, timing and variant, and its error.
 * @throws The error {@link keptLines} throws.
 */
function failuresOf(dir: string): string[] {
  return failuresIn(keptLines(dir), processName);
}

/**
 * Runs one process of the series with `memory-pass-variants-child.ts` on Node, with the flags
 * repset's children start with, and `tsx` as the module it imports first.
 *
 * @param passProcess - The process to run.
 * @returns How the process ended, once it ends; the event loop runs meanwhile, so a signal is heard.
 * @throws Error naming the process when it cannot start.
 */
export function runBuiltProcess(passProcess: PassProcess): Promise<RunEnd> {
  const { measure, body, timing, variant, readingPath } = passProcess;
  return runChild(
    "node",
    [CHILD_ENTRY, measure, body, timing, variant, readingPath],
    processName(passProcess),
  );
}

/**
 * The series as a measuring script of rounds.
 *
 * @param input - Runs each process, and names the repository whose paths an error loses.
 * @returns The script.
 */
function variantsScript(input: VariantsInput): RoundScript<Measurement, TableName> {
  const context = { runProcess: input.runProcess, root: resolve(input.root ?? ".") };
  return {
    program: PROGRAM,
    usage: USAGE,
    defaultRounds: DEFAULT_PASS_ROUNDS,
    options: ["measure", "runtime", "starts"],
    measurementOf,
    tables: TABLES,
    filesOf: (_measurement, round) => [roundFile(round)],
    filePattern: ROUND_FILE,
    headerLines: ({ measure, variants }) => [
      `# measure ${measure}: variants ${variants.join(", ")}`,
      `# timings ${TIMINGS.join(", ")}: runtime node`,
      `# bodies ${BODIES.map(({ name, bytesPerCall }) =>
        bytesPerCall === null ? name : `${name} (${String(bytesPerCall)} B)`,
      ).join(", ")}`,
    ],
    measure: (measurement, dir, round) => measureRound(measurement, dir, round, context),
    tablesOf,
    failuresOf,
    settle: setAsideUnaccepted,
  };
}

/**
 * Runs the series the arguments ask for, or reads a kept one, and prints its tables (see the module
 * comment).
 *
 * @param args - The command's arguments.
 * @param input - Runs each process, reads the load, names the repository, and where the lines, the
 *   progress and the error go.
 * @returns 0 once printed; 2 on bad arguments, a directory it may not use, an unreadable kept file
 *   or header, a wait that ran out, tries spent short of the rounds asked or a process that cannot
 *   start, each named on the error output, after the usage line when the arguments are not valid;
 *   2 once printed when a process it just measured failed, naming each. With `--from`, a kept
 *   failed process is named and it returns 0.
 * @throws The filesystem error from creating the temporary directory or removing it.
 */
export function runMemoryPassVariants(
  args: readonly string[],
  input: VariantsInput,
): Promise<0 | 2> {
  return runRounds(variantsScript(input), args, input);
}

if (import.meta.main) {
  process.exitCode = await runMemoryPassVariants(process.argv.slice(2), {
    runProcess: runBuiltProcess,
    output: CONSOLE_OUTPUT,
    progress: CONSOLE_OUTPUT.error,
  });
}
