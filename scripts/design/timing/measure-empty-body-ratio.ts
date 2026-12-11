/**
 * Measures how each body of `empty-body-ratio.bench.ts` reads against the empty body of its kind,
 * without the empty-body check, for the record on the ratio to the empty body: one reading per
 * fresh process, each process started by `empty-body-ratio-child.ts` with the runtime flags
 * repset's children get, and keeps every process's reading.
 *
 *   node --import tsx scripts/design/timing/measure-empty-body-ratio.ts [--runtime <a>,<b>]
 *     [--rounds <n>] [--load <n> | --wait-quiet [--allow-loaded]] [--out <dir> [--resume]]
 *     [--table <name>]
 *   node --import tsx scripts/design/timing/measure-empty-body-ratio.ts --from <dir> [--table <name>]
 *
 * `--runtime` lists the runtimes (default node,bun); `--rounds` sets how many accepted rounds the
 * series holds (default 310); each round runs one process per runtime and body, the runtimes in the
 * order given and the bodies in the bench file's order. `--load` keeps that many busy workers
 * running beside every round, as `run.ts` does. Rounds follow the rules of `count.ts`'s rounds:
 * `--wait-quiet`, `--allow-loaded` and `--resume` act on each round as they do there, a round
 * rejected for its end load runs again, and one rejected on its third try is lost and a further
 * round takes its place.
 *
 * A body that throws, or a process that exits non-zero or leaves no reading, is kept as failed with
 * its error and does not stop the series; a process that cannot start does. `--out` keeps, for each
 * runtime and body, `<runtime>-<body>.jsonl`, one line per process of an accepted round:
 *
 *   {"round": <n>, "runtime": <name>, "body": <name>, "measured": <side> | null,
 *    "empty": <side> | null, "clockStepNs": <number> | null, "error": <text> | null}
 *
 * where a side is `{"min", "p25", "median", "p75", "mean", "sd", "callsPerSample"}`, the per-call
 * readings in nanoseconds and the sample standard deviation, and `error` is `null` exactly when
 * both sides are given. Each accepted round also keeps `round-NN.json`, and the rounds set aside
 * keep theirs under `rejected/`; a line whose round keeps no `round-NN.json` moves to the end of
 * `rejected/<runtime>-<body>.jsonl`, which `--from` and `--resume` never read. No kept file names an
 * absolute path: an error's paths under the repository or `--out` are cut to relative ones.
 *
 * The header, kept as `header.txt` in `--out` and printed before the tables, is the one `count.ts`
 * keeps, with the busy workers and the runtimes. The tables, in order:
 *
 * - `processes`: for each runtime and body, the processes kept and how many failed.
 * - `rejected`: each try rejected for its end load, and each round lost, with each try's start and
 *   end load; printed only when a round was rejected.
 *
 * `--table` prints one of them alone, without the header; `--from` prints the same header and
 * tables from a kept directory without measuring. It exits 0 once printed, and 2 on bad arguments,
 * a directory it may not use, an unreadable kept file or header, a wait that ran out, tries spent
 * short of the rounds asked, a process that cannot start, or, once printed, when a process it just
 * measured failed, naming each; `--from` names a kept failed process and still exits 0.
 */
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RUNTIMES, type Runtime } from "../../../src/measure/runtime.js";
import { isRuntime } from "../../../src/options.js";
import { aligned, isCount, property } from "../../../src/utils.js";
import type { RunEnd } from "../../timing-checks/accuracy.js";
import { CONSOLE_OUTPUT } from "../contests/command.js";
import { rejectedTable, triesOf } from "../contests/count-tables.js";
import { type RoundScript, runRounds, type RoundsInput } from "../contests/round-series.js";
import type { Side } from "./empty-body-ratio-child.js";
import {
  acceptedRounds,
  childRunner,
  errorOf,
  exitedCleanly,
  failureIn,
  failuresIn,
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

/** Starts the series' children, each runtime on the executable looked up at its first child. */
const runChild = childRunner();

const PROGRAM = "measure-empty-body-ratio.ts";

const USAGE = [
  `usage: ${PROGRAM} [--runtime <a>,<b>] [--rounds <n>] [--load <n> | --wait-quiet [--allow-loaded]]`,
  "         [--out <dir> [--resume]] [--table <name>]",
  `       ${PROGRAM} --from <dir> [--table <name>]`,
].join("\n");

const BENCH_FILE = "scripts/design/timing/empty-body-ratio.bench.ts";

const CHILD_ENTRY = fileURLToPath(new URL("empty-body-ratio-child.ts", import.meta.url));

/** The bodies of `empty-body-ratio.bench.ts`, in its order. */
const BODIES = [
  "object-1",
  "object-2",
  "object-4",
  "object-8",
  "roots-1",
  "roots-2",
  "roots-4",
  "counter",
  "nothing",
  "roots-4-unused",
  "per-call-sort",
  "per-call-nothing",
] as const;

const TABLES = ["processes", "rejected"] as const;

type TableName = (typeof TABLES)[number];

/** A kept file's name: the runtime in the first capture group, the body in the second. */
const KEPT_FILE = new RegExp(`^(${RUNTIMES.join("|")})-(.+)\\.jsonl$`, "u");

/** Each field of a side, as the child writes it: the type check fails when the two differ. */
const SIDE_FIELDS: Readonly<Record<keyof Side, true>> = {
  min: true,
  p25: true,
  median: true,
  p75: true,
  mean: true,
  sd: true,
  callsPerSample: true,
};

/** One process of the series: its round, what it runs, and where it writes its reading. */
export interface RatioProcess {
  readonly round: number;
  readonly runtime: Runtime;
  readonly body: string;
  readonly readingPath: string;
}

/**
 * Runs one process of the series, which writes its reading to the process's `readingPath`.
 *
 * @param ratioProcess - The process to run.
 * @returns How the process ended, at once or once it ends.
 * @throws Error naming the process when it cannot start.
 */
type RunProcess = (ratioProcess: RatioProcess) => RunEnd | Promise<RunEnd>;

/** What {@link runEmptyBodyRatio} runs and where it prints. */
interface RatioInput extends RoundsInput {
  readonly runProcess: RunProcess;
}

interface Measurement {
  /** In the order given, each different. */
  readonly runtimes: readonly Runtime[];
}

/** One kept line: a process of an accepted round, read or failed. */
interface KeptLine {
  readonly round: number;
  readonly runtime: Runtime;
  readonly body: string;
  readonly measured: Side | null;
  readonly empty: Side | null;
  readonly clockStepNs: number | null;
  readonly error: string | null;
}

function keptFile(runtime: Runtime, body: string): string {
  return `${runtime}-${body}.jsonl`;
}

function processName(round: number, runtime: Runtime, body: string): string {
  return `round ${String(round)}, ${runtime}, ${body}`;
}

/**
 * Reads the series to measure from its options.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @returns The series.
 * @throws Error naming `--runtime` when it names a runtime twice or one not known.
 */
function measurementOf(valueOf: (option: string) => string | undefined): Measurement {
  return { runtimes: runtimesOf(valueOf("runtime") ?? RUNTIMES.join(",")) };
}

/** Whether `value` is a side: a finite number for every field. */
function isSide(value: unknown): value is Side {
  return Object.keys(SIDE_FIELDS).every((field) => {
    const number = property(value, field);
    return typeof number === "number" && Number.isFinite(number);
  });
}

/** The reading a process wrote, both sides and the clock step; `undefined` when it wrote none. */
function readingIn(written: unknown): KeptOutcome | undefined {
  const measured = property(written, "measured");
  const empty = property(written, "empty");
  const clockStepNs = property(written, "clockStepNs");
  return isSide(measured) && isSide(empty) && typeof clockStepNs === "number"
    ? { measured, empty, clockStepNs, error: null }
    : undefined;
}

/**
 * Turns what one process left into its kept line.
 *
 * @param ratioProcess - The process.
 * @param end - How it ended.
 * @param places - The repository and the directory, each absolute, cut out of an error.
 * @returns The line: the reading when the process exited 0 and wrote one, otherwise the error it
 *   wrote, or how it ended.
 */
function keptLineOf(ratioProcess: RatioProcess, end: RunEnd, places: Places): KeptLine {
  const { round, runtime, body, readingPath } = ratioProcess;
  const written = writtenAt(readingPath);
  const read = exitedCleanly(end) ? readingIn(written) : undefined;
  const outcome = read ?? {
    measured: null,
    empty: null,
    clockStepNs: null,
    error: errorOf(written, end, places),
  };
  return { round, runtime, body, ...outcome };
}

/**
 * Runs one try of a round: one process per runtime and body, keeping each process's line as it
 * ends, then the round's marker file.
 *
 * @param measurement - The series.
 * @param dir - The directory that keeps the lines.
 * @param round - The round.
 * @param context - Runs each process; the repository whose paths an error loses.
 * @throws Error from `runProcess` when a process cannot start.
 * @throws The error {@link setAsideUnaccepted} throws.
 * @throws The filesystem error from reading or writing the directory.
 */
async function measureRound(
  measurement: Measurement,
  dir: string,
  round: number,
  context: { readonly runProcess: RunProcess; readonly root: string },
): Promise<void> {
  setAsideUnaccepted(dir);
  const readingPath = join(dir, READING_FILE);
  const places = { root: context.root, dir: resolve(dir) };
  for (const runtime of measurement.runtimes) {
    for (const body of BODIES) {
      await keepProcess(
        { round, runtime, body, readingPath },
        context.runProcess,
        (ratioProcess, end) => keptLineOf(ratioProcess, end, places),
        join(dir, keptFile(runtime, body)),
      );
    }
  }
  markRound(dir, round, measurement.runtimes.length * BODIES.length);
}

/** What one kept line says of its process: both sides and the clock step, or the error. */
type KeptOutcome = Pick<KeptLine, "measured" | "empty" | "clockStepNs" | "error">;

/**
 * Reads what a kept line says of its process.
 *
 * @param value - The parsed line.
 * @returns Both sides and the clock step with a `null` error, or the error with neither side nor
 *   clock step; `undefined` for anything else.
 */
function keptOutcomeOf(value: unknown): KeptOutcome | undefined {
  if (property(value, "error") === null) return readingIn(value);
  const error = failureIn(value, ["measured", "empty", "clockStepNs"]);
  return error === undefined
    ? undefined
    : { measured: null, empty: null, clockStepNs: null, error };
}

/**
 * Reads what a kept line names: its round, runtime and body.
 *
 * @param value - The parsed line.
 * @param name - The name of the file it is in.
 * @returns The three, or `undefined` when the round is not a whole number of 1 or more, or the
 *   runtime and body do not name the file.
 */
function keptIdentityOf(
  value: unknown,
  name: string,
): { round: number; runtime: Runtime; body: string } | undefined {
  const [, runtime = "", body = ""] = KEPT_FILE.exec(name) ?? [];
  const round = property(value, "round");
  if (!isCount(round, 1)) return undefined;
  if (!isRuntime(runtime) || property(value, "runtime") !== runtime) return undefined;
  if (property(value, "body") !== body) return undefined;
  return { round, runtime, body };
}

/**
 * Reads one kept line.
 *
 * @param text - The line.
 * @param name - The name of the file it is in.
 * @returns The line, or `undefined` when it is not JSON, it does not name its file (see
 *   {@link keptIdentityOf}), or it holds neither a reading nor an error alone (see
 *   {@link keptOutcomeOf}).
 */
function keptLineFrom(text: string, name: string): KeptLine | undefined {
  return parsedKeptLine(text, (value) => keptIdentityOf(value, name), keptOutcomeOf);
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
  return keptLinesIn(dir, KEPT_FILE, keptLineFrom, keptFile("node", "<body>"));
}

/** Where `runtime` and `body` sort: by runtime, then in the bench file's order. */
function rankOf(runtime: string, body: string): number {
  const bodyIndex = BODIES.findIndex((name) => name === body);
  return RUNTIMES.findIndex((name) => name === runtime) * (BODIES.length + 1) + bodyIndex;
}

/**
 * Builds the processes table: for each runtime and body, the processes kept and those that failed.
 *
 * @param lines - Every kept line.
 * @param rounds - How many rounds are kept.
 * @returns The table's lines, headed by the count of accepted rounds.
 */
function processesTable(lines: readonly KeptLine[], rounds: number): string[] {
  const groups = [...Map.groupBy(lines, ({ runtime, body }) => `${runtime} ${body}`).values()];
  const rows = groups
    .map((group) => {
      const [first] = group;
      const runtime = first?.runtime ?? "";
      const body = first?.body ?? "";
      const failed = group.filter(({ error }) => error !== null).length;
      return {
        rank: rankOf(runtime, body),
        cells: [runtime, body, String(group.length), String(failed)],
      };
    })
    .toSorted((left, right) => left.rank - right.rank)
    .map(({ cells }) => cells);
  return [
    `# one process per runtime and body each round, over ${String(rounds)} accepted rounds`,
    ...aligned(["runtime", "body", "processes", "failed"], rows),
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
  const lines = keptLines(dir);
  const accepted = acceptedRounds(dir);
  return {
    processes: () => processesTable(lines, accepted.size),
    rejected: () => rejectedTable(accepted, triesOf(header)),
  };
}

/**
 * Names each failed process `dir` keeps.
 *
 * @param dir - The directory `--out` kept the lines in.
 * @returns One line per failed process: its round, runtime and body, and its error.
 * @throws The error {@link keptLines} throws.
 */
function failuresOf(dir: string): string[] {
  return failuresIn(keptLines(dir), ({ round, runtime, body }) =>
    processName(round, runtime, body),
  );
}

/**
 * Runs one process of the series with `empty-body-ratio-child.ts`, on the runtime's executable, with
 * the flags repset's children start with, and `tsx` as the module a Node child imports first.
 *
 * @param ratioProcess - The process to run.
 * @returns How the process ended, once it ends; the event loop runs meanwhile, so a signal is heard.
 * @throws Error naming the process when it cannot start.
 */
export function runBuiltProcess(ratioProcess: RatioProcess): Promise<RunEnd> {
  const { round, runtime, body, readingPath } = ratioProcess;
  return runChild(runtime, [CHILD_ENTRY, body, readingPath], processName(round, runtime, body));
}

/**
 * The series as a measuring script of rounds.
 *
 * @param input - Runs each process, and names the repository whose paths an error loses.
 * @returns The script.
 */
function ratioScript(input: RatioInput): RoundScript<Measurement, TableName> {
  const context = { runProcess: input.runProcess, root: resolve(input.root ?? ".") };
  return {
    program: PROGRAM,
    usage: USAGE,
    defaultRounds: "310",
    options: ["runtime"],
    measurementOf,
    tables: TABLES,
    filesOf: (_measurement, round) => [roundMarkerFile(round)],
    filePattern: ROUND_FILE,
    headerLines: ({ runtimes }) => [
      `# runtimes ${runtimes.join(",")}: ${String(BODIES.length)} bodies of ${BENCH_FILE}`,
    ],
    measure: (measurement, dir, round) => measureRound(measurement, dir, round, context),
    tablesOf,
    takesLoad: true,
    failuresOf,
    settle: setAsideUnaccepted,
  };
}

/**
 * Runs the series the arguments ask for, or reads a kept one, and prints its tables (see the module
 * comment).
 *
 * @param args - The command's arguments.
 * @param input - Runs each process, starts the busy workers, reads the load, names the repository,
 *   and where the lines, the progress and the error go.
 * @returns 0 once printed; 2 on bad arguments, a directory it may not use, an unreadable kept file
 *   or header, a wait that ran out, tries spent short of the rounds asked or a process that cannot
 *   start, each named on the error output, after the usage line when the arguments are not valid;
 *   2 once printed when a process it just measured failed, naming each. With `--from`, a kept
 *   failed process is named and it returns 0.
 * @throws The filesystem error from creating the temporary directory or removing it.
 */
export function runEmptyBodyRatio(args: readonly string[], input: RatioInput): Promise<0 | 2> {
  return runRounds(ratioScript(input), args, input);
}

if (import.meta.main) {
  process.exitCode = await runEmptyBodyRatio(process.argv.slice(2), {
    runProcess: runBuiltProcess,
    output: CONSOLE_OUTPUT,
    progress: CONSOLE_OUTPUT.error,
  });
}
