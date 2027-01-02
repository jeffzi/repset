/**
 * Measures how each body of `empty-body-ratio.bench.ts` reads against the empty body of its kind,
 * without the empty-body check, for the record on the ratio to the empty body: one reading per
 * fresh process, and keeps every process's reading. On Node and Bun, each process is started by
 * `empty-body-ratio-child.ts` with the runtime flags repset's children get. On Chromium and WebKit,
 * each process is a fresh browser of that entry's build, whose page loads
 * `empty-body-ratio-page.ts` through repset's page entry, `dist/page.js`, as a `once` request, and
 * prints the reading.
 *
 *   node --import tsx scripts/design/timing/measure-empty-body-ratio.ts [--runtime <a>,<b>]
 *     [--calls-per-sample <n>] [--rounds <n>] [--load <n> | --wait-quiet]
 *     [--out <dir> [--resume]] [--table <name>]
 *   node --import tsx scripts/design/timing/measure-empty-body-ratio.ts --from <dir> [--table <name>]
 *
 * `--runtime` lists the runtime entries repset accepts (default node,bun): `node`, `bun`,
 * `chromium` and `webkit` for the builds Playwright launches, and `chromium@<milestone>` for a
 * milestone repset lists, at most one Chromium entry, whose lines share the kept files; `--rounds`
 * sets how many accepted rounds the series holds (default 310); each round runs one process per
 * runtime and body, the runtimes in the order given and the bodies in the bench file's order.
 * `--calls-per-sample` times every body and its empty body at that many calls per sample, on Node
 * and Bun alone, and adds the body `microsecond`, long enough to time at one call per sample;
 * without it, each run calibrates its count and no process runs `microsecond`.
 * `--load` keeps that many busy workers running beside every round, as `run.ts` does. Rounds follow
 * the rules of `count.ts`'s rounds: `--wait-quiet` and `--resume` act on each round as they do
 * there, a round rejected for its end load runs again, and one rejected on its third try is lost and
 * a further round takes its place.
 *
 * A body that throws, a process that exits non-zero or leaves no reading, a page that fails, or a
 * browser that dies or does not start for one process is kept as failed with its error and does not
 * stop the series; a process that cannot start, or a browser build that cannot be found or does not
 * start at its first lookup, does. `--out` keeps, for each runtime and body,
 * `<runtime>-<body>.jsonl`, one line per process of an accepted round, where the runtime is plain
 * `chromium` for every Chromium entry:
 *
 *   {"round": <n>, "runtime": <name>, "body": <name>, "measured": <side> | null,
 *    "empty": <side> | null, "clockStepNs": <number> | null, "error": <text> | null}
 *
 * where a side is `{"min", "p25", "median", "p75", "mean", "sd", "callsPerSample"}`, the per-call
 * readings in nanoseconds and the sample standard deviation, and `error` is `null` exactly when
 * both sides are given. A browser's line also holds `"version"`, the exact version its build
 * reports, such as `"143.0.7499.192"`; a Node or Bun line holds no version.
 *
 * Each accepted round also keeps `round-NN.json`, and the rounds set aside keep theirs under
 * `rejected/`; a line whose round keeps no `round-NN.json` moves to the end of
 * `rejected/<runtime>-<body>.jsonl`, which `--from` and `--resume` never read. No kept file names an
 * absolute path: an error's paths under the repository or `--out` are cut to relative ones.
 *
 * The header, kept as `header.txt` in `--out` and printed before the table, is the one `count.ts`
 * keeps, with the busy workers, the runtimes and the fixed calls per sample, if any. The one table,
 * `rejected`, lists each try rejected for its end load, and each round lost, with each try's start
 * and end load; it prints only when a round was rejected. `empty_body_ratio.py` reads the kept lines
 * and counts each body's processes.
 *
 * `--table` prints the table alone, without the header; `--from` prints the same header and table
 * from a kept directory without measuring. It exits 0 once printed, and 2 on bad arguments,
 * a directory it may not use, an unreadable kept file or header, a wait that ran out, tries spent
 * short of the rounds asked, a process that cannot start, or, once printed, when a process it just
 * measured failed, naming each; `--from` names a kept failed process and still exits 0.
 */
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type FoundRuntime, type Outcome, startChild } from "../../../src/children.js";
import {
  entryRuntime,
  isProcessRuntime,
  PROCESS_RUNTIMES,
  type Runtime,
  RUNTIME_NAMES,
  RUNTIMES,
  type RuntimeEntry,
} from "../../../src/measure/runtime.js";
import { DEFAULT_TIMEOUT, runtimeEntry } from "../../../src/options.js";
import { isCount, isFiniteNumber, isRecord, property, quotedList } from "../../../src/utils.js";
import type { RunEnd } from "../../command-run.js";
import type { StartOnce } from "../../timing-checks/accuracy.js";
import { CONSOLE_OUTPUT, countOption, distinctOption } from "../contests/command.js";
import { rejectedTable, triesOf } from "../contests/count-tables.js";
import { type RoundScript, runRounds, type RoundsInput } from "../contests/round-series.js";
import type { Side } from "./empty-body-ratio-child.js";
import {
  acceptedRounds,
  childRunner,
  errorOf,
  failureIn,
  failuresIn,
  jsonIn,
  keepRound,
  keptLinesIn,
  parsedKeptLine,
  type Places,
  ROUND_FILE,
  roundMarkerFile,
  runtimeLookup,
  setAsideUnaccepted,
  writtenAt,
} from "./process-rounds.js";

