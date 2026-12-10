/**
 * Compares variants of repset's timing loop, one of them repset's own, `repset`, on the bodies of
 * `timing-loop-variants.bench.ts`: one reading per fresh process, each process started by
 * `timing-loop-variants-child.ts` with the runtime flags repset's children get.
 *
 *   node --import tsx scripts/design/timing/timing-loop-variants.ts --measure <name>
 *     [--factors <list>] [--runtime <a>,<b>] [--rounds <n>] [--wait-quiet [--allow-loaded]]
 *     [--out <dir> [--resume]] [--table <name>]
 *   node --import tsx scripts/design/timing/timing-loop-variants.ts --from <dir> [--table <name>]
 *
 * The measures, the first three on `walk-objects` and `square-roots`:
 *
 * - `collection`, on Node alone: the body run with repset's collection before a timing attempt, a
 *   minor one then a full one, against `full-only`, the same run with a full collection alone.
 * - `empty`: repset's own empty run after the body run, against `after-body`, the empty function
 *   through the shared-state sampler's loop, which has already run the body.
 * - `order`: the body run first, repset's order, against `empty-first`, repset's own empty run
 *   before it, and `collection-first`, repset's collection before the body's `setup`.
 * - `growth`, on `under-step` and `part-step`: the body run with the sampler's growth after a sample
 *   that read no clock change set to each factor `--factors` lists, whole numbers above 1 (default
 *   10,100,1000), one variant per factor, named by it. It is not compared with repset's own.
 *
 * `--runtime` lists the runtimes (default node,bun, node for `collection`, which refuses bun);
 * `--rounds` sets how many accepted rounds the series holds (default 12, at most 100). Each round
 * runs one process per runtime, body and variant, the variants' order reversed in even rounds.
 * Rounds follow the rules of `count.ts`'s rounds: `--wait-quiet`, `--allow-loaded` and `--resume`
 * act on each round as they do there, a round rejected for its end load runs again, and one
 * rejected on its third try is lost and a further round takes its place.
 *
 * A body that throws, or a process that exits non-zero or leaves no reading, is kept as failed with
 * its error and does not stop the series; a process that cannot start does. `--out` keeps, for each
 * runtime, body and variant, `<runtime>-<body>-<variant>.jsonl`, one line per process of an accepted
 * round:
 *
 *   {"round": <n>, "runtime": <name>, "body": <name>, "variant": <name>,
 *    "reading": <ns per call> | null, "error": <text> | null}
 *
 * where `error` is `null` exactly when `reading` is given. A `growth` line also holds `"growth"`,
 * what the warmup did as its child wrote it, `null` when the process failed:
 *
 *   {"stepNs": <ns>, "applied": <boolean>, "warmupSamples": <n>, "callsPerSample": <n>,
 *    "warmupMs": <ms>}
 *
 * Each accepted round also keeps
 * `round-NN.json`, and the lines of the rounds set aside move to `rejected/`, as
 * `measure-empty-body-ratio.ts` keeps them. No kept file names an absolute path.
 *
 * The header, kept as `header.txt` in `--out` and printed before the tables, is the one `count.ts`
 * keeps, with the measure, the runtimes and the bodies. `--table` prints one table alone, without
 * the header; `--from` prints the same header and tables from a kept directory without measuring.
 * It exits 0 once printed, and 2 on bad arguments, a directory it may not use, an unreadable kept
 * file or header, a wait that ran out, tries spent short of the rounds asked, a process that cannot
 * start, or, once printed, when a process it just measured failed, naming each; `--from` names a
 * kept failed process and still exits 0. The tables are the three of
 * `variant-analysis.ts`, `processes`, `estimates` and `slow-counts`, then `rejected`: each try
 * rejected for its end load and each round lost, with both loads. For `growth`, `steps` and
 * `growth` take the place of `estimates` and `slow-counts`, which a range of factors with no size
 * rule has no use for:
 *
 * - `steps`: per body and runtime, the median over its processes of the time per call in clock
 *   steps, which says whether the body sits where its name says on this machine.
 * - `growth`: per body, runtime and factor, the processes whose warmup read a sample with no clock
 *   change, `applied`, and the rest, `other`: how many, and their medians of the warmup samples, the
 *   calls per sample the timing settled on, the warmup time and the reading.
 */
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RUNTIMES, type Runtime } from "../../../src/measure/runtime.js";
import { isRuntime } from "../../../src/options.js";
import { medianOf } from "../../../src/run.js";
import { aligned, isCount, property, valueAt } from "../../../src/utils.js";
import type { RunEnd } from "../../timing-checks/accuracy.js";
import { CONSOLE_OUTPUT } from "../contests/command.js";
import { rejectedTable, triesOf } from "../contests/count-tables.js";
import { medianText } from "../contests/report.js";
import { type RoundScript, runRounds, type RoundsInput } from "../contests/round-series.js";
import {
  acceptedRounds,
  checkRounds,
  childRunner,
  DEFAULT_ROUNDS,
  distinctListOf,
  errorOf,
  exitedCleanly,
  failureIn,
  failuresIn,
  inRoundOrder,
  keepProcess,
  keptLinesIn,
  markRound,
  parsedKeptLine,
  type Places,
  READING_FILE,
  ROUND_FILE,
  roundMarkerFile,
  runtimesOf,
  setAsideUnaccepted,
  writtenAt,
} from "./process-rounds.js";
import { analysisLines, type VariantReading } from "./variant-analysis.js";

