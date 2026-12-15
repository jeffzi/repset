/**
 * Runs a series until it holds the units it asks for (the runs of `run.ts`, the rounds of
 * `count.ts`), accepting each by the one-minute load it ended at, and keeps the set's files: each
 * accepted unit's files, the tries set aside under `rejected/`, and the set's header with a start
 * record per start of the series. The module comments of `run.ts` and `count.ts` describe the rules
 * a series follows.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { loadavg } from "node:os";
import { join, parse, type ParsedPath } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { howRunEnded, type RunEnd } from "../../timing-checks/repset-run.js";
import { type Build, buildMarks, buildOf } from "./build-state.js";
import { MARKDOWN_WIDTH } from "./command.js";

/** The numbers of the units an output directory keeps, as `--resume` counts them. */
export interface KeptUnits {
  readonly accepted: readonly number[];
  readonly failed: readonly number[];
  /** Why each kept unit whose end cannot be read is neither, naming the unit. */
  readonly unreadable: readonly string[];
}

/** How a series names its units and keeps their files in its output directory. */
export interface SeriesLayout {
  /** What one unit is called in the series' messages, `run` or `round`. */
  readonly unit: string;
  /** The series' name, which a refused `--resume` names. */
  readonly series: string;
  /** The set header's file name in the output directory. */
  readonly setHeader: string;
  /**
   * Whether each start record gives the arguments, joined by spaces, lines of their own under
   * {@link MARKDOWN_WIDTH} characters, rather than as JSON at the end of its first line.
   */
  readonly wrapsArguments: boolean;
  /** Names unit `index` in the series' messages. */
  readonly nameOf: (index: number) => string;
  /** The file names unit `index` keeps in the output directory; every try that ends writes the first. */
  readonly filesOf: (index: number) => readonly string[];
  /** Reads what the output directory keeps, for `--resume`, which any unreadable unit refuses. */
  readonly keptIn: () => KeptUnits;
  /** The files in the output directory that a start without `--resume` refuses. */
  readonly usedIn: () => string[];
  /** The start and end load of unit `index`'s try `attempt`, rejected, as `<start>/<end>`. */
  readonly loadsOf: (index: number, attempt: number) => string;
}

/** What a series asks for, as far as running and accepting its units goes. */
export interface SeriesPlan {
  readonly out: string;
  /** How many accepted units the series holds. */
  readonly runs: number;
  readonly waitQuiet: boolean;
  readonly keepGoing: boolean;
  readonly resume: boolean;
  /** The arguments without `--out` and its value or `--resume`, which a resumed start must repeat. */
  readonly startArgs: readonly string[];
  readonly layout: SeriesLayout;
}

/**
 * The arguments a resumed start must repeat: `args` without `--resume`, and without each option
 * `startOnly` names together with its value.
 *
 * @param args - The command's arguments.
 * @param startOnly - The options a resumed start need not repeat, each followed by its value.
 * @param inlineValues - Whether the command also reads an option's value from `--option=value`,
 *   which is then dropped too when `startOnly` names the option.
 * @returns The kept arguments, in order.
 */
export function startArgsOf(
  args: readonly string[],
  startOnly: ReadonlySet<string>,
  inlineValues: boolean,
): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    const inline = inlineValues && startOnly.has(arg.split("=")[0] ?? arg);
    if (startOnly.has(arg)) index++;
    else if (!inline && arg !== "--resume") kept.push(arg);
  }
  return kept;
}

/** The one-minute load under which the machine counts as quiet before a unit starts. */
export const QUIET_LOAD = 2;

/**
 * The one-minute load a unit adds while it runs: the measuring process keeps one thread busy.
 * The end load includes it, so a unit is held to the quiet load with this on top.
 */
const MEASUREMENT_LOAD = 1;

/** The one-minute load under which a unit must end to be kept: the quiet load and the unit's own. */
export const END_LOAD = QUIET_LOAD + MEASUREMENT_LOAD;