/** Starts the series' children, each runtime on the executable looked up at its first child. */
const runChild = childRunner();

/** Finds each browser entry's build once, at its first process. */
const findBrowser = runtimeLookup();

const PROGRAM = "measure-empty-body-ratio.ts";

const USAGE = [
  `usage: ${PROGRAM} [--runtime <a>,<b>] [--calls-per-sample <n>] [--rounds <n>]`,
  "         [--load <n> | --wait-quiet] [--out <dir> [--resume]] [--table <name>]",
  `       ${PROGRAM} --from <dir> [--table <name>]`,
].join("\n");

const BENCH_FILE = "scripts/design/timing/empty-body-ratio.bench.ts";

const CHILD_ENTRY = fileURLToPath(new URL("empty-body-ratio-child.ts", import.meta.url));

const PAGE_ENTRY = fileURLToPath(new URL("../../../dist/page.js", import.meta.url));

const PAGE_MODULE = new URL("empty-body-ratio-page.ts", import.meta.url).href;

/** The module a page loads as its `once` request's file, written beside the reading file. */
const PAGE_MODULE_FILE = "reading.js";

/** The case a page's `once` request runs, which the page module registers once it has read. */
const PAGE_CASE = "empty-body-ratio-reading";

/** The bodies of `empty-body-ratio.bench.ts` a calibrated series runs, in its order. */
const CALIBRATED_BODIES = [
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

/** The bodies a series at a fixed count runs: every body of `empty-body-ratio.bench.ts`, in its order. */
const FIXED_COUNT_BODIES = [...CALIBRATED_BODIES, "microsecond"] as const;

const TABLES = ["rejected"] as const;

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
  readonly runtime: RuntimeEntry;
  readonly body: string;
  /** The calls each sample of both runs times on Node and Bun; `undefined` calibrates them. */
  readonly callsPerSample?: number | undefined;
  readonly readingPath: string;
}

/**
 * Runs one process of the series, which writes its reading to the process's `readingPath`; a
 * browser process also writes there the `version` its build reports, beside its reading or error.
 *
 * @param ratioProcess - The process to run.
 * @returns How the process ended, at once or once it ends.
 * @throws Error when the process cannot be run at all, which stops the series.
 */
type RunProcess = (ratioProcess: RatioProcess) => RunEnd | Promise<RunEnd>;

/** What {@link runEmptyBodyRatio} runs and where it prints. */
interface RatioInput extends RoundsInput {
  readonly runProcess: RunProcess;
}

interface Measurement {
  /** In the order given, each different, at most one of them Chromium. */
  readonly runtimes: readonly RuntimeEntry[];
  /** The calls per sample of every process; `undefined` when each calibrates its own. */
  readonly callsPerSample: number | undefined;
}

