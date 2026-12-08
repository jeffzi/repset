/**
 * Measures how the calls per sample move one body's reading, which backs contests record 9 and
 * timing record 4: runs one case of `count.bench.ts` at two or more counts fixed through
 * `REPSET_CALLS_PER_SAMPLE`, one process per count and round, and prints three tables.
 *
 *   node --import tsx scripts/design/contests/count.ts [--counts <a>,<b>,...] [--rounds <n>]
 *     [--runtime <node|bun>] [--case <name>] [--wait-quiet [--allow-loaded]] [--out <dir> [--resume]]
 *     [--table <name>]
 *   node --import tsx scripts/design/contests/count.ts --from <dir> [--table <name>]
 *
 * `--counts` names two or more different counts (default 2,4); `--rounds` sets how many accepted
 * rounds the comparison holds (default 12). Each round runs every count once, the counts ascending
 * but starting one count further each round, so a drift across the series lands on every count
 * alike. `--runtime` picks the runtime (default node); `--case` picks `setup-per-call` (the
 * default), `shared-state-50ns` or `shared-state-1us`.
 *
 * Rounds follow the rules of a `run.ts` series, the round as the unit. `--wait-quiet` waits before
 * every round until the one-minute load reads under 2.0 or 20 minutes pass; a round whose wait runs
 * out does not start, and a round that ends with the load at 3.0 or more, the quiet load and its
 * own, is rejected: its reports
 * move to `<dir>/rejected/round-NN-count-C-tryT.json`, and the round runs again, with the same
 * counts in the same order, after a new wait. A round rejected on its third try is lost and a
 * further round takes its place, within three tries per round asked. `--allow-loaded`, given with
 * `--wait-quiet` only, starts a round whose wait ran out and rejects no round. `--resume` continues
 * an `--out` directory after its last accepted round, when the commit and the arguments are those
 * of the first start, the tree is clean and `dist/` is current; without it, an `--out` that holds
 * any file is refused.
 *
 * The header, kept as `header.txt` in `--out` and printed before the tables, names each start's
 * time, commit with its tree and build marks, and arguments, the machine, the runtime versions, how
 * rounds are judged, and, for each try of a round, how its quiet wait ended and its start and end
 * one-minute load. No line of it or of a table is longer than 100 characters.
 *
 * The tables, in order:
 *
 * - `counts`: for each count, the processes that ran at it, their median per call, the standard
 *   deviation of their log medians, how many distinct medians they read, and the median over its
 *   processes of count × median ÷ the report's clock step: the clock steps a sample spans.
 * - `ratios`: for each count but the largest, the Hodges–Lehmann estimate of its per-round log
 *   ratio over the largest count, its exact signed-rank interval at 1 − 0.05 / k for k such
 *   comparisons, the level, and the exact signed-rank p.
 * - `rounds`: for each comparison, the rounds run, the 1 % margin, the half-width its interval
 *   reached, and the fewest rounds at which that half-width, scaled by √(rounds run ÷ rounds), fits
 *   the margin.
 * - `rejected`: each try rejected for its end load, and each round lost, with each try's start and
 *   end load; printed only when a round was rejected.
 *
 * `--table` prints one of them alone, without the header. `--out` keeps each process's report as
 * `round-NN-count-C.json`; `--from` prints the same header and tables from such a directory
 * without measuring.
 *
 * Run it from the repository root, after a build: it runs `dist/cli.js`, one process at a time. It
 * exits 0 once printed, and 2 on bad arguments, a directory it may not use, an unreadable kept
 * report or header, a wait that ran out, tries spent short of the rounds asked, or at the first
 * process that fails, naming it.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { RUNTIMES, type Runtime } from "../../../src/measure/runtime.js";
import { quotedList } from "../../../src/utils.js";
import {
  CLI,
  repsetEnv,
  repsetReading,
  type RunEnd,
  throwSpawnError,
  TS_LOADER,
} from "../../check-timing-accuracy.js";
import { CONSOLE_OUTPUT, countOption } from "./command.js";
import {
  type KeptComparison,
  type Reading,
  TABLES,
  type TableName,
  tablesOf,
  triesOf,
} from "./count-tables.js";
import {
  type RoundScript,
  roundFile,
  roundsIn,
  runRounds,
  type RoundsInput,
  valuesIn,
} from "./round-series.js";

const PROGRAM = "count.ts";

const USAGE = [
  `usage: ${PROGRAM} [--counts <a>,<b>,...] [--rounds <n>] [--runtime <node|bun>] [--case <name>]`,
  "         [--wait-quiet [--allow-loaded]] [--out <dir> [--resume]] [--table <name>]",
  `       ${PROGRAM} --from <dir> [--table <name>]`,
].join("\n");

const BENCH_FILE = join("scripts", "design", "contests", "count.bench.ts");

/** The cases of `count.bench.ts`, the first the default. */
const CASES = ["setup-per-call", "shared-state-50ns", "shared-state-1us"] as const;