/** Lifts a load's hundredths past the binary error of `load * 100`, so 2.3 floors to 2.30, not 2.29. */
const HUNDREDTHS_ERROR = 1e-9;

/**
 * Prints a one-minute load to two places, rounded down, so a load under a threshold never prints
 * at it.
 */
export function loadText(load: number): string {
  return (Math.floor(load * 100 + HUNDREDTHS_ERROR) / 100).toFixed(2);
}

/** How many times a unit is measured before it is lost; a series gets this many tries per unit asked. */
export const TRIES_PER_RUN = 3;

/** The subdirectory of `--out` that keeps each rejected try's files. */
export const REJECTED_DIR = "rejected";

/** The start of the first line of a start record's wrapped arguments. */
const ARGUMENTS_LABEL = "# arguments:";

/** The start of each further line of a start record's wrapped arguments. */
const ARGUMENTS_CONTINUED = "#  ";

const QUIET_WAIT_MS = 20 * 60 * 1000;

const LOAD_POLL_MS = 30 * 1000;

/** The path of the set's header, which holds a start record per start of the series. */
function setHeaderPath(series: SeriesPlan): string {
  return join(series.out, series.layout.setHeader);
}

/**
 * Names the file every try of unit `index` writes, whose copies under `rejected/` count its
 * set-aside tries.
 *
 * @param series - The series the unit belongs to.
 * @param index - The unit's number.
 * @returns The first of the unit's files, split into its name and extension.
 * @throws Error naming the unit when its layout keeps no file for it.
 */
function markerOf(series: SeriesPlan, index: number): ParsedPath {
  const [file] = series.layout.filesOf(index);
  if (file === undefined) throw new Error(`${series.layout.nameOf(index)} keeps no file`);
  return parse(file);
}

/**
 * Lists the copies of a unit's marker file in the rejected directory set aside for `why`.
 *
 * @param series - The series, whose output directory is read.
 * @param index - The unit's number.
 * @param why - What the copies are named for: `try` for a rejected try, or why it was set aside.
 * @returns The copies' file names, `<name>-<why>N<ext>`, sorted; none when nothing was set aside.
 * @throws The error {@link markerOf} throws when the unit's layout keeps no file for it.
 * @throws The filesystem error from reading a directory that exists.
 */
function keptAside(series: SeriesPlan, index: number, why: string): string[] {
  const dir = join(series.out, REJECTED_DIR);
  if (!existsSync(dir)) return [];
  const { name, ext } = markerOf(series, index);
  const prefix = `${name}-${why}`;
  return readdirSync(dir)
    .filter((file) => {
      const rest = file.slice(prefix.length);
      return (
        file.startsWith(prefix) &&
        rest.endsWith(ext) &&
        /^\d+$/u.test(rest.slice(0, rest.length - ext.length))
      );
    })
    .toSorted();
}

/** Counts the rejected tries of unit `index`, kept as `rejected/<name>-tryN<ext>`. */
function rejectedTriesOf(series: SeriesPlan, index: number): number {
  return keptAside(series, index, "try").length;
}

/** The one-minute load average. */
function currentLoad(): number {
  return loadavg()[0] ?? 0;
}

/** What {@link waitForQuiet} reads the load and the time from, and how it waits. */
export interface QuietClock {
  readonly load: () => number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<unknown>;
}

export const SYSTEM_CLOCK: QuietClock = { load: currentLoad, now: Date.now, sleep };

/** How a quiet wait ended: the last load it read, and whether that load was under {@link QUIET_LOAD}. */
interface QuietWait {
  readonly quiet: boolean;
  readonly load: number;
}

/**
 * Waits until the one-minute load reads under {@link QUIET_LOAD} or {@link QUIET_WAIT_MS} pass.
 *
 * @param print - Where the wait is announced.
 * @param clock - Where the load and the time come from, and how a poll waits.
 * @returns How the wait ended.
 */