/** What a `growth` process's warmup did, as its child wrote it. */
interface Growth {
  /** The clock step, in nanoseconds. */
  readonly stepNs: number;
  /** Whether the warmup read a sample with no clock change, so its count grew by the factor. */
  readonly applied: boolean;
  readonly warmupSamples: number;
  readonly callsPerSample: number;
  readonly warmupMs: number;
}

/** A `growth` process that read: its reading and what its warmup did. */
interface GrownReading extends VariantReading {
  readonly reading: number;
  readonly growth: Growth;
}

/**
 * The `steps` table: per body and runtime, the median time per call in clock steps.
 *
 * @param grown - The `growth` processes that read.
 * @returns The table's lines.
 */
function stepsTable(grown: readonly GrownReading[]): string[] {
  const cells = Map.groupBy(grown, ({ body, runtime }) => JSON.stringify([body, runtime]));
  const rows = [...cells.values()].map((cell) => {
    const { body, runtime } = valueAt(cell, 0);
    const steps = medianOf(cell.map(({ reading, growth }) => reading / growth.stepNs));
    return [body, runtime, String(cell.length), steps.toFixed(3)];
  });
  return [
    "# steps: median time per call in clock steps over every factor",
    ...aligned(["body", "runtime", "processes", "steps"], rows),
  ];
}

/** The `growth` table's groups of a factor's processes, by whether the warmup applied it. */
const GROUPS = [
  ["applied", true],
  ["other", false],
] as const;

/**
 * The `growth` table: per body, runtime, factor and group, the processes and their medians.
 *
 * @param grown - The `growth` processes that read.
 * @returns The table's lines.
 */
function growthTable(grown: readonly GrownReading[]): string[] {
  const cells = Map.groupBy(grown, ({ body, runtime, variant }) =>
    JSON.stringify([body, runtime, variant]),
  );
  const rows = [...cells.values()].flatMap((cell) => {
    const { body, runtime, variant } = valueAt(cell, 0);
    return GROUPS.map(([group, applied]) => {
      const members = cell.filter((line) => line.growth.applied === applied);
      return [
        body,
        runtime,
        variant,
        group,
        String(members.length),
        medianText(
          members.map(({ growth }) => growth.warmupSamples),
          1,
        ),
        medianText(
          members.map(({ growth }) => growth.callsPerSample),
          1,
        ),
        medianText(
          members.map(({ growth }) => growth.warmupMs),
          1,
        ),
        medianText(
          members.map(({ reading }) => reading),
          2,
        ),
      ];
    });
  });
  return [
    "# growth: applied when warmup read no clock change; medians; warmup in ms, reading in ns/call",
    ...aligned(
      ["body", "runtime", "factor", "group", "processes", "samples", "calls", "warmup", "reading"],
      rows,
    ),
  ];
}

