/**
 * Measures whether a top-level `await` in a bench file moves repset's readings, which backs timing
 * record 22: runs `without-top-level-await.bench.ts` (`plain`) and `with-top-level-await.bench.ts`
 * (`waiting`), which differ in one line, the waiting file awaiting a timer at top level before its
 * cases register. Every repset child imports the whole bench file, so the two variants are two
 * files, not two contenders. Both register the same three bodies: `each`, `inlined` and
 * `square-roots`.
 *
 *   node --import tsx scripts/design/timing/top-level-await.ts [--rounds <n>] [--runtime <list>]
 *     [--wait-quiet [--allow-loaded]] [--out <dir> [--resume]] [--table <name>]
 *   node --import tsx scripts/design/timing/top-level-await.ts --from <dir> [--table <name>]
 *
 * `--rounds` sets how many accepted rounds the comparison holds (default 12, at most 100);
 * `--runtime` lists the runtimes, separated by commas (default node,bun). Each round runs one
 * repset process per runtime and file, the files' order reversed every other round. Rounds follow
 * the rules `count.ts`'s module comment gives: the quiet wait, rounds rejected for their end load,
 * lost rounds, the header and `--resume`.
 *
 * The tables, in order, each `m = 3 × runtimes` comparisons wide:
 *
 * - `processes`: per body, runtime and file, the processes, the median over rounds of the body's
 *   median, and the slow processes: those more than 10 % above the fastest process of that body and
 *   runtime over both files.
 * - `estimates`: per body and runtime, the Hodges–Lehmann ratio of the waiting file over the plain
 *   one from the per-round log ratios, its exact signed-rank interval at the joint level
 *   `1 − 0.05 / m`, that level, the exact signed-rank p, and how many rounds read slower from the
 *   waiting file.
 * - `rounds`: per body and runtime, the rounds run, the 1 % margin, the half-width the interval
 *   reached, and the fewest rounds at which that half-width would fit the margin.
 * - `rejected`: each try rejected for its end load, and each round lost; printed only when a round
 *   was rejected.
 *
 * An interval over too few rounds for its level prints `n/a`, as do the half-width and the rounds
 * that rest on it. `--table` prints one table alone, without the header. `--out` keeps each
 * process's report as `round-NN-<runtime>-<file>.json`; `--from` prints the same header and tables
 * from such a directory without measuring.
 *
 * Run it from the repository root, after a build: it runs `dist/cli.js`, one process at a time. It
 * exits 0 once printed, and 2 on bad arguments, a directory it may not use, an unreadable kept
 * report or header, a kept report whose body failed, a wait that ran out, tries spent short of the
 * rounds asked, or at the first process that fails, naming its round, runtime and file, and the
 * phase and message of a body that failed.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { hodgesLehmann, signedRankP } from "../../../src/judge.js";
import { RUNTIMES, type Runtime } from "../../../src/measure/runtime.js";
import { isRuntime } from "../../../src/options.js";
import { ALPHA } from "../../../src/schedule.js";
import { aligned, thrownMessage, valueAt } from "../../../src/utils.js";
import { readReport } from "../../read-report.js";
import {
  caseFailure,
  CLI,
  repsetEnv,
  type RunEnd,
  TS_LOADER,
  unfinishedRun,
} from "../../timing-checks/accuracy.js";
import { CONSOLE_OUTPUT } from "../contests/command.js";
import {
  halfWidthOf,
  MARGIN,
  rejectedTable,
  roundsForMargin,
  triesOf,
} from "../contests/count-tables.js";
import { NOT_AVAILABLE, percent, percentOf } from "../contests/report.js";
import {
  type RoundScript,
  roundsIn,
  runRounds,
  type RoundsInput,
} from "../contests/round-series.js";
import {
  checkRounds,
  DEFAULT_ROUNDS,
  exitedCleanly,
  inRoundOrder,
  runtimesOf,
} from "./process-rounds.js";
import {
  type Cell,
  cellsOf,
  intervalAt,
  pairedLogRatios,
  processesTable,
  pText,
  type VariantReading,
} from "./variant-analysis.js";

const PROGRAM = "top-level-await.ts";

const USAGE = [
  `usage: ${PROGRAM} [--rounds <n>] [--runtime <list>] [--wait-quiet [--allow-loaded]]`,
  "         [--out <dir> [--resume]] [--table <name>]",
  `       ${PROGRAM} --from <dir> [--table <name>]`,
].join("\n");

/** The files, the plain one first: an odd round runs them in this order, an even round reversed. */
const FILES = ["plain", "waiting"] as const;

