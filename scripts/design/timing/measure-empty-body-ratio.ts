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
 * `--table` prints one of them alone, after the header; `--from` prints the same header and tables
 * from a kept directory without measuring. It exits 0 once printed, and 2 on bad arguments, a
 * directory it may not use, an unreadable kept file or header, a wait that ran out, tries spent
 * short of the rounds asked, a process that cannot start, or, once printed, when a kept process
 * failed, naming each.
 */
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { childRuntimeFlags } from "../../../src/children.js";
import { RUNTIMES, type Runtime } from "../../../src/measure/runtime.js";
import { aligned, property, quotedList } from "../../../src/utils.js";
import { howRunEnded, type RunEnd, TS_LOADER } from "../../check-timing-accuracy.js";
import { REJECTED_DIR } from "../contests/accepted-runs.js";
import { CONSOLE_OUTPUT } from "../contests/command.js";
import { rejectedTable, triesOf } from "../contests/count-tables.js";
import {
  type RoundScript,
  roundsIn,
  runRounds,
  type RoundsInput,
} from "../contests/round-series.js";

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

const RUNTIME_NAMES: ReadonlySet<string> = new Set(RUNTIMES);

/** An accepted round's marker file: its round. */
const ROUND_FILE = /^round-(\d+)\.json$/u;

/** A kept file's name: the runtime in the first capture group, the body in the second. */
const KEPT_FILE = /^(node|bun)-(.+)\.jsonl$/u;

/** Where a process writes its reading in the directory, removed once the reading is kept. */
const READING_FILE = "reading.json";

const SIDE_FIELDS = ["min", "p25", "median", "p75", "mean", "sd", "callsPerSample"] as const;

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

/** One run's per-call readings in nanoseconds, as a process writes them. */
type Side = Readonly<Record<(typeof SIDE_FIELDS)[number], number>>;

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

/** The repository and the directory, each absolute, whose paths an error loses. */
interface Places {
  readonly root: string;
  readonly dir: string;
}

function isRuntime(name: string): name is Runtime {
  return RUNTIME_NAMES.has(name);
}

function roundFile(round: number): string {
  return `round-${String(round).padStart(2, "0")}.json`;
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
  const text = valueOf("runtime") ?? RUNTIMES.join(",");
  const names = text.split(",");
  const unknown = names.filter((name) => !isRuntime(name));
  if (unknown.length > 0) {
    throw new Error(`--runtime needs ${quotedList(RUNTIMES, "or")}, got ${unknown.join(", ")}`);
  }
  if (new Set(names).size !== names.length) throw new Error(`--runtime names one twice: ${text}`);
  return { runtimes: names.filter((name) => isRuntime(name)) };
}

/** Whether `value` is a side: a finite number for every field. */
function isSide(value: unknown): value is Side {
  return SIDE_FIELDS.every((field) => {
    const number = property(value, field);
    return typeof number === "number" && Number.isFinite(number);
  });
}

/**
 * Cuts each absolute path under the repository or the directory out of a text.
 *
 * @param text - The text, such as a body's error.
 * @param places - The repository and the directory, each absolute.
 * @returns The text, the directory written `<out>` and a path under the repository relative to it.
 */
function relativeIn(text: string, places: Places): string {
  return text
    .replaceAll(places.dir, "<out>")
    .replaceAll(`${places.root}${sep}`, "")
    .replaceAll(places.root, ".");
}