async function waitForQuiet(
  print: (text: string) => void,
  clock: QuietClock = SYSTEM_CLOCK,
): Promise<QuietWait> {
  const deadline = clock.now() + QUIET_WAIT_MS;
  let load = clock.load();
  while (load >= QUIET_LOAD && clock.now() < deadline) {
    print(`waiting for a quiet machine: one-minute load ${loadText(load)}`);
    await clock.sleep(LOAD_POLL_MS);
    load = clock.load();
  }
  return { quiet: load < QUIET_LOAD, load };
}

/** Says at what load the quiet wait before a try ended, `no wait` when the series did not wait. */
export function waitEnded({ quietLoad }: RunTarget): string {
  return quietLoad === undefined ? "no wait" : `quiet at ${loadText(quietLoad)}`;
}

/** What every unit of a series shares: how it reads the load and the repository its header names. */
export interface SeriesContext {
  readonly clock: QuietClock;
  readonly root: string;
  /** The load read before the busy workers started; `undefined` when none run, so each unit reads its own. */
  readonly loadBeforeWorkers: number | undefined;
  /** Whether a signal has stopped the series, so no further unit may start. */
  readonly stopped: () => boolean;
}

/** Where a start of the series begins: the units it holds already and the number of the next. */
export interface SeriesStart {
  /** How many accepted units the directory holds. */
  readonly accepted: number;
  /** The names of the failed units the directory keeps, each of which fills its place and spent a try. */
  readonly failed: readonly string[];
  readonly next: number;
}

/**
 * Lays `words` out after {@link ARGUMENTS_LABEL}, a space before each, starting a line after
 * {@link ARGUMENTS_CONTINUED} before a word that would take a line past {@link MARKDOWN_WIDTH}.
 *
 * @param words - The arguments.
 * @returns The lines; a word longer than a line has a line of its own.
 */
function wrappedArguments(words: readonly string[]): string[] {
  const lines: string[] = [];
  let line = ARGUMENTS_LABEL;
  for (const word of words) {
    const fresh = line === ARGUMENTS_LABEL || line === ARGUMENTS_CONTINUED;
    if (!fresh && line.length + 1 + word.length > MARKDOWN_WIDTH) {
      lines.push(line);
      line = ARGUMENTS_CONTINUED;
    }
    line += ` ${word}`;
  }
  lines.push(line);
  return lines;
}

/** The arguments as a start record holds them: JSON, or joined by spaces when the layout wraps them. */
function argumentsText(layout: SeriesLayout, args: readonly string[]): string {
  return layout.wrapsArguments ? args.join(" ") : JSON.stringify(args);
}

/**
 * Writes this start's record: its time, the commit with its marks, and the arguments.
 *
 * @param series - The series, whose arguments and layout are read.
 * @param build - The commit and the state of the tree and the build now.
 * @returns The record's lines, each ending in a line break.
 */
function startRecord(series: SeriesPlan, build: Build): string {
  const head = `# start ${new Date().toISOString()}: ${buildMarks(build)}`;
  const lines = series.layout.wrapsArguments
    ? [head, ...wrappedArguments(series.startArgs)]
    : [`${head}, arguments ${JSON.stringify(series.startArgs)}`];
  return `${lines.join("\n")}\n`;
}

/**
 * Reads the commit and the arguments of the first start record in a set's header.
 *
 * @param layout - How the record holds its arguments.
 * @param text - The set's header.
 * @returns The commit and the arguments as {@link argumentsText} gives them; `undefined` when the
 *   header holds no start record.
 */
function firstStartOf(layout: SeriesLayout, text: string): StartRecord | undefined {
  if (!layout.wrapsArguments) {
    const first = /^# start .*?: repset (\S+), .*, arguments (.*)$/mu.exec(text);
    return first === null ? undefined : { commit: first[1] ?? "", args: first[2] ?? "" };
  }
  return firstWrappedStartOf(text);
}

/** The commit and the arguments of a start record a start of a series writes. */
interface StartRecord {
  commit: string;
  args: string;
}