const CASE_NAMES: ReadonlySet<string> = new Set(CASES);

const RUNTIME_NAMES: ReadonlySet<string> = new Set(RUNTIMES);

/**
 * A kept report's file name (see `roundFile`): its round, then its count; `.json.gz` once the set
 * is prepared for publishing.
 */
const REPORT_FILE = /^round-(\d+)-count-(\d+)\.json(?:\.gz)?$/u;

/** One process of the comparison: its round, its count, what it runs, and where its report goes. */
export interface CountProcess {
  readonly round: number;
  readonly count: number;
  readonly runtime: Runtime;
  readonly caseName: string;
  readonly reportPath: string;
}

/**
 * Runs one process of the comparison, which writes its report to the process's `reportPath`.
 *
 * @param countProcess - The process to run.
 * @returns How the process ended, at once or once it ends.
 * @throws Error naming the process when it cannot start.
 */
type RunProcess = (countProcess: CountProcess) => RunEnd | Promise<RunEnd>;

/** What {@link runCount} runs and where it prints. */
interface CountInput extends RoundsInput {
  readonly runProcess: RunProcess;
}

interface Measurement {
  /** Ascending. */
  readonly counts: readonly number[];
  readonly runtime: Runtime;
  readonly caseName: string;
}

function isRuntime(name: string): name is Runtime {
  return RUNTIME_NAMES.has(name);
}

function reportFile(round: number, count: number): string {
  return roundFile(round, "count", count);
}

function processName(round: number, count: number): string {
  return `round ${String(round)}, count ${String(count)}`;
}

/**
 * Reads the comparison to measure from its options, each at its default when absent.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @returns The comparison.
 * @throws Error naming the option when `--counts` does not hold two or more different whole
 *   numbers of 1 or more, or `--runtime` or `--case` names none known.
 */
function measurementOf(valueOf: (option: string) => string | undefined): Measurement {
  const countsText = valueOf("counts") ?? "2,4";
  const counts = countsText.split(",").map((text) => countOption("--counts", text));
  if (counts.length < 2 || new Set(counts).size !== counts.length) {
    throw new Error(`--counts needs two or more different counts, got ${countsText}`);
  }
  const runtime = valueOf("runtime") ?? "node";
  if (!isRuntime(runtime)) {
    throw new Error(`--runtime needs ${quotedList(RUNTIMES, "or")}, got ${runtime}`);
  }
  const caseName = valueOf("case") ?? CASES[0];
  if (!CASE_NAMES.has(caseName)) {
    throw new Error(`--case needs ${quotedList(CASES, "or")}, got ${caseName}`);
  }
  return { counts: counts.toSorted((left, right) => left - right), runtime, caseName };
}

/**
 * Turns one process's report into its reading, refusing one the comparison cannot trust.
 *
 * @param round - The process's round.
 * @param count - The count the process fixed.
 * @param reportPath - The report the process wrote.
 * @param end - How the process ended.
 * @returns The reading.
 * @throws Error naming the round and count when the process did not exit 0, its report is missing,
 *   unreadable or not a timed report of one result, or it ran another count.
 */
function readingOf(round: number, count: number, reportPath: string, end: RunEnd): Reading {
  const name = processName(round, count);
  const reading = repsetReading(name, end, reportPath, (_result, sampling) => {
    if (sampling.callsPerSample !== count) {
      throw new Error(`${name}: ran ${String(sampling.callsPerSample)} calls per sample`);
    }
  });
  return {
    round,
    count,
    median: reading.median,
    clockSteps: (count * reading.median) / reading.timerResolutionNs,
  };
}