/** What a kept line names: its process's round, runtime and body, and in a browser its version. */
interface KeptIdentity {
  readonly round: number;
  readonly runtime: Runtime;
  readonly body: string;
  /** The exact version the browser build reports; absent on Node and Bun. */
  readonly version?: string;
}

/** One kept line: a process of an accepted round, read or failed. */
interface KeptLine extends KeptIdentity {
  readonly measured: Side | null;
  readonly empty: Side | null;
  readonly clockStepNs: number | null;
  readonly error: string | null;
}

function keptFile(runtime: RuntimeEntry, body: string): string {
  return `${entryRuntime(runtime)}-${body}.jsonl`;
}

function processName(round: number, runtime: RuntimeEntry, body: string): string {
  return `round ${String(round)}, ${runtime}, ${body}`;
}

/**
 * Reads one runtime entry `--runtime` lists.
 *
 * @param text - The entry.
 * @returns The entry.
 * @throws Error naming `--runtime` and `text` when it names no runtime, and the ConfigError
 *   `runtimeEntry` throws when it names a milestone repset does not list.
 */
function runtimeEntryOption(text: string): RuntimeEntry {
  const entry = runtimeEntry("--runtime", text);
  if (entry === undefined) {
    throw new Error(
      `--runtime needs ${quotedList([...RUNTIMES, "chromium@<milestone>"], "or")}, got ${text}`,
    );
  }
  return entry;
}

/**
 * Reads `--calls-per-sample`.
 *
 * @param text - The option's value, `undefined` when absent.
 * @param runtimes - The runtimes the series runs.
 * @returns The count, or `undefined` when the option is absent.
 * @throws Error naming `--calls-per-sample` when `text` is not a whole number of 1 or more, or when
 *   `runtimes` holds a browser.
 */
function callsPerSampleOption(
  text: string | undefined,
  runtimes: readonly RuntimeEntry[],
): number | undefined {
  if (text === undefined) return undefined;
  const count = countOption("--calls-per-sample", text);
  const browsers = runtimes.filter((entry) => !isProcessRuntime(entry));
  if (browsers.length > 0) {
    throw new Error(
      `--calls-per-sample runs on ${quotedList(PROCESS_RUNTIMES, "and")} alone, but --runtime names ${quotedList(browsers, "and")}`,
    );
  }
  return count;
}

/**
 * Reads the series to measure from its options.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @returns The series.
 * @throws Error naming `--runtime` when it names an entry twice, one not known, or two Chromium
 *   entries, whose lines would share the kept files; the errors {@link runtimeEntryOption} and
 *   {@link callsPerSampleOption} throw.
 */
function measurementOf(valueOf: (option: string) => string | undefined): Measurement {
  const text = valueOf("runtime") ?? PROCESS_RUNTIMES.join(",");
  const runtimes = distinctOption("--runtime", text, runtimeEntryOption);
  const chromium = runtimes.filter((entry) => entryRuntime(entry) === "chromium");
  if (chromium.length > 1) {
    throw new Error(
      `--runtime names ${quotedList(chromium, "and")}, but takes one Chromium entry: their lines would share the kept files`,
    );
  }
  return { runtimes, callsPerSample: callsPerSampleOption(valueOf("calls-per-sample"), runtimes) };
}

/** The bodies each round of a series runs, in order. */
function bodiesOf({ callsPerSample }: Measurement): readonly string[] {
  return callsPerSample === undefined ? CALIBRATED_BODIES : FIXED_COUNT_BODIES;
}