/** The first start record in `text` whose arguments wrap over lines, `undefined` when none. */
function firstWrappedStartOf(text: string): StartRecord | undefined {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.startsWith("# start "));
  const commit = /^# start .*?: repset (\S+),/u.exec(lines[at] ?? "")?.[1];
  const label = lines[at + 1];
  if (commit === undefined || label?.startsWith(ARGUMENTS_LABEL) !== true) return undefined;
  let args = label.slice(ARGUMENTS_LABEL.length);
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith(`${ARGUMENTS_CONTINUED} `)) break;
    args += line.slice(ARGUMENTS_CONTINUED.length);
  }
  return { commit, args: args.trim() };
}

/**
 * Says why `series` may not continue its output directory, by comparing this start with the first
 * start record of the set's header.
 *
 * @param series - The series, whose output directory and arguments are read.
 * @param build - The commit and the state of the tree and the build now.
 * @returns The difference, named; `undefined` when the series may continue.
 * @throws The filesystem error from reading the set's header.
 */
function resumeRefusal(series: SeriesPlan, build: Build): string | undefined {
  const { layout } = series;
  const path = setHeaderPath(series);
  if (!existsSync(path)) return `${series.out} holds no started series ${layout.series}`;
  const first = firstStartOf(layout, readFileSync(path, "utf8"));
  if (first === undefined) return `${path} names no start of the series`;
  const args = argumentsText(layout, series.startArgs);
  if (args !== first.args) {
    return `the arguments are ${args}; the series started with ${first.args}`;
  }
  if (build.commit !== first.commit) {
    return `the commit is ${build.commit}; the series started at ${first.commit}`;
  }
  if (build.tree !== "clean") return `the working tree is ${build.tree}, not clean`;
  if (build.stale) return "dist/ is older than the newest file under src/";
  return undefined;
}

/**
 * Reads where `series` begins in its output directory, refusing a directory it cannot use, and
 * adds this start's record to the set's header.
 *
 * @param series - The series to start.
 * @param root - The repository whose commit and state the start record names.
 * @returns The units the directory holds already and the number of the next.
 * @throws Error naming the directory when it holds files the layout refuses and `--resume` was not
 *   given, or, when it was, naming what differs from the first start or each kept unit whose end
 *   cannot be read.
 * @throws The filesystem error from reading `src/`, `dist/` or the output directory, from creating
 *   the output directory, or from writing the set's header.
 */
export function startOf(series: SeriesPlan, root: string): SeriesStart {
  const build = buildOf(root);
  let start: SeriesStart = { accepted: 0, failed: [], next: 1 };
  if (series.resume) {
    const refusal = resumeRefusal(series, build);
    if (refusal !== undefined) throw new Error(`--resume refused: ${refusal}`);
    const { accepted, failed, unreadable } = series.layout.keptIn();
    if (unreadable.length > 0) throw new Error(`--resume refused: ${unreadable.join("; ")}`);
    start = {
      accepted: accepted.length,
      failed: failed.map((index) => series.layout.nameOf(index)),
      next: Math.max(0, ...accepted, ...failed) + 1,
    };
  } else {
    const existing = series.layout.usedIn();
    if (existing.length > 0) {
      throw new Error(
        `${series.out} already holds ${existing.join(", ")}; give a directory without them, or --resume`,
      );
    }
  }
  mkdirSync(series.out, { recursive: true });
  appendFileSync(setHeaderPath(series), startRecord(series, build));
  return start;
}

/** One try of a unit of a series: its name, number and try, and the load its quiet wait ended at. */
export interface RunTarget {
  readonly name: string;
  readonly index: number;
  /** The try's number, 1 plus the unit's tries rejected so far. */
  readonly attempt: number;
  /** The load the quiet wait before the try ended at; `undefined` when the series did not wait. */
  readonly quietLoad: number | undefined;
}

