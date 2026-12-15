/**
 * Runs a measuring script's rounds into a directory, or reads a directory it kept, and prints the
 * header and the tables: what the scripts that measure in rounds share, `count.ts` and
 * `judge-cost.ts` beside this file, `measure-empty-body-ratio.ts`, `timing-loop-variants.ts` and
 * `top-level-await.ts` under `timing/`, and `memory-pass-variants.ts` under `memory/`. Their module
 * comments describe the options every such script takes and the rules its rounds follow; a script
 * that takes `--load` runs its rounds beside busy workers as `run.ts` does. The header line of a try
 * during which a signal stopped the series ends in `, stopped`, so the tables do not count it as a
 * try rejected for its end load.
 */
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { property, thrownMessage } from "../../../src/utils.js";
import {
  END_LOAD,
  loadText,
  QUIET_LOAD,
  type QuietClock,
  type RunOutcome,
  type RunTarget,
  type SeriesContext,
  type SeriesLayout,
  type SeriesPlan,
  startArgsOf,
  startOf,
  SYSTEM_CLOCK,
  waitEnded,
} from "./accepted-runs.js";
import { buildLine, machineLine } from "./build-state.js";
import { type LoadInput, runUnderLoad, startWorkers } from "./busy-workers.js";
import { checkQuietOptions, type CONSOLE_OUTPUT, countOption, tableOption } from "./command.js";
import { triesOf } from "./count-tables.js";

/** The header's file name in the directory that keeps the rounds. */
const HEADER_FILE = "header.txt";

/** The options a resumed start need not repeat: where the files go, and what is printed. */
const START_ONLY_OPTIONS: ReadonlySet<string> = new Set(["--out", "--table"]);

/** The options every measuring script of rounds takes. */
const ROUND_OPTIONS = {
  rounds: { type: "string" },
  out: { type: "string" },
  "wait-quiet": { type: "boolean" },
  resume: { type: "boolean" },
  from: { type: "string" },
  table: { type: "string" },
} as const;

/** The options of {@link ROUND_OPTIONS} that pick what to measure, which `--from` refuses. */
const MEASURE_OPTIONS = ["rounds", "out", "wait-quiet", "resume"] as const;

/** What a measuring script of rounds measures, and how it keeps and prints its rounds. */
export interface RoundScript<Measurement, Table extends string> {
  /** The script's file name, which starts every error line. */
  readonly program: string;
  /** The usage lines, printed after the error when the arguments are not valid. */
  readonly usage: string;
  /** How many accepted rounds `--rounds` asks for when it is absent. */
  readonly defaultRounds: string;
  /** The script's own options, each taking a value, which pick what to measure. */
  readonly options: readonly string[];
  /**
   * Reads what to measure from the script's own options.
   *
   * @param valueOf - The value given to an option, `undefined` when it is absent.
   * @returns What to measure.
   * @throws Error naming the option whose value is bad.
   */
  readonly measurementOf: (valueOf: (option: string) => string | undefined) => Measurement;
  /** The tables `--table` may name, in the order they print. */
  readonly tables: readonly Table[];
  /**
   * Names the files one round keeps in the directory.
   *
   * @param measurement - What the round measures.
   * @param round - The round's number, from 1.
   * @returns The names, in the order the round writes them.
   */
  readonly filesOf: (measurement: Measurement, round: number) => readonly string[];
  /**
   * The names of the files a round keeps: the round in the first capture group. A script whose
   * rounds measure at a value (see {@link valueReportFile}) captures that value in the second, which
   * only {@link valuesIn} reads. A file whose name does not match is not a round's.
   */
  readonly filePattern: RegExp;
  /** The lines the script adds to the header after the machine, build and judging lines. */
  readonly headerLines: (measurement: Measurement) => readonly string[];
  /**
   * Measures one try of a round.
   *
   * @param measurement - What to measure.
   * @param dir - The directory the round's files go in.
   * @param round - The round's number, from 1.
   * @throws Error naming what failed.
   */
  readonly measure: (measurement: Measurement, dir: string, round: number) => Promise<void> | void;
  /**
   * Builds the tables' printers over what a directory keeps.
   *
   * @param dir - The directory the rounds kept their files in.
   * @param header - The header kept in `dir`.
   * @returns Each table's printer by name; one prints no line when it has none.
   * @throws Error naming the kept file it cannot read.
   */
  readonly tablesOf: (dir: string, header: string) => Record<Table, () => string[]>;
  /** Whether the script takes `--load`, the busy workers its rounds run beside, as `run.ts` does. */
  readonly takesLoad?: boolean;
  /**
   * Lists what failed in the rounds a directory keeps, which turns a measuring run's status to 2
   * once printed; `--from` names the failures and still returns 0, since a kept set may hold them.
   *
   * @param dir - The directory the rounds kept their files in.
   * @returns One line per failure; none when nothing failed.
   * @throws Error naming the kept file it cannot read.
   */
  readonly failuresOf?: (dir: string) => readonly string[];
  /**
   * Drops from a directory what no accepted round keeps, once a start of the series has ended
   * however it ended.
   *
   * @param dir - The directory the rounds kept their files in.
   * @throws The filesystem error from reading or writing the directory.
   */
  readonly settle?: (dir: string) => void;
}