/** Whether `value` is a side: a finite number for every field. */
function isSide(value: unknown): value is Side {
  return Object.keys(SIDE_FIELDS).every((field) => isFiniteNumber(property(value, field)));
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
 * Reads the version a browser process wrote beside its reading or error.
 *
 * @param ratioProcess - The process.
 * @param written - What it wrote, parsed.
 * @returns The browser's version, as the line's `version`; nothing on Node and Bun.
 * @throws Error naming the process when it ran in a browser and wrote no version.
 */
function versionOf(ratioProcess: RatioProcess, written: unknown): Pick<KeptIdentity, "version"> {
  const { round, runtime, body } = ratioProcess;
  const ranOn = entryRuntime(runtime);
  if (isProcessRuntime(ranOn)) return {};
  const version = property(written, "version");
  if (typeof version !== "string") {
    throw new TypeError(
      `${processName(round, runtime, body)} wrote no ${RUNTIME_NAMES[ranOn]} version`,
    );
  }
  return { version };
}

/**
 * Turns what one process left into its kept line.
 *
 * @param ratioProcess - The process.
 * @param end - How it ended.
 * @param places - The repository and the directory, each absolute, cut out of an error.
 * @returns The line: the reading when the process exited 0 and wrote one, otherwise the error it
 *   wrote, or how it ended; in a browser, with the version it wrote.
 * @throws The error {@link versionOf} throws.
 */
function keptLineOf(ratioProcess: RatioProcess, end: RunEnd, places: Places): KeptLine {
  const { round, runtime, body, readingPath } = ratioProcess;
  const written = writtenAt(readingPath);
  const version = versionOf(ratioProcess, written);
  const read = end.status === 0 ? readingIn(written) : undefined;
  const outcome = read ?? {
    measured: null,
    empty: null,
    clockStepNs: null,
    error: errorOf(written, end, places),
  };
  return { round, runtime: entryRuntime(runtime), body, ...version, ...outcome };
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
function measureRound(
  measurement: Measurement,
  dir: string,
  round: number,
  context: { readonly runProcess: RunProcess; readonly root: string },
): Promise<void> {
  const { runtimes, callsPerSample } = measurement;
  const bodies = bodiesOf(measurement);
  const processes = runtimes.flatMap((runtime) =>
    bodies.map((body) => ({ round, runtime, body, callsPerSample })),
  );
  return keepRound(
    { dir, round, processes },
    { ...context, lineOf: keptLineOf, fileOf: ({ runtime, body }) => keptFile(runtime, body) },
  );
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
 * Reads what a kept line names: its round, runtime and body, and in a browser its version.
 *
 * @param value - The parsed line.
 * @param name - The name of the file it is in.
 * @returns The line's identity, or `undefined` when the round is not a whole number of 1 or more,
 *   the runtime and body do not name the file, or a browser's line holds no version.
 */
function keptIdentityOf(value: unknown, name: string): KeptIdentity | undefined {
  const [, named = "", body = ""] = KEPT_FILE.exec(name) ?? [];
  const runtime = RUNTIMES.find((known) => known === named);
  const round = property(value, "round");
  if (!isCount(round, 1)) return undefined;
  if (runtime === undefined || property(value, "runtime") !== runtime) return undefined;
  if (property(value, "body") !== body) return undefined;
  if (isProcessRuntime(runtime)) return { round, runtime, body };
  const version = property(value, "version");
  return typeof version === "string" ? { round, runtime, body, version } : undefined;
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

/**
 * Reads the rounds `dir` keeps and builds the table's printer.
 *
 * @param dir - The directory `--out` kept the rounds in.
 * @param header - The header kept in `dir`.
 * @returns The table's printer, which prints no line when no round was rejected.
 * @throws The filesystem error from listing `dir`.
 */
function tablesOf(dir: string, header: string): Record<TableName, () => string[]> {
  const accepted = acceptedRounds(dir);
  return { rejected: () => rejectedTable(accepted, triesOf(header)) };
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

/** The module a page loads as its `once` request's file: it reads `body` and prints the reading. */
function pageModule(body: string): string {
  return [
    `import { readInPage } from ${JSON.stringify(PAGE_MODULE)};`,
    `await readInPage(${JSON.stringify(body)}, ${JSON.stringify(PAGE_CASE)});`,
    "",
  ].join("\n");
}

/**
 * Reads what a page left: the last line it printed that holds a reading or an error, and how its
 * request ended.
 *
 * @param outcome - How the page's `once` request ended, with what it printed.
 * @returns The reading when the request answered and the page printed one, otherwise the error the
 *   page printed, else why the request did not answer, as `<phase>: <message>`.
 */
function pageReading(outcome: Outcome<"once">): object {
  const printed = outcome.output
    .split("\n")
    .map((line) => jsonIn(line))
    .findLast(
      (value): value is Record<string, unknown> =>
        isRecord(value) && ("measured" in value || "error" in value),
    );
  const error = printed?.["error"];
  if (typeof error === "string") return { error };
  if (outcome.status === "ok" && printed !== undefined) return printed;
  if (outcome.status === "failed")
    return { error: `${outcome.error.phase}: ${outcome.error.message}` };
  if (outcome.status === "stopped") return { error: "child: the page was stopped" };
  return { error: "child: the page printed no reading" };
}

/**
 * Runs one process of the series in a fresh browser of `browser`'s build: a `once` request from
 * repset's page entry on a module, written beside `readingPath` and removed once the page ends,
 * that reads the body with `empty-body-ratio-page.ts`, within the default timeout a repset run
 * gets. It writes what the page printed, or why it printed nothing, with the build's version, to
 * the process's `readingPath`.
 *
 * @param browser - The browser build.
 * @param ratioProcess - The process to run.
 * @param start - Starts the page and reads its outcome.
 * @returns Status 0 once a reading is written; status 1 once an error is written.
 * @throws The filesystem error from writing or removing the module, or writing the reading.
 * @throws Whatever `start` throws, such as the page server failing to start.
 */
async function runInPage(
  browser: FoundRuntime,
  ratioProcess: RatioProcess,
  start: StartOnce,
): Promise<RunEnd> {
  // Beside the reading file, under `--out`, so an error that names the module loses its path.
  const file = join(dirname(ratioProcess.readingPath), PAGE_MODULE_FILE);
  try {
    writeFileSync(file, pageModule(ratioProcess.body));
    const outcome = await start(
      browser,
      { mode: "once", file, id: PAGE_CASE },
      { timeout: DEFAULT_TIMEOUT, nodeImport: undefined, entry: PAGE_ENTRY },
    );
    const reading = pageReading(outcome);
    writeFileSync(
      ratioProcess.readingPath,
      JSON.stringify({ ...reading, version: browser.version }),
    );
    return { status: "error" in reading ? 1 : 0, signal: null };
  } finally {
    rmSync(file, { force: true });
  }
}

/**
 * Runs one process of the series. On Node and Bun, it starts `empty-body-ratio-child.ts` on the
 * runtime's executable, with the flags repset's children start with, and `tsx` as the module a Node
 * child imports first. On Chromium and WebKit, it reads the body in a fresh browser of the entry's
 * build (see {@link runInPage}).
 *
 * @param ratioProcess - The process to run.
 * @param start - Starts a browser process's page and reads its outcome.
 * @returns How the process ended, once it ends; the event loop runs meanwhile, so a signal is heard.
 * @throws Error naming the process when a Node or Bun process cannot start.
 * @throws The error the runtime lookup throws when the runtime or the browser build cannot be found
 *   or started, for every process of that entry.
 * @throws The error {@link runInPage} throws.
 */
export async function runBuiltProcess(
  ratioProcess: RatioProcess,
  start: StartOnce = startChild,
): Promise<RunEnd> {
  const { round, runtime, body, callsPerSample, readingPath } = ratioProcess;
  if (isProcessRuntime(runtime)) {
    const count = callsPerSample === undefined ? [] : [String(callsPerSample)];
    return runChild(
      runtime,
      [CHILD_ENTRY, body, readingPath, ...count],
      processName(round, runtime, body),
    );
  }
  return runInPage(await findBrowser(runtime), ratioProcess, start);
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
    options: ["runtime", "calls-per-sample"],
    measurementOf,
    tables: TABLES,
    filesOf: (_measurement, round) => [roundMarkerFile(round)],
    filePattern: ROUND_FILE,
    headerLines: (measurement) => {
      const { runtimes, callsPerSample } = measurement;
      const bodyCount = String(bodiesOf(measurement).length);
      return [
        `# runtimes ${runtimes.join(",")}: ${bodyCount} bodies of ${BENCH_FILE}`,
        ...(callsPerSample === undefined ? [] : [`# calls per sample: ${String(callsPerSample)}`]),
      ];
    },
    measure: (measurement, dir, round) => measureRound(measurement, dir, round, context),
    tablesOf,
    takesLoad: true,
    failuresOf,
    settle: setAsideUnaccepted,
  };
}

/**
 * Runs the series the arguments ask for, or reads a kept one, and prints its table (see the module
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