/** Starts the series' children, each runtime on the executable looked up at its first child. */
const runChild = childRunner();

const PROGRAM = "timing-loop-variants.ts";

const USAGE = [
  `usage: ${PROGRAM} --measure <name> [--factors <list>] [--runtime <a>,<b>] [--rounds <n>]`,
  "         [--wait-quiet [--allow-loaded]] [--out <dir> [--resume]] [--table <name>]",
  `       ${PROGRAM} --from <dir> [--table <name>]`,
].join("\n");

const BENCH_FILE = "scripts/design/timing/timing-loop-variants.bench.ts";

const CHILD_ENTRY = fileURLToPath(new URL("timing-loop-variants-child.ts", import.meta.url));

/** Repset's own variant, which every other variant is compared with. */
const REPSET = "repset";

/** Each measure's bodies, its variants in an odd round's order, and the runtimes it runs on. */
const MEASURES = {
  collection: {
    bodies: ["walk-objects", "square-roots"],
    variants: [REPSET, "full-only"],
    runtimes: ["node"],
  },
  empty: {
    bodies: ["walk-objects", "square-roots"],
    variants: [REPSET, "after-body"],
    runtimes: RUNTIMES,
  },
  order: {
    bodies: ["walk-objects", "square-roots"],
    variants: [REPSET, "empty-first", "collection-first"],
    runtimes: RUNTIMES,
  },
  growth: {
    bodies: ["under-step", "part-step"],
    variants: ["10", "100", "1000"],
    runtimes: RUNTIMES,
  },
} as const satisfies Record<
  string,
  { bodies: readonly string[]; variants: readonly string[]; runtimes: readonly Runtime[] }
>;

type MeasureName = keyof typeof MEASURES;

const MEASURE_NAMES: ReadonlySet<string> = new Set(Object.keys(MEASURES));

/** A factor `--factors` takes: a whole number above 1, without a leading zero. */
const FACTOR = /^(?:[2-9]|[1-9]\d+)$/u;

/** The header line that names the `growth` measure, as {@link variantsScript} writes it. */
const GROWTH_HEADER = /^# measure growth:/mu;

/**
 * The tables, in the order they print: the analysis's three, `growth`'s two in place of its last
 * two, then `rejected`.
 */
const TABLES = ["processes", "estimates", "slow-counts", "steps", "growth", "rejected"] as const;

type TableName = (typeof TABLES)[number];

/** A kept file's name as `keptFile` writes it: a change to `keptFile` changes this pattern. */
const KEPT_FILE = new RegExp(`^(?:${RUNTIMES.join("|")})-.+\\.jsonl$`, "u");

/** One process of the series: its round, what it runs, and where it writes its reading. */
export interface VariantProcess {
  readonly round: number;
  readonly runtime: Runtime;
  readonly measure: MeasureName;
  readonly body: string;
  readonly variant: string;
  readonly readingPath: string;
}

/**
 * Runs one process of the series, which writes its reading to the process's `readingPath`.
 *
 * @param variantProcess - The process to run.
 * @returns How the process ended, at once or once it ends.
 * @throws Error naming the process when it cannot start.
 */
type RunProcess = (variantProcess: VariantProcess) => RunEnd | Promise<RunEnd>;

/** What {@link runTimingLoopVariants} runs and where it prints. */
interface VariantsInput extends RoundsInput {
  readonly runProcess: RunProcess;
}

interface Measurement {
  readonly measure: MeasureName;
  /** In the order given, each different. */
  readonly runtimes: readonly Runtime[];
  /** In an odd round's order, each different: `--factors`' for `growth`. */
  readonly variants: readonly string[];
}

/** One kept line: a process of an accepted round, read or failed. */
interface KeptLine extends VariantReading {
  readonly runtime: Runtime;
  readonly error: string | null;
  /** Present on a `growth` line alone, `null` when the process failed. */
  readonly growth?: Growth | null;
}