/** How one try of a unit ended: how its command ended and the one-minute load read after it. */
export interface RunOutcome {
  readonly ended: RunEnd;
  readonly endLoad: number;
  /**
   * Whether the unit, when it did not exit 0, stays in the output directory as a failed unit, which
   * {@link SeriesLayout.keptIn} then lists as failed, so `--resume` counts it in its place; absent,
   * it is set aside under {@link REJECTED_DIR}.
   */
  readonly keepsFailed?: boolean;
}

/** How a series measures each unit, and where it prints. */
export interface SeriesWork {
  /** The command's name, which starts each error line it prints. */
  readonly program: string;
  /** What each unit runs, which a failed unit's line names. */
  readonly command: string;
  /**
   * Runs one try of a unit, writing its files.
   *
   * @param target - The unit's name, number and try, and how its wait ended.
   * @returns How the unit ended and the one-minute load read after it.
   */
  readonly measure: (target: RunTarget) => Promise<RunOutcome>;
  readonly print: (text: string) => void;
  readonly printError: (text: string) => void;
}

/**
 * Moves a unit's files, those that exist, to the rejected directory, each as
 * `<name>-<suffix><ext>`.
 *
 * @param series - The series the unit belongs to.
 * @param index - The unit's number.
 * @param suffix - What each file's name is followed by, such as `try2`.
 * @throws The filesystem error from creating the directory or moving the files.
 */
function moveToRejected(series: SeriesPlan, index: number, suffix: string): void {
  const dir = join(series.out, REJECTED_DIR);
  mkdirSync(dir, { recursive: true });
  for (const file of series.layout.filesOf(index)) {
    const from = join(series.out, file);
    const { name, ext } = parse(file);
    const kept = `${name}-${suffix}${ext}`;
    if (existsSync(from)) renameSync(from, join(dir, kept));
  }
}

/**
 * Moves a rejected try's files to the rejected directory, named with the try, and lists the unit as
 * lost once it has no tries left.
 *
 * @param series - The series the unit belongs to.
 * @param index - The unit's number.
 * @param work - Where the rejection and the loss are printed.
 * @returns Whether the unit is lost.
 * @throws The error {@link markerOf} throws when the unit's layout keeps no file for it.
 * @throws The filesystem error from moving the files or reading the rejected directory, or the error
 *   the layout throws reading a try's loads.
 */
function rejectTry(series: SeriesPlan, index: number, work: SeriesWork): boolean {
  const { layout } = series;
  const name = layout.nameOf(index);
  const attempt = rejectedTriesOf(series, index) + 1;
  moveToRejected(series, index, `try${String(attempt)}`);
  const kept = `${markerOf(series, index).name}-try${String(attempt)}`;
  work.print(`${name}: rejected for its end load, kept as ${REJECTED_DIR}/${kept}`);
  if (attempt < TRIES_PER_RUN) return false;
  const loads = Array.from({ length: attempt }, (_, tried) => layout.loadsOf(index, tried + 1));
  work.printError(
    `${name} lost after ${String(TRIES_PER_RUN)} rejected tries; start/end loads ${loads.join(", ")}`,
  );
  return true;
}

/**
 * Moves the files of a try that is not an accepted unit to the rejected directory, as
 * `<name>-<why>N<ext>`, so that none counts as an accepted unit, nor as a try rejected for
 * its end load, and `--resume` runs it again. `N` counts the unit's tries set aside for `why` from
 * 1, so an earlier one is never overwritten.
 *
 * @param series - The series the unit belongs to.
 * @param index - The unit's number.
 * @param why - Why the try is set aside: a signal stopped the series during it, or it did not exit 0.
 * @returns The name the marker file is kept under in the rejected directory, without an extension.
 * @throws The error {@link markerOf} throws when the unit's layout keeps no file for it.
 * @throws The filesystem error from reading the rejected directory or moving the files.
 */
function setAside(series: SeriesPlan, index: number, why: "stopped" | "failed"): string {
  const suffix = `${why}${String(keptAside(series, index, why).length + 1)}`;
  moveToRejected(series, index, suffix);
  return `${markerOf(series, index).name}-${suffix}`;
}

/**
 * How one try ended for the series: kept, rejected for its end load, failed, set aside because a
 * signal stopped the series during it, or never started.
 */