/**
 * Where a measuring script of rounds prints, reads the load, finds the repository, starts its busy
 * workers (`run.ts`'s by default) and hears a signal to stop them.
 */
export interface RoundsInput extends Partial<LoadInput> {
  readonly output: typeof CONSOLE_OUTPUT;
  /** Where the rounds' progress goes; nowhere by default. */
  readonly progress?: (text: string) => void;
  /** Where the load and the time come from, and how the quiet wait polls; the system's by default. */
  readonly clock?: QuietClock;
  /** The repository whose commit, working tree and build the header names; `.` by default. */
  readonly root?: string;
}

/** How the rounds of a measurement run and where they are kept. */
interface Rounds {
  readonly rounds: number;
  /** How many busy workers run beside every round; 0 for none. */
  readonly load: number;
  /** The directory that keeps each round's files, if any. */
  readonly out: string | undefined;
  readonly waitQuiet: boolean;
  readonly resume: boolean;
  /** The arguments without `--out`, `--table` and their values or `--resume`. */
  readonly startArgs: readonly string[];
}

/** What the arguments ask for: rounds to measure, or a directory a past run kept. */
type Source<Measurement> =
  | { readonly kind: "measure"; readonly measurement: Measurement; readonly rounds: Rounds }
  | { readonly kind: "from"; readonly dir: string };