type FileName = (typeof FILES)[number];

const BENCH_FILES: Readonly<Record<FileName, string>> = {
  plain: join("scripts", "design", "timing", "without-top-level-await.bench.ts"),
  waiting: join("scripts", "design", "timing", "with-top-level-await.bench.ts"),
};

/** The bodies both bench files register, by the names they register them under. */
const BODIES = ["each", "inlined", "square-roots"] as const;

const TABLES = ["processes", "estimates", "rounds", "rejected"] as const;

type TableName = (typeof TABLES)[number];

/**
 * A kept report's file name, as `reportFile` writes it: its round, runtime and file; `.json.gz`
 * once the set is prepared for publishing.
 */
const REPORT_FILE = new RegExp(
  `^round-(\\d+)-(${RUNTIMES.join("|")})-(plain|waiting)\\.json(?:\\.gz)?$`,
  "u",
);

/** One process of the comparison: its round, what it runs, and where its report goes. */
export interface AwaitProcess {
  readonly round: number;
  readonly runtime: Runtime;
  readonly file: FileName;
  readonly reportPath: string;
}

/**
 * Runs one process of the comparison, which writes its report to the process's `reportPath`.
 *
 * @param awaitProcess - The process to run.
 * @returns How the process ended, at once or once it ends.
 * @throws Error naming the process when it cannot start.
 */
type RunProcess = (awaitProcess: AwaitProcess) => RunEnd | Promise<RunEnd>;

/** What {@link runTopLevelAwait} runs and where it prints. */
interface AwaitInput extends RoundsInput {
  readonly runProcess: RunProcess;
}

interface Measurement {
  /** In the order given, each different. */
  readonly runtimes: readonly Runtime[];
}

/** One comparison: the waiting file over the plain one in one cell, at the joint `level`. */
interface Comparison {
  readonly cell: Cell;
  readonly logRatios: readonly number[];
  readonly level: number;
  /** The interval of the log ratios at `level`; `undefined` when the rounds are too few for it. */
  readonly interval: readonly [number, number] | undefined;
}

function isFile(name: string | undefined): name is FileName {
  return name === "plain" || name === "waiting";
}

function reportFile(round: number, runtime: Runtime, file: FileName): string {
  return `round-${String(round).padStart(2, "0")}-${runtime}-${file}.json`;
}

function processName(round: number, runtime: Runtime, file: FileName): string {
  return `round ${String(round)}, ${runtime}, ${file}`;
}

/**
 * Reads the comparison to measure from its options.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @returns The comparison.
 * @throws Error naming `--rounds` when it is not a whole number from 1 to 100, and `--runtime` when
 *   it names a runtime twice or one not known.
 */
function measurementOf(valueOf: (option: string) => string | undefined): Measurement {
  checkRounds(valueOf("rounds"));
  return { runtimes: runtimesOf(valueOf("runtime") ?? RUNTIMES.join(",")) };
}

/**
 * Reads each body's median from one process's report.
 *
 * @param name - The process's name, which every error names.
 * @param reportPath - The report the process wrote.
 * @param end - How the process ended.
 * @returns Each body's median in nanoseconds per call, in {@link BODIES}' order.
 * @throws Error naming the process and the failed body's phase and message when a body failed: the
 *   process exited 1 and its report holds a failed result, or the report holds one for a body.
 * @throws Error naming the process and how it ended when it ended otherwise than with status 0.
 * @throws Error naming the process when its report is missing or unreadable, or a body is missing
 *   from it or holds no time.
 */
function mediansOf(name: string, reportPath: string, end: RunEnd): number[] {
  if (!exitedCleanly(end)) throw new Error(unfinishedRun(name, end, reportPath));
  const { results } = readReport(name, reportPath);
  return BODIES.map((body) => {
    const result = results.find(({ id }) => id === body);
    if (result === undefined) throw new Error(`${name}: ${reportPath} holds no ${body}`);
    if (result.status === "failed") throw new Error(caseFailure(name, result));
    if (result.time === null) throw new Error(`${name}: ${body} holds no time`);
    return result.time.median;
  });
}