type TryEnd = "accepted" | "rejected" | "failed" | "stopped" | "not started";

/**
 * Waits for a quiet machine when the series asks, then runs one try of a unit and judges it.
 *
 * @param series - The series the unit belongs to.
 * @param index - The unit's number.
 * @param work - Measures the unit and prints.
 * @param context - The clock every unit shares, and whether a signal stopped the series.
 * @returns How the try ended; a try whose wait ran out does not start, and a try during which a
 *   signal stopped the series is set aside whatever its exit status, as is a try that did not exit
 *   0 unless its outcome keeps it as a failed unit.
 * @throws The error `work.measure` throws, once the try's files are set aside as failed.
 * @throws The error {@link markerOf} throws when the unit's layout keeps no file for it.
 * @throws The filesystem error from reading the rejected directory or setting a stopped or failed
 *   try's files aside.
 */
async function tryRun(
  series: SeriesPlan,
  index: number,
  work: SeriesWork,
  context: SeriesContext,
): Promise<TryEnd> {
  const name = series.layout.nameOf(index);
  const wait = series.waitQuiet ? await waitForQuiet(work.print, context.clock) : undefined;
  if (wait?.quiet === false) {
    work.printError(
      `${work.program}: ${name} did not start: the one-minute load reads ${loadText(wait.load)} after the wait`,
    );
    return "not started";
  }
  work.print(`${name}: running`);
  const attempt = rejectedTriesOf(series, index) + 1;
  const outcome = await measuredOrSetAside(series, work, {
    name,
    index,
    attempt,
    quietLoad: wait?.load,
  });
  return judged(series, index, work, context.stopped() ? undefined : outcome);
}

/**
 * Measures one try of a unit, setting its files aside as failed when measuring throws, so that a
 * file it wrote before the error never counts as an accepted unit.
 *
 * @param series - The series the unit belongs to.
 * @param work - Measures the unit.
 * @param target - The try to measure.
 * @returns How the try ended.
 * @throws The error `work.measure` throws, once the try's files are set aside.
 * @throws The error {@link markerOf} throws when the unit's layout keeps no file for it.
 * @throws The filesystem error from setting the try's files aside.
 */
async function measuredOrSetAside(
  series: SeriesPlan,
  work: SeriesWork,
  target: RunTarget,
): Promise<RunOutcome> {
  try {
    return await work.measure(target);
  } catch (error) {
    setAside(series, target.index, "failed");
    throw error;
  }
}

/**
 * Judges a try that ran, setting it aside when a signal stopped the series during it, or when it
 * did not exit 0 and its outcome does not keep it as a failed unit. With `--wait-quiet`, a try that
 * ends with the load at {@link END_LOAD} or above is rejected, a try kept as a failed unit
 * included.
 *
 * @param series - The series the unit belongs to.
 * @param index - The unit's number.
 * @param work - Names the command and prints.
 * @param outcome - How the try ended; `undefined` when a signal stopped the series during it.
 * @returns How the try ended for the series.
 * @throws The error {@link markerOf} throws when the unit's layout keeps no file for it.
 * @throws The filesystem error from setting a stopped or failed try's files aside.
 */
function judged(
  series: SeriesPlan,
  index: number,
  work: SeriesWork,
  outcome: RunOutcome | undefined,
): TryEnd {
  const name = series.layout.nameOf(index);
  if (outcome === undefined) {
    const kept = setAside(series, index, "stopped");
    work.printError(
      `${name}: not kept, the busy workers were stopped during it; kept as ${REJECTED_DIR}/${kept}`,
    );
    return "stopped";
  }
  const { ended, endLoad } = outcome;
  const endedLoaded = series.waitQuiet && endLoad >= END_LOAD;
  if (ended.status !== 0 && outcome.keepsFailed === true) {
    if (endedLoaded) return "rejected";
    work.printError(`${name} failed: ${howRunEnded(work.command, ended)}; kept in the set`);
    return "failed";
  }
  if (ended.status !== 0) {
    const kept = `${setAside(series, index, "failed")}${markerOf(series, index).ext}`;
    const keptPath = join(series.out, REJECTED_DIR, kept);
    work.printError(`${name} failed: ${howRunEnded(work.command, ended)}; see ${keptPath}`);
    return "failed";
  }
  return endedLoaded ? "rejected" : "accepted";
}