/** What the arguments ask for, and the one table to print, or every table when `undefined`. */
interface Asked<Measurement, Table extends string> {
  readonly source: Source<Measurement>;
  readonly table: Table | undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads how the rounds run and where they are kept.
 *
 * @param valueOf - The value of each option, `undefined` when absent.
 * @param defaultRounds - The rounds asked when `--rounds` is absent.
 * @param args - The command's arguments, which a resumed start must repeat.
 * @returns The rounds.
 * @throws Error naming the option when `--resume` comes without `--out`, `--load` above 0 with
 *   `--wait-quiet`, or `--rounds` or `--load` is not a whole number of 1, or of 0 for `--load`, or
 *   more.
 */
function roundsOf(
  valueOf: (option: string) => unknown,
  defaultRounds: string,
  args: readonly string[],
): Rounds {
  const waitQuiet = valueOf("wait-quiet") === true;
  const resume = valueOf("resume") === true;
  const out = stringOf(valueOf("out"));
  if (resume && out === undefined) throw new Error("--resume needs --out");
  const rounds = countOption("--rounds", stringOf(valueOf("rounds")) ?? defaultRounds);
  const load = countOption("--load", stringOf(valueOf("load")) ?? "0", 0);
  checkQuietOptions(waitQuiet, load);
  const startArgs = startArgsOf(args, START_ONLY_OPTIONS, true);
  return { rounds, load, out, waitQuiet, resume, startArgs };
}

/**
 * Reads what the arguments ask of `script`.
 *
 * @param script - The script, whose options, measurement and tables are read.
 * @param args - The command's arguments.
 * @returns The source to print from and the one table to print, or every table when `undefined`.
 * @throws TypeError From `parseArgs` on an unknown option, a positional argument, or an option
 *   without its value.
 * @throws Error naming the option when `--table` names no table or `--from` comes with an option
 *   that picks what to measure, the error the script's `measurementOf` throws, or the error
 *   {@link roundsOf} throws.
 */
function parsed<Measurement, Table extends string>(
  script: RoundScript<Measurement, Table>,
  args: readonly string[],
): Asked<Measurement, Table> {
  const loadOption = script.takesLoad === true ? ["load"] : [];
  const own = Object.fromEntries(
    [...script.options, ...loadOption].map((name) => [name, { type: "string" as const }]),
  );
  const { values } = parseArgs({ args: [...args], options: { ...own, ...ROUND_OPTIONS } });
  const valueOf = (option: string): unknown => property(values, option);
  const tableText = stringOf(values.table);
  const table = tableText === undefined ? undefined : tableOption(tableText, script.tables);
  const from = stringOf(values.from);
  if (from === undefined) {
    const measurement = script.measurementOf((option) => stringOf(valueOf(option)));
    const rounds = roundsOf(valueOf, script.defaultRounds, args);
    return { source: { kind: "measure", measurement, rounds }, table };
  }
  const given = [...MEASURE_OPTIONS, ...loadOption, ...script.options].filter(
    (name) => name in values,
  );
  if (given.length > 0) throw new Error(`--from takes no --${given.join(", --")}`);
  return { source: { kind: "from", dir: from }, table };
}

/**
 * Names the file a round keeps for one value it measured at: `round-NN-<kind>-<value>.json`.
 *
 * @param round - The round.
 * @param kind - What the value is, `count` or `repetitions`.
 * @param value - The value the round measured at.
 * @returns The file name, which a script's `filePattern` reads back.
 */
export function valueReportFile(round: number, kind: string, value: number): string {
  return `${roundName(round)}-${kind}-${String(value)}.json`;
}

/** The name every file of round `round` starts with: `round-NN`. */
export function roundName(round: number): string {
  return `round-${String(round).padStart(2, "0")}`;
}

/** The matches of `pattern` among the names in `dir`. */
function matchesIn(dir: string, pattern: RegExp): RegExpExecArray[] {
  return readdirSync(dir).flatMap((name) => {
    const match = pattern.exec(name);
    return match === null ? [] : [match];
  });
}

/**
 * Lists the rounds `dir` holds a file of.
 *
 * @param dir - The directory that keeps the rounds.
 * @param pattern - The names of a round's files (see {@link RoundScript.filePattern}).
 * @returns The rounds, ascending.
 * @throws The filesystem error from listing `dir`.
 */
export function roundsIn(dir: string, pattern: RegExp): number[] {
  const rounds = matchesIn(dir, pattern).map((match) => Number(match[1]));
  return [...new Set(rounds)].toSorted((left, right) => left - right);
}

/**
 * Lists the values the files in `dir` were measured at.
 *
 * @param dir - The directory that keeps the rounds.
 * @param pattern - The names of a round's files (see {@link RoundScript.filePattern}).
 * @returns Each value once, in the order the directory lists the files.
 * @throws The filesystem error from listing `dir`.
 */
export function valuesIn(dir: string, pattern: RegExp): number[] {
  return [...new Set(matchesIn(dir, pattern).map((match) => Number(match[2])))];
}

/** The path of kept report `name` in `dir`: its `.gz` when the set was prepared for publishing. */
export function keptReportPath(dir: string, name: string): string {
  const compressed = join(dir, `${name}.gz`);
  return existsSync(compressed) ? compressed : join(dir, name);
}

/** The script's name without its extension, which names its series and its temporary directory. */
function seriesNameOf(script: { readonly program: string }): string {
  return basename(script.program, ".ts");
}

/**
 * Reads the loads of one try of a round from a header.
 *
 * @param header - The header's text.
 * @param round - The round.
 * @param attempt - The try.
 * @returns The try's start and end load as `<start>/<end>`, each `absent` when the header does not
 *   name the try.
 */
function loadsOf(header: string, round: number, attempt: number): string {
  const tried = triesOf(header).findLast(
    (entry) => entry.round === round && entry.attempt === attempt,
  );
  return tried === undefined ? "absent/absent" : `${tried.startLoad}/${tried.endLoad}`;
}

/**
 * Lays out the rounds of a measurement in `dir`: each round keeps the files the script names, and
 * the header is the set's header.
 *
 * @param script - The script, which names each round's files.
 * @param measurement - What the rounds measure.
 * @param dir - The directory that keeps the rounds.
 * @returns The layout.
 */
function layoutOf<Measurement, Table extends string>(
  script: RoundScript<Measurement, Table>,
  measurement: Measurement,
  dir: string,
): SeriesLayout {
  return {
    unit: "round",
    series: seriesNameOf(script),
    setHeader: HEADER_FILE,
    wrapsArguments: true,
    nameOf: (round) => `round ${String(round)}`,
    filesOf: (round) => script.filesOf(measurement, round),
    keptIn: () => ({
      accepted: roundsIn(dir, script.filePattern).filter((round) =>
        script.filesOf(measurement, round).every((file) => existsSync(join(dir, file))),
      ),
      failed: [],
      unreadable: [],
    }),
    usedIn: () => (existsSync(dir) ? readdirSync(dir) : []),
    loadsOf: (round, attempt) =>
      loadsOf(readFileSync(join(dir, HEADER_FILE), "utf8"), round, attempt),
  };
}

/** Says how the rounds are judged by their load, as a header line. */
function judgingLine(rounds: Rounds): string {
  if (!rounds.waitQuiet) return "# rounds: no quiet wait, none rejected for its end load";
  return (
    `# rounds: wait for a one-minute load under ${QUIET_LOAD.toFixed(2)}, ` +
    `rejected when ending at ${END_LOAD.toFixed(2)} or above`
  );
}

/**
 * Names one try of a round as a header line, which `triesOf` reads back unless the try was stopped.
 *
 * @param target - The round, its try and how its quiet wait ended.
 * @param loads - The one-minute load at the try's start and end.
 * @param stopped - Whether a signal stopped the series during the try, which the line then ends in.
 * @returns The line, ending in a line break.
 */
function tryLine(
  target: RunTarget,
  loads: { readonly start: number; readonly end: number },
  stopped: boolean,
): string {
  return (
    `# round ${String(target.index)}, try ${String(target.attempt)}: ${waitEnded(target)}, ` +
    `start load ${loadText(loads.start)}, end load ${loadText(loads.end)}${stopped ? ", stopped" : ""}\n`
  );
}

/**
 * Runs the rounds of a measurement until `dir` holds the rounds asked, beside the busy workers
 * `--load` asks for, adding a line per try to the header, then lets the script settle `dir`.
 *
 * @param script - The script, which measures each round.
 * @param source - What to measure and how its rounds run.
 * @param dir - The directory that keeps the rounds and the header.
 * @param input - Reads the load, names the repository, starts the busy workers and prints.
 * @returns 0 once the directory holds the rounds asked; 2 after printing why it does not, the
 *   error the script's `measure` throws included.
 * @throws Error naming the directory it may not use.
 * @throws The filesystem error from reading or writing the directory, or the error the script's
 *   `settle` throws.
 */
async function measuredInto<Measurement, Table extends string>(
  script: RoundScript<Measurement, Table>,
  source: { readonly measurement: Measurement; readonly rounds: Rounds },
  dir: string,
  input: RoundsInput,
): Promise<0 | 2> {
  const { measurement, rounds } = source;
  const root = input.root ?? ".";
  const clock = input.clock ?? SYSTEM_CLOCK;
  const series: SeriesPlan = {
    out: dir,
    runs: rounds.rounds,
    waitQuiet: rounds.waitQuiet,
    keepGoing: false,
    resume: rounds.resume,
    startArgs: rounds.startArgs,
    layout: layoutOf(script, measurement, dir),
  };
  const start = startOf(series, root);
  const headerPath = join(dir, HEADER_FILE);
  const loadLines =
    script.takesLoad === true ? [`# load: ${String(rounds.load)} busy workers`] : [];
  const header = [machineLine(), buildLine(root), judgingLine(rounds), ...loadLines];
  appendFileSync(headerPath, `${[...header, ...script.headerLines(measurement)].join("\n")}\n`);
  const measureIn =
    (context: SeriesContext) =>
    async (target: RunTarget): Promise<RunOutcome> => {
      const startLoad = context.loadBeforeWorkers ?? clock.load();
      await script.measure(measurement, dir, target.index);
      const endLoad = clock.load();
      const loads = { start: startLoad, end: endLoad };
      appendFileSync(headerPath, tryLine(target, loads, context.stopped()));
      return { ended: { status: 0 }, endLoad };
    };
  const workOf = (context: SeriesContext) => ({
    program: script.program,
    command: series.layout.series,
    measure: measureIn(context),
    print: input.progress ?? (() => undefined),
    printError: input.output.error,
  });
  try {
    return await runUnderLoad(
      { series, start, load: rounds.load, workOf },
      { clock, root },
      { startWorkers: input.startWorkers ?? startWorkers, ...signalsOf(input) },
    );
  } finally {
    script.settle?.(dir);
  }
}

/** The signal source `input` names, as an optional field; none when it names none. */
function signalsOf(input: RoundsInput): Pick<LoadInput, "signals"> {
  return input.signals === undefined ? {} : { signals: input.signals };
}

/**
 * Measures the rounds `source` asks for into `dir` when it asks for any, then prints what `dir`
 * keeps: the one table asked for alone, or the header, a blank line, then every table.
 *
 * @param script - The script, which measures each round and prints the tables.
 * @param asked - What to measure, or a directory a past run kept, and the one table to print alone,
 *   or every table that has a line, a blank line between two, after the header when `undefined`.
 * @param dir - The directory that keeps the rounds.
 * @param input - Reads the load, names the repository and prints.
 * @returns The lines, and what failed in the rounds `dir` keeps; `undefined` when the rounds were
 *   not all measured, after printing why.
 * @throws The error {@link measuredInto}, a table's printer or the script's `failuresOf` throws.
 * @throws The filesystem error from reading the header.
 */
async function printedLines<Measurement, Table extends string>(
  script: RoundScript<Measurement, Table>,
  asked: Asked<Measurement, Table>,
  dir: string,
  input: RoundsInput,
): Promise<Printed | undefined> {
  const { source, table } = asked;
  if (source.kind === "measure" && (await measuredInto(script, source, dir, input)) !== 0) {
    return undefined;
  }
  const header = readFileSync(join(dir, HEADER_FILE), "utf8");
  const tables = script.tablesOf(dir, header);
  const failures = script.failuresOf?.(dir) ?? [];
  if (table !== undefined) return { lines: tables[table](), failures };
  const printed = script.tables
    .map((name) => tables[name]())
    .filter((part) => part.length > 0)
    .flatMap((part, at) => (at > 0 ? [""].concat(part) : part));
  return { lines: [...header.trimEnd().split("\n"), "", ...printed], failures };
}

/** What a run prints, and what failed in the rounds it printed. */
interface Printed {
  readonly lines: readonly string[];
  readonly failures: readonly string[];
}

/**
 * Picks the directory the rounds are kept in or read from.
 *
 * @param script - The script, whose name starts a temporary directory's.
 * @param source - What the arguments ask for.
 * @returns The directory `--from` or `--out` names; a new temporary one when `--out` is absent.
 * @throws The filesystem error from creating the temporary directory.
 */
function directoryOf<Measurement, Table extends string>(
  script: RoundScript<Measurement, Table>,
  source: Source<Measurement>,
): string {
  if (source.kind === "from") return source.dir;
  return source.rounds.out ?? mkdtempSync(join(tmpdir(), `${seriesNameOf(script)}-`));
}

/**
 * Runs the rounds the arguments ask of `script`, or reads a directory a past run kept, and prints
 * the table `--table` names alone, or else the header, a blank line, then every table.
 *
 * @param script - The script to run.
 * @param args - The command's arguments.
 * @param input - Reads the load, names the repository, and where the lines, the progress and the
 *   error go.
 * @returns 0 once printed; 2 on bad arguments, a directory it may not use, an unreadable kept file
 *   or header, a wait that ran out, tries spent short of the rounds asked or a failed round, each
 *   named on the error output, after the usage lines when the arguments are not valid; 2 once
 *   printed when the rounds just measured hold a failure the script's `failuresOf` lists, naming
 *   each. With `--from`, those failures are named and it still returns 0.
 * @throws The filesystem error from creating the temporary directory or removing it.
 */
export async function runRounds<Measurement, Table extends string>(
  script: RoundScript<Measurement, Table>,
  args: readonly string[],
  input: RoundsInput,
): Promise<0 | 2> {
  let asked: Asked<Measurement, Table>;
  try {
    asked = parsed(script, args);
  } catch (error) {
    input.output.error(`${script.program}: ${thrownMessage(error)}\n${script.usage}`);
    return 2;
  }
  const { source } = asked;
  const temporary = source.kind === "measure" && source.rounds.out === undefined;
  const dir = directoryOf(script, source);
  let printed: Printed | undefined;
  try {
    printed = await printedLines(script, asked, dir, input);
  } catch (error) {
    input.output.error(`${script.program}: ${thrownMessage(error)}`);
    return 2;
  } finally {
    if (temporary) rmSync(dir, { recursive: true, force: true });
  }
  if (printed === undefined) return 2;
  for (const line of printed.lines) input.output.line(line);
  const { failures } = printed;
  if (failures.length === 0) return 0;
  input.output.error(
    `${script.program}: ${String(failures.length)} failed:\n${failures.map((line) => `  ${line}`).join("\n")}`,
  );
  return source.kind === "from" ? 0 : 2;
}