/**
 * Runs one try of a round, one process per runtime and file, the files in the round's order, and
 * checks each as it ends.
 *
 * @param measurement - The comparison.
 * @param dir - The directory that keeps the reports.
 * @param round - The round.
 * @param runProcess - Runs each process.
 * @throws Error naming the round, runtime and file at the first process that fails (see
 *   {@link mediansOf}), or from `runProcess`.
 */
async function measureRound(
  measurement: Measurement,
  dir: string,
  round: number,
  runProcess: RunProcess,
): Promise<void> {
  for (const runtime of measurement.runtimes) {
    for (const file of inRoundOrder(FILES, round)) {
      const reportPath = join(dir, reportFile(round, runtime, file));
      const end = await runProcess({ round, runtime, file, reportPath });
      mediansOf(processName(round, runtime, file), reportPath, end);
    }
  }
}

/**
 * Reads every body's reading from the reports `dir` keeps for its accepted rounds.
 *
 * @param dir - The directory `--out` kept the reports in.
 * @returns One reading per body, runtime, file and round, ordered by body, runtime, file, round.
 * @throws Error naming a report that is unreadable, or whose body failed or is missing or holds no
 *   time (see {@link mediansOf}).
 * @throws The filesystem error from listing `dir`.
 */
function keptReadings(dir: string): VariantReading[] {
  const accepted = new Set(roundsIn(dir, REPORT_FILE));
  const reports = readdirSync(dir)
    .flatMap((entry) => {
      const [, roundText, runtime, file] = REPORT_FILE.exec(entry) ?? [];
      const round = Number(roundText);
      if (!accepted.has(round) || runtime === undefined || !isRuntime(runtime) || !isFile(file)) {
        return [];
      }
      const name = processName(round, runtime, file);
      return [{ round, runtime, file, medians: mediansOf(name, join(dir, entry), { status: 0 }) }];
    })
    .toSorted((left, right) => {
      const byRuntime = RUNTIMES.indexOf(left.runtime) - RUNTIMES.indexOf(right.runtime);
      if (byRuntime !== 0) return byRuntime;
      const byFile = FILES.indexOf(left.file) - FILES.indexOf(right.file);
      return byFile === 0 ? left.round - right.round : byFile;
    });
  return BODIES.flatMap((body, index) =>
    reports.map(({ round, runtime, file, medians }) => ({
      body,
      runtime,
      variant: file,
      round,
      reading: valueAt(medians, index),
    })),
  );
}

/** Compares the waiting file with the plain one in every cell, at the joint level over them all. */
function comparisonsOf(cells: readonly Cell[]): Comparison[] {
  const level = 1 - ALPHA / cells.length;
  return cells.map((cell) => {
    const logRatios = pairedLogRatios(
      cell.variants.get("waiting") ?? [],
      cell.variants.get("plain") ?? [],
    );
    return { cell, logRatios, level, interval: intervalAt(logRatios, cells.length) };
  });
}

function estimatesTable(comparisons: readonly Comparison[]): string[] {
  const rows = comparisons.map(({ cell, logRatios, level, interval }) => {
    const read = logRatios.length > 0;
    const slower = logRatios.filter((logRatio) => logRatio > 0).length;
    return [
      cell.body,
      cell.runtime,
      read ? percent(hodgesLehmann(logRatios)) : NOT_AVAILABLE,
      ...(interval === undefined ? [NOT_AVAILABLE, NOT_AVAILABLE] : interval.map(percent)),
      percentOf(level, 1),
      read ? pText(signedRankP(logRatios)) : NOT_AVAILABLE,
      `${String(slower)} of ${String(logRatios.length)}`,
    ];
  });
  return [
    `# estimates: waiting over plain, ratio over the paired rounds, interval at the joint level`,
    ...aligned(["body", "runtime", "ratio", "low", "high", "level", "p", "slower"], rows),
  ];
}