/** Where a series stands: its accepted and failed units, the tries spent, and the unit under way. */
interface Tally {
  accepted: number;
  readonly failed: string[];
  tries: number;
  index: number;
}

/**
 * Counts how the try of the unit under way ended into `tally`, moving to the next unit unless a
 * rejected unit has tries left.
 *
 * @param series - The series the unit belongs to.
 * @param work - Where a rejection and a loss are printed.
 * @param tally - Where the series stands, updated in place.
 * @param ended - How the try ended.
 * @returns Whether the series goes on: not after a try that did not start or was stopped, nor
 *   after a failed unit without `--keep-going`.
 * @throws The error {@link markerOf} throws when the unit's layout keeps no file for it.
 * @throws The filesystem error from moving a rejected try's files or reading the rejected
 *   directory, or the error the layout throws reading a lost unit's loads.
 */
function counted(series: SeriesPlan, work: SeriesWork, tally: Tally, ended: TryEnd): boolean {
  if (ended === "not started" || ended === "stopped") return false;
  if (ended === "failed") {
    if (!series.keepGoing) return false;
    tally.failed.push(series.layout.nameOf(tally.index));
  }
  if (ended === "accepted") tally.accepted++;
  if (ended !== "rejected" || rejectTry(series, tally.index, work)) tally.index++;
  return true;
}

/**
 * Runs `series` until it holds the units it asks for, measuring a rejected unit again up to
 * {@link TRIES_PER_RUN} tries, and stopping at the first unit that does not exit 0 unless
 * `--keep-going` was given, or after the unit in flight once a signal has stopped the series. A
 * failed unit the directory keeps from an earlier start fills its place and has spent one of the
 * tries.
 *
 * @param series - The series to run.
 * @param work - Measures the unit and prints.
 * @param context - The clock every unit shares, and whether a signal stopped the series.
 * @param start - The units the directory holds already and the number of the next.
 * @returns 0 when the series holds its units and every unit exited 0, those of earlier starts
 *   included, 2 otherwise.
 * @throws The error `work.measure` throws.
 * @throws The error {@link markerOf} throws when a unit's layout keeps no file for it.
 * @throws The filesystem error from moving a unit's files or reading the rejected directory, or the
 *   error the layout throws reading a lost unit's loads.
 */
export async function runAll(
  series: SeriesPlan,
  work: SeriesWork,
  context: SeriesContext,
  start: SeriesStart,
): Promise<0 | 2> {
  const { unit } = series.layout;
  const budget = TRIES_PER_RUN * (series.runs - start.accepted);
  const tally: Tally = {
    accepted: start.accepted,
    failed: [...start.failed],
    tries: start.failed.length,
    index: start.next,
  };
  while (tally.accepted + tally.failed.length < series.runs) {
    while (rejectedTriesOf(series, tally.index) >= TRIES_PER_RUN) tally.index++;
    if (tally.tries >= budget) {
      work.printError(
        `${work.program}: ${String(tally.accepted)} of ${String(series.runs)} ${unit}s accepted after ${String(tally.tries)} tries`,
      );
      return 2;
    }
    tally.tries++;
    const ended = await tryRun(series, tally.index, work, context);
    if (context.stopped() || !counted(series, work, tally, ended)) return 2;
  }
  if (tally.failed.length > 0) {
    work.printError(
      `${String(tally.failed.length)} of ${String(series.runs)} ${unit}s failed: ${tally.failed.join(", ")}`,
    );
    return 2;
  }
  work.print(`${String(series.runs)} ${unit}(s) written to ${series.out}`);
  return 0;
}