/** The numbers a `growth` child writes beside `applied`, in {@link Growth}'s order. */
const GROWTH_NUMBERS = ["stepNs", "warmupSamples", "callsPerSample", "warmupMs"] as const;

function isMeasure(name: string | undefined): name is MeasureName {
  return name !== undefined && MEASURE_NAMES.has(name);
}

function keptFile(runtime: Runtime, body: string, variant: string): string {
  return `${runtime}-${body}-${variant}.jsonl`;
}

function processName(round: number, runtime: Runtime, body: string, variant: string): string {
  return `round ${String(round)}, ${runtime}, ${body}, ${variant}`;
}

/**
 * Reads the series to measure from its options.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @returns The series.
 * @throws Error naming `--measure` when it names no measure, `--rounds` when it is not a whole number
 *   from 1 to 100, `--runtime` when it names a runtime twice, one not known, or one
 *   the measure does not run on, and `--factors` when the measure is not `growth` or a factor is
 *   not a whole number above 1 or comes twice.
 */
function measurementOf(valueOf: (option: string) => string | undefined): Measurement {
  const measure = valueOf("measure");
  if (!isMeasure(measure)) {
    throw new Error(`--measure needs ${[...MEASURE_NAMES].join(" or ")}, got ${measure ?? "none"}`);
  }
  const variants = variantsOf(measure, valueOf("factors"));
  checkRounds(valueOf("rounds"));
  const runtimes = runtimesFor(measure, valueOf("runtime"));
  return { measure, runtimes, variants };
}

/**
 * Reads the variants of a measure from `--factors`.
 *
 * @param measure - The measure.
 * @param factors - The value of `--factors`, `undefined` when absent.
 * @returns The measure's variants, or the factors `--factors` lists.
 * @throws Error naming `--factors` when the measure is not `growth` or a factor is not a whole
 *   number above 1 or comes twice.
 */
function variantsOf(measure: MeasureName, factors: string | undefined): readonly string[] {
  if (factors === undefined) return MEASURES[measure].variants;
  if (measure !== "growth") {
    throw new Error(`--factors applies to --measure growth alone, not ${measure}`);
  }
  return distinctListOf("factors", factors, FACTOR, "whole numbers above 1");
}

/**
 * Reads the runtimes of a measure from `--runtime`.
 *
 * @param measure - The measure.
 * @param text - The value of `--runtime`, `undefined` when absent.
 * @returns The runtimes, in the order given; all the measure runs on when absent.
 * @throws Error naming `--runtime` when it names a runtime twice or one not known, and naming
 *   `--measure` when a runtime is one the measure does not run on.
 */
function runtimesFor(measure: MeasureName, text: string | undefined): Runtime[] {
  const allowed: readonly Runtime[] = MEASURES[measure].runtimes;
  const runtimes = runtimesOf(text ?? allowed.join(","));
  const refused = runtimes.filter((runtime) => !allowed.includes(runtime));
  if (refused.length > 0) {
    throw new Error(
      `--measure ${measure} runs on ${allowed.join(", ")} alone, not ${refused.join(", ")}`,
    );
  }
  return runtimes;
}

/**
 * Reads what a `growth` process's warmup did.
 *
 * @param value - What its child wrote, or the `growth` field of its kept line.
 * @returns The warmup, or `undefined` when `applied` is not a boolean or a number is missing or not
 *   finite.
 */
function growthOf(value: unknown): Growth | undefined {
  const applied = property(value, "applied");
  const [stepNs, warmupSamples, callsPerSample, warmupMs] = GROWTH_NUMBERS.map((key) => {
    const field = property(value, key);
    return typeof field === "number" && Number.isFinite(field) ? field : undefined;
  });
  if (typeof applied !== "boolean" || stepNs === undefined || warmupSamples === undefined) {
    return undefined;
  }
  if (callsPerSample === undefined || warmupMs === undefined) return undefined;
  return { stepNs, applied, warmupSamples, callsPerSample, warmupMs };
}