/** What a process wrote to its reading file, parsed; `undefined` when it wrote no JSON there. */
function writtenAt(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Whether a process exited 0 on its own. */
function exitedCleanly(end: RunEnd): boolean {
  return end.status === 0 && (end.signal ?? null) === null;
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
 * Names why a process left no reading.
 *
 * @param written - What it wrote to its reading file, parsed.
 * @param end - How it ended.
 * @param places - The repository and the directory, each absolute, cut out of the error.
 * @returns The error it wrote, else how it ended.
 */
function errorOf(written: unknown, end: RunEnd, places: Places): string {
  const error = property(written, "error");
  if (typeof error === "string") return relativeIn(error, places);
  return exitedCleanly(end)
    ? "the process exited 0 without a reading"
    : howRunEnded("the process", end);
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

/** The lines of the kept file at `path`, without its blank ones. */
function nonEmptyLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

/** The rounds `dir` keeps as accepted, by their marker files. */
function acceptedRounds(dir: string): Set<number> {
  return new Set(roundsIn(dir, ROUND_FILE));
}

/**
 * Moves from every kept file the lines of rounds `dir` does not keep as accepted to the end of the
 * file of the same name under `rejected/`. A line is appended there before it leaves the kept file,
 * so one cut short between the two steps is kept twice rather than lost.
 *
 * @param dir - The directory that keeps the lines.
 * @throws SyntaxError When a kept line is not JSON.
 * @throws The filesystem error from reading or writing a kept file or the rejected directory.
 */
function setAsideUnaccepted(dir: string): void {
  if (!existsSync(dir)) return;
  const accepted = acceptedRounds(dir);
  for (const name of readdirSync(dir).filter((file) => KEPT_FILE.test(file))) {
    const path = join(dir, name);
    const kept: string[] = [];
    const aside: string[] = [];
    for (const line of nonEmptyLines(path)) {
      const round = Number(property(JSON.parse(line), "round"));
      (accepted.has(round) ? kept : aside).push(line);
    }
    if (aside.length === 0) continue;
    mkdirSync(join(dir, REJECTED_DIR), { recursive: true });
    appendFileSync(join(dir, REJECTED_DIR, name), `${aside.join("\n")}\n`);
    if (kept.length === 0) rmSync(path);
    else writeFileSync(path, `${kept.join("\n")}\n`);
  }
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
      rmSync(readingPath, { force: true });
      const ratioProcess = { round, runtime, body, readingPath };
      const end = await context.runProcess(ratioProcess);
      const line = keptLineOf(ratioProcess, end, places);
      rmSync(readingPath, { force: true });
      appendFileSync(join(dir, keptFile(runtime, body)), `${JSON.stringify(line)}\n`);
    }
  }
  const processes = measurement.runtimes.length * BODIES.length;
  writeFileSync(join(dir, roundFile(round)), `${JSON.stringify({ round, processes })}\n`);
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
  const error = property(value, "error");
  if (error === null) return readingIn(value);
  const failed =
    typeof error === "string" &&
    property(value, "measured") === null &&
    property(value, "empty") === null &&
    property(value, "clockStepNs") === null;
  return failed ? { measured: null, empty: null, clockStepNs: null, error } : undefined;
}

/**
 * Reads one kept line.
 *
 * @param text - The line.
 * @param runtime - The runtime its file names.
 * @param body - The body its file names.
 * @returns The line, or `undefined` when it is not JSON, its round is not a whole number of 1 or
 *   more, it names another runtime or body, or it holds neither a reading nor an error alone (see
 *   {@link keptOutcomeOf}).
 */
function keptLineFrom(text: string, runtime: string, body: string): KeptLine | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const round = property(value, "round");
  if (typeof round !== "number" || !Number.isSafeInteger(round) || round < 1) return undefined;
  if (!isRuntime(runtime) || property(value, "runtime") !== runtime) return undefined;
  if (property(value, "body") !== body) return undefined;
  const outcome = keptOutcomeOf(value);
  return outcome === undefined ? undefined : { round, runtime, body, ...outcome };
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
  const names = readdirSync(dir).filter((name) => KEPT_FILE.test(name));
  if (names.length === 0) throw new Error(`${dir} keeps no ${keptFile("node", "<body>")} file`);
  return names.flatMap((name) => {
    const [, runtime = "", body = ""] = KEPT_FILE.exec(name) ?? [];
    return nonEmptyLines(join(dir, name)).map((text, at) => {
      const line = keptLineFrom(text, runtime, body);
      if (line === undefined) throw new Error(`${name}, line ${String(at + 1)}: not a kept line`);
      return line;
    });
  });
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
  return keptLines(dir)
    .filter(({ error }) => error !== null)
    .toSorted((left, right) => left.round - right.round)
    .map(
      ({ round, runtime, body, error }) => `${processName(round, runtime, body)}: ${String(error)}`,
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
  const executable = runtime === "node" ? process.execPath : runtime;
  const child = spawn(
    executable,
    [...childRuntimeFlags(runtime, TS_LOADER), CHILD_ENTRY, body, readingPath],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  return new Promise((resolveEnd, reject) => {
    child.once("error", (error) => {
      const name = processName(round, runtime, body);
      reject(new Error(`${name} cannot start: ${error.message}`, { cause: error }));
    });
    child.once("close", (status, signal) => {
      resolveEnd({ status, signal });
    });
  });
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
    filesOf: (_measurement, round) => [roundFile(round)],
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
 *   2 once printed when a kept process failed, naming each.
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