/** The counts in round `round`'s order: ascending, starting one count further each round. */
function roundOrder(counts: readonly number[], round: number): number[] {
  const start = (round - 1) % counts.length;
  return [...counts.slice(start), ...counts.slice(0, start)];
}

/**
 * Runs one try of a round, one process per count in the round's order, checking each as it ends.
 *
 * @param measurement - The comparison.
 * @param dir - The directory that keeps the reports.
 * @param round - The round.
 * @param runProcess - Runs each process.
 * @throws Error naming the round and count, at the first process that fails (see
 *   {@link readingOf}), or from `runProcess`.
 */
async function measureRound(
  measurement: Measurement,
  dir: string,
  round: number,
  runProcess: RunProcess,
): Promise<void> {
  const { runtime, caseName } = measurement;
  for (const count of roundOrder(measurement.counts, round)) {
    const reportPath = join(dir, reportFile(round, count));
    const end = await runProcess({ round, count, runtime, caseName, reportPath });
    readingOf(round, count, reportPath, end);
  }
}

/** The path of kept report `name` in `dir`: its `.gz` when the set was prepared for publishing. */
function keptReportPath(dir: string, name: string): string {
  const compressed = join(dir, `${name}.gz`);
  return existsSync(compressed) ? compressed : join(dir, name);
}

/**
 * Reads what a directory keeps: every accepted round's report at every count, and every try its
 * header names.
 *
 * @param dir - The directory `--out` kept them in.
 * @param header - The header kept in `dir`.
 * @returns Every accepted process's reading, and every try the header names.
 * @throws Error naming `dir` when it holds reports of fewer than two counts.
 * @throws Error naming the report of a round and count that is missing or unreadable (see
 *   {@link readingOf}).
 * @throws The filesystem error from listing `dir`.
 */
function keptComparison(dir: string, header: string): KeptComparison {
  const counts = valuesIn(dir, REPORT_FILE);
  if (counts.length < 2) throw new Error(`${dir} holds reports of fewer than two counts`);
  const readings = roundsIn(dir, REPORT_FILE).flatMap((round) =>
    counts.map((count) =>
      readingOf(round, count, keptReportPath(dir, reportFile(round, count)), { status: 0 }),
    ),
  );
  return { readings, tries: triesOf(header) };
}

/**
 * Runs one process of the comparison with the built repset command, on the driver's own Node.
 *
 * @param countProcess - The process to run.
 * @returns How the process ended.
 * @throws Error naming the round and count when the command cannot start.
 */
function runBuiltRepset(countProcess: CountProcess): RunEnd {
  const { round, count, runtime, caseName, reportPath } = countProcess;
  const run = spawnSync(
    process.execPath,
    [
      CLI,
      BENCH_FILE,
      "--runtime",
      runtime,
      "--filter",
      `^${caseName}$`,
      "--node-import",
      TS_LOADER,
      "--output",
      reportPath,
    ],
    { env: repsetEnv(count), stdio: ["ignore", "ignore", "inherit"] },
  );
  throwSpawnError(processName(round, count), run.error);
  return run;
}

/**
 * The comparison as a measuring script of rounds.
 *
 * @param runProcess - Runs each process.
 * @returns The script.
 */
function countScript(runProcess: RunProcess): RoundScript<Measurement, TableName> {
  return {
    program: PROGRAM,
    usage: USAGE,
    defaultRounds: "12",
    options: ["counts", "runtime", "case"],
    measurementOf,
    tables: TABLES,
    filesOf: (measurement, round) =>
      roundOrder(measurement.counts, round).map((count) => reportFile(round, count)),
    filePattern: REPORT_FILE,
    headerLines: () => [],
    measure: (measurement, dir, round) => measureRound(measurement, dir, round, runProcess),
    tablesOf: (dir, header) => tablesOf(keptComparison(dir, header)),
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
 *   report or header, a wait that ran out, tries spent short of the rounds asked or a failed
 *   process, each named on the error output, after the usage line when the arguments are not
 *   valid.
 * @throws The filesystem error from creating the temporary directory or removing it.
 */
export function runCount(args: readonly string[], input: CountInput): Promise<0 | 2> {
  return runRounds(countScript(input.runProcess), args, input);
}

if (import.meta.main) {
  process.exitCode = await runCount(process.argv.slice(2), {
    runProcess: runBuiltRepset,
    output: CONSOLE_OUTPUT,
    progress: CONSOLE_OUTPUT.error,
  });
}