function roundsTable(comparisons: readonly Comparison[]): string[] {
  const rows = comparisons.map(({ cell, logRatios, interval }) => {
    const halfWidth = interval === undefined ? undefined : halfWidthOf(interval);
    return [
      cell.body,
      cell.runtime,
      String(logRatios.length),
      percentOf(MARGIN, 2),
      halfWidth === undefined ? NOT_AVAILABLE : percentOf(halfWidth, 2),
      halfWidth === undefined
        ? NOT_AVAILABLE
        : String(roundsForMargin(logRatios.length, halfWidth)),
    ];
  });
  return [
    `# rounds each comparison needs for its interval to fit the ${percentOf(MARGIN, 0)} margin`,
    ...aligned(["body", "runtime", "rounds", "margin", "half-width", "needed"], rows),
  ];
}

/**
 * Prints each table of what a directory keeps.
 *
 * @param dir - The directory `--out` kept the reports in.
 * @param header - The header kept in `dir`.
 * @returns Each table's printer by name; one prints no line when it has none.
 * @throws The error {@link keptReadings} throws.
 */
function tablesOf(dir: string, header: string): Record<TableName, () => string[]> {
  const readings = keptReadings(dir);
  const cells = cellsOf(readings);
  const comparisons = comparisonsOf(cells);
  return {
    processes: () => processesTable(cells),
    estimates: () => estimatesTable(comparisons),
    rounds: () => roundsTable(comparisons),
    rejected: () => rejectedTable(new Set(readings.map(({ round }) => round)), triesOf(header)),
  };
}

/**
 * Runs one process of the comparison with the built repset command, on the driver's own Node,
 * without blocking the event loop, so a signal that stops the series is heard while it runs.
 *
 * @param awaitProcess - The process to run.
 * @returns How the process ended, once it ends.
 * @throws Error naming the round, runtime and file when the command cannot start.
 */
export async function runBuiltRepset(awaitProcess: AwaitProcess): Promise<RunEnd> {
  const { round, runtime, file, reportPath } = awaitProcess;
  const child = spawn(
    process.execPath,
    [
      CLI,
      BENCH_FILES[file],
      "--runtime",
      runtime,
      "--node-import",
      TS_LOADER,
      "--output",
      reportPath,
    ],
    { env: repsetEnv(), stdio: ["ignore", "ignore", "inherit"] },
  );
  try {
    await once(child, "close");
  } catch (error) {
    throw new Error(`${processName(round, runtime, file)} cannot start: ${thrownMessage(error)}`, {
      cause: error,
    });
  }
  return { status: child.exitCode, signal: child.signalCode };
}

/**
 * The comparison as a measuring script of rounds.
 *
 * @param runProcess - Runs each process.
 * @returns The script.
 */
function awaitScript(runProcess: RunProcess): RoundScript<Measurement, TableName> {
  return {
    program: PROGRAM,
    usage: USAGE,
    defaultRounds: DEFAULT_ROUNDS,
    options: ["runtime"],
    measurementOf,
    tables: TABLES,
    filesOf: ({ runtimes }, round) =>
      runtimes.flatMap((runtime) =>
        inRoundOrder(FILES, round).map((file) => reportFile(round, runtime, file)),
      ),
    filePattern: REPORT_FILE,
    headerLines: ({ runtimes }) => [
      `# runtimes ${runtimes.join(",")}: bodies ${BODIES.join(", ")}`,
      ...FILES.map((file) => `# ${file} ${BENCH_FILES[file]}`),
    ],
    measure: (measurement, dir, round) => measureRound(measurement, dir, round, runProcess),
    tablesOf,
  };
}

/**
 * Runs the comparison the arguments ask for, or reads a kept one, and prints its tables (see the
 * module comment).
 *
 * @param args - The command's arguments.
 * @param input - Runs each process, reads the load, names the repository, and where the lines,
 *   the progress and the error go.
 * @returns 0 once printed; 2 on bad arguments, a directory it may not use, an unreadable kept
 *   report or header, a kept report whose body failed, a wait that ran out, tries spent short of
 *   the rounds asked or a failed process, each named on the error output, after the usage line when
 *   the arguments are not valid.
 * @throws The filesystem error from creating the temporary directory or removing it.
 */
export function runTopLevelAwait(args: readonly string[], input: AwaitInput): Promise<0 | 2> {
  return runRounds(awaitScript(input.runProcess), args, input);
}

if (import.meta.main) {
  process.exitCode = await runTopLevelAwait(process.argv.slice(2), {
    runProcess: runBuiltRepset,
    output: CONSOLE_OUTPUT,
    progress: CONSOLE_OUTPUT.error,
  });
}