/**
 * Turns what one process left into its kept line.
 *
 * @param variantProcess - The process.
 * @param end - How it ended.
 * @param places - The repository and the directory, each absolute, cut out of an error.
 * @returns The line: the reading, and for `growth` the warmup, when the process exited 0 and wrote
 *   them, otherwise the error it wrote, or how it ended.
 */
function keptLineOf(variantProcess: VariantProcess, end: RunEnd, places: Places): KeptLine {
  const { round, runtime, measure, body, variant, readingPath } = variantProcess;
  const written = writtenAt(readingPath);
  const reading = property(written, "reading");
  const growth = measure === "growth" ? (growthOf(written) ?? null) : undefined;
  const read =
    exitedCleanly(end) &&
    typeof reading === "number" &&
    Number.isFinite(reading) &&
    growth !== null;
  const line = { round, runtime, body, variant };
  const grown = growth === undefined ? {} : { growth: read ? growth : null };
  return read
    ? { ...line, reading, error: null, ...grown }
    : { ...line, reading: null, error: errorOf(written, end, places), ...grown };
}

/**
 * Runs one try of a round: one process per runtime, body and variant, the variants in reverse order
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
  const { measure, runtimes, variants } = measurement;
  const { bodies } = MEASURES[measure];
  const ordered = inRoundOrder(variants, round);
  const readingPath = join(dir, READING_FILE);
  const places = { root: context.root, dir: resolve(dir) };
  for (const runtime of runtimes) {
    for (const body of bodies) {
      for (const variant of ordered) {
        await keepProcess(
          { round, runtime, measure, body, variant, readingPath },
          context.runProcess,
          (variantProcess, end) => keptLineOf(variantProcess, end, places),
          join(dir, keptFile(runtime, body, variant)),
        );
      }
    }
  }
  markRound(dir, round, runtimes.length * bodies.length * variants.length);
}

/**
 * Reads one kept line.
 *
 * @param text - The line.
 * @param name - The name of the file it is in.
 * @returns The line, or `undefined` when it is not JSON, its round is not a whole number of 1 or
 *   more, its runtime, body and variant do not name its file, it holds neither a reading nor an
 *   error alone, or it holds a `growth` field that is neither a warmup with a reading nor `null`
 *   with an error.
 */
function keptLineFrom(text: string, name: string): KeptLine | undefined {
  return parsedKeptLine(text, (value) => keptIdentityOf(value, name), keptOutcomeOf);
}

/**
 * Reads what a kept line names: its round, runtime, body and variant.
 *
 * @param value - The parsed line.
 * @param name - The name of the file it is in.
 * @returns The four, or `undefined` when the round is not a whole number of 1 or more, or the
 *   runtime, body and variant do not name the file.
 */
function keptIdentityOf(
  value: unknown,
  name: string,
): Pick<KeptLine, "round" | "runtime" | "body" | "variant"> | undefined {
  const [round, runtime, body, variant] = ["round", "runtime", "body", "variant"].map((key) =>
    property(value, key),
  );
  if (!isCount(round, 1)) return undefined;
  if (typeof runtime !== "string" || !isRuntime(runtime)) return undefined;
  if (typeof body !== "string" || typeof variant !== "string") return undefined;
  return keptFile(runtime, body, variant) === name ? { round, runtime, body, variant } : undefined;
}

/**
 * Reads what a kept line holds of its process's end: the reading or the error, and the `growth`.
 *
 * @param value - The parsed line.
 * @returns A reading with a `null` error, or an error with a `null` reading, with the `growth` field
 *   (see {@link keptGrowth}); `undefined` when the line holds neither alone or a bad `growth`.
 */
function keptOutcomeOf(value: unknown): Pick<KeptLine, "reading" | "error" | "growth"> | undefined {
  const reading = property(value, "reading");
  const error = property(value, "error");
  const read = error === null && typeof reading === "number";
  const grown = keptGrowth(property(value, "growth"), read);
  if (grown === undefined) return undefined;
  if (read) return { ...grown, reading, error };
  const failure = failureIn(value, ["reading"]);
  return failure === undefined ? undefined : { ...grown, reading: null, error: failure };
}

/**
 * Reads a kept line's `growth` field.
 *
 * @param kept - The field, `undefined` when the line holds none.
 * @param read - Whether the line holds a reading rather than an error.
 * @returns No field when the line holds none, the warmup on a line that read, `null` on one that
 *   failed, or `undefined` when the field is anything else.
 */
function keptGrowth(kept: unknown, read: boolean): { readonly growth?: Growth | null } | undefined {
  if (kept === undefined) return {};
  if (kept === null) return read ? undefined : { growth: null };
  const growth = growthOf(kept);
  return read && growth !== undefined ? { growth } : undefined;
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
  return keptLinesIn(dir, KEPT_FILE, keptLineFrom, keptFile("node", "<body>", "<variant>"));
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
  const lines = analysisLines(kept, REPSET);
  const blanks = lines.flatMap((line, at) => (line === "" ? [at] : []));
  const [processesEnd = lines.length, estimatesEnd = lines.length] = blanks;
  const processes = (): string[] => lines.slice(0, processesEnd);
  const rejected = (): string[] => rejectedTable(acceptedRounds(dir), triesOf(header));
  if (GROWTH_HEADER.test(header)) {
    const grown = kept.filter(
      (line): line is KeptLine & GrownReading =>
        line.reading !== null && line.growth !== null && line.growth !== undefined,
    );
    return {
      processes,
      estimates: () => [],
      "slow-counts": () => [],
      steps: () => stepsTable(grown),
      growth: () => growthTable(grown),
      rejected,
    };
  }
  return {
    processes,
    estimates: () => lines.slice(processesEnd + 1, estimatesEnd),
    "slow-counts": () => lines.slice(estimatesEnd + 1),
    steps: () => [],
    growth: () => [],
    rejected,
  };
}

/**
 * Names each failed process `dir` keeps.
 *
 * @param dir - The directory `--out` kept the lines in.
 * @returns One line per failed process: its round, runtime, body and variant, and its error.
 * @throws The error {@link keptLines} throws.
 */
function failuresOf(dir: string): string[] {
  return failuresIn(keptLines(dir), ({ round, runtime, body, variant }) =>
    processName(round, runtime, body, variant),
  );
}

/**
 * Runs one process of the series with `timing-loop-variants-child.ts`, on the runtime's executable,
 * with the flags repset's children start with, and `tsx` as the module a Node child imports first.
 *
 * @param variantProcess - The process to run.
 * @returns How the process ended, once it ends; the event loop runs meanwhile, so a signal is heard.
 * @throws Error naming the process when it cannot start.
 */
export function runBuiltProcess(variantProcess: VariantProcess): Promise<RunEnd> {
  const { round, runtime, measure, body, variant, readingPath } = variantProcess;
  return runChild(
    runtime,
    [CHILD_ENTRY, measure, body, variant, readingPath],
    processName(round, runtime, body, variant),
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
    defaultRounds: DEFAULT_ROUNDS,
    options: ["measure", "runtime", "factors"],
    measurementOf,
    tables: TABLES,
    filesOf: (_measurement, round) => [roundMarkerFile(round)],
    filePattern: ROUND_FILE,
    headerLines: ({ measure, runtimes, variants }) => [
      `# measure ${measure}: variants ${variants.join(", ")}`,
      `# runtimes ${runtimes.join(",")}: bodies ${MEASURES[measure].bodies.join(", ")}`,
      `# bench ${BENCH_FILE}`,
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
export function runTimingLoopVariants(
  args: readonly string[],
  input: VariantsInput,
): Promise<0 | 2> {
  return runRounds(variantsScript(input), args, input);
}

if (import.meta.main) {
  process.exitCode = await runTimingLoopVariants(process.argv.slice(2), {
    runProcess: runBuiltProcess,
    output: CONSOLE_OUTPUT,
    progress: CONSOLE_OUTPUT.error,
  });
}
