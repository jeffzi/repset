/**
 * What the probes that take one reading per fresh process share: reading `--runtime`, `--rounds`
 * and a list option of distinct entries, ordering a round's variants, starting a child on a runtime
 * with repset's child flags, reading what a child wrote to its reading file, and keeping one JSON
 * line per process in `<name>.jsonl` files, each accepted round marked by its `round-NN.json`, then
 * reading those lines back. A line whose round keeps no marker moves to `rejected/`, and no kept
 * line names an absolute path.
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
import { join, sep } from "node:path";

import { childRuntimeFlags, findRuntime, type FoundRuntime } from "../../../src/children.js";
import { RUNTIMES, type Runtime } from "../../../src/measure/runtime.js";
import { DEFAULT_TIMEOUT, isRuntime } from "../../../src/options.js";
import { property, quotedList } from "../../../src/utils.js";
import { howRunEnded, type RunEnd, TS_LOADER } from "../../timing-checks/accuracy.js";
import { REJECTED_DIR } from "../contests/accepted-runs.js";
import { countOption } from "../contests/command.js";
import { roundName, roundsIn } from "../contests/round-series.js";

/** An accepted round's marker file: its round. */
export const ROUND_FILE = /^round-(\d+)\.json$/u;

/** Where a process writes its reading in the directory, removed once the reading is kept. */
export const READING_FILE = "reading.json";

/** A file of kept lines, by its extension: rejected rounds' lines leave every file that matches. */
const LINES_FILE = /\.jsonl$/u;

/** The `--rounds` text a series uses when the option is absent. */
export const DEFAULT_ROUNDS = "12";

/** The most rounds a series takes. */
export const MOST_ROUNDS = 100;

/** The repository and the directory, each absolute, whose paths an error loses. */
export interface Places {
  readonly root: string;
  readonly dir: string;
}

/** The marker file of an accepted round. */
export function roundMarkerFile(round: number): string {
  return `${roundName(round)}.json`;
}

/** The items in round `round`'s order: as given in an odd round, reversed in an even one. */
export function inRoundOrder<Item>(items: readonly Item[], round: number): readonly Item[] {
  return round % 2 === 1 ? items : items.toReversed();
}

/**
 * Reads the runtimes `--runtime` lists.
 *
 * @param text - The option's value, runtimes separated by commas.
 * @returns The runtimes, in the order given.
 * @throws Error naming `--runtime` when it names a runtime twice or one not known.
 */
export function runtimesOf(text: string): Runtime[] {
  const names = text.split(",");
  const unknown = names.filter((name) => !isRuntime(name));
  if (unknown.length > 0) {
    throw new Error(`--runtime needs ${quotedList(RUNTIMES, "or")}, got ${unknown.join(", ")}`);
  }
  if (new Set(names).size !== names.length) throw new Error(`--runtime names one twice: ${text}`);
  return names.filter((name) => isRuntime(name));
}

/**
 * Reads a list of option values that each match one pattern.
 *
 * @param option - The option's name, without its dashes.
 * @param text - The option's value, entries separated by commas.
 * @param pattern - What each entry matches.
 * @param needs - What the entries are, as the error says it.
 * @returns The entries, in the order given.
 * @throws Error naming the option when an entry does not match `pattern` or one comes twice.
 */
export function distinctListOf(
  option: string,
  text: string,
  pattern: RegExp,
  needs: string,
): string[] {
  const entries = text.split(",");
  if (!entries.every((entry) => pattern.test(entry))) {
    throw new Error(`--${option} needs ${needs}, got ${text}`);
  }
  if (new Set(entries).size !== entries.length) {
    throw new Error(`--${option} names one twice: ${text}`);
  }
  return entries;
}

/**
 * Checks the rounds `--rounds` asks for.
 *
 * @param text - The value of `--rounds`, `undefined` when absent.
 * @throws Error naming `--rounds` when it is not a whole number from 1 to {@link MOST_ROUNDS}.
 */
export function checkRounds(text: string | undefined): void {
  const rounds = countOption("--rounds", text ?? DEFAULT_ROUNDS);
  if (rounds > MOST_ROUNDS) {
    throw new Error(`--rounds takes at most ${String(MOST_ROUNDS)}, got ${String(rounds)}`);
  }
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
export function writtenAt(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Whether a process exited 0 on its own. */
export function exitedCleanly(end: RunEnd): boolean {
  return end.status === 0 && (end.signal ?? null) === null;
}

/**
 * Names why a process left no reading.
 *
 * @param written - What it wrote to its reading file, parsed.
 * @param end - How it ended.
 * @param places - The repository and the directory, each absolute, cut out of the error.
 * @returns The error it wrote, else how it ended.
 */
export function errorOf(written: unknown, end: RunEnd, places: Places): string {
  const error = property(written, "error");
  if (typeof error === "string") return relativeIn(error, places);
  return exitedCleanly(end)
    ? "the process exited 0 without a reading"
    : howRunEnded("the process", end);
}

/**
 * Parses a kept line without throwing, so a line that is not JSON reaches its caller to be named.
 *
 * @param text - The line.
 * @returns The parsed value, or `undefined` when `text` is not JSON.
 */
function parsedLine(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Reads one kept line: what it names, then what its pass read or the error it holds.
 *
 * @param text - The line.
 * @param identityOf - Reads what the parsed line names, `undefined` when it does not name its file.
 * @param outcomeOf - Reads what the parsed line holds, given what it names, `undefined` when it
 *   holds neither a reading nor an error alone.
 * @returns The line, or `undefined` when it is not JSON or either reader returns `undefined`.
 */
export function parsedKeptLine<Identity extends object, Outcome extends object>(
  text: string,
  identityOf: (value: unknown) => Identity | undefined,
  outcomeOf: (value: unknown, identity: Identity) => Outcome | undefined,
): (Identity & Outcome) | undefined {
  const value = parsedLine(text);
  const identity = identityOf(value);
  if (identity === undefined) return undefined;
  const outcome = outcomeOf(value, identity);
  return outcome === undefined ? undefined : { ...identity, ...outcome };
}

/**
 * Reads the error of a kept line that holds an error alone.
 *
 * @param value - The parsed line.
 * @param fields - The outcome fields a failed line holds as `null`.
 * @returns The error, or `undefined` when it is not a string or a field in `fields` is not `null`.
 */
export function failureIn(value: unknown, fields: readonly string[]): string | undefined {
  const error = property(value, "error");
  const alone = fields.every((field) => property(value, field) === null);
  return typeof error === "string" && alone ? error : undefined;
}

/** The lines of the kept file at `path`, without its blank ones. */
export function nonEmptyLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

/**
 * Reads the kept lines of the rounds `dir` keeps as accepted, by their marker files; a line whose
 * round keeps no marker is left out.
 *
 * @param dir - The directory `--out` kept them in.
 * @param pattern - The names of the kept files.
 * @param lineFrom - Reads one line of the kept file it is in, by its name; `undefined` when the
 *   line is not a kept line.
 * @param fileName - The kept files' names, as the error that `dir` keeps none prints them.
 * @returns The lines, file by file in the directory's order.
 * @throws Error naming `dir` when it keeps no file, or naming the file and line that is not a kept
 *   line.
 * @throws The filesystem error from reading `dir` or a kept file.
 */
export function keptLinesIn<Line>(
  dir: string,
  pattern: RegExp,
  lineFrom: (text: string, name: string) => Line | undefined,
  fileName: string,
): Line[] {
  const names = readdirSync(dir).filter((name) => pattern.test(name));
  if (names.length === 0) throw new Error(`${dir} keeps no ${fileName} file`);
  const accepted = acceptedRounds(dir);
  return names.flatMap((name) =>
    nonEmptyLines(join(dir, name)).flatMap((text, at) => {
      const line = lineFrom(text, name);
      if (line === undefined) throw new Error(`${name}, line ${String(at + 1)}: not a kept line`);
      return accepted.has(Number(property(parsedLine(text), "round"))) ? [line] : [];
    }),
  );
}

/**
 * Runs one process and keeps its line: clears the reading file, runs the process, turns what it
 * left into its kept line, clears the reading file again, and appends the line to `keptPath`.
 *
 * @param process - The process, with the path it writes its reading to.
 * @param runProcess - Runs the process.
 * @param lineOf - Turns the process and how it ended into its kept line.
 * @param keptPath - The file the line goes to.
 * @throws Error from `runProcess` when the process cannot start.
 * @throws The filesystem error from clearing the reading or appending the line.
 */
export async function keepProcess<Process extends { readonly readingPath: string }>(
  process: Process,
  runProcess: (process: Process) => RunEnd | Promise<RunEnd>,
  lineOf: (process: Process, end: RunEnd) => object,
  keptPath: string,
): Promise<void> {
  rmSync(process.readingPath, { force: true });
  const end = await runProcess(process);
  const line = lineOf(process, end);
  rmSync(process.readingPath, { force: true });
  appendFileSync(keptPath, `${JSON.stringify(line)}\n`);
}

/**
 * Names each failed process among the kept lines.
 *
 * @param lines - Every kept line of a series.
 * @param nameOf - Names the process a line keeps.
 * @returns One `<process name>: <error>` per line that holds an error, in round order; lines of one
 *   round stay in the order given.
 */
export function failuresIn<Line extends { readonly round: number; readonly error: string | null }>(
  lines: readonly Line[],
  nameOf: (line: Line) => string,
): string[] {
  return lines
    .filter(({ error }) => error !== null)
    .toSorted((left, right) => left.round - right.round)
    .map((line) => `${nameOf(line)}: ${String(line.error)}`);
}

/** The rounds `dir` keeps as accepted, by their marker files. */
export function acceptedRounds(dir: string): Set<number> {
  return new Set(roundsIn(dir, ROUND_FILE));
}

/**
 * Marks a round as accepted, once every one of its processes kept its line.
 *
 * @param dir - The directory that keeps the lines.
 * @param round - The round.
 * @param processes - How many processes the round ran.
 * @throws The filesystem error from writing the marker.
 */
export function markRound(dir: string, round: number, processes: number): void {
  writeFileSync(join(dir, roundMarkerFile(round)), `${JSON.stringify({ round, processes })}\n`);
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
export function setAsideUnaccepted(dir: string): void {
  if (!existsSync(dir)) return;
  const accepted = acceptedRounds(dir);
  for (const name of readdirSync(dir).filter((file) => LINES_FILE.test(file))) {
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
 * Runs a child on a runtime without blocking the event loop, so a signal that stops the series is
 * heard while it runs.
 *
 * @param runtime - The runtime the child runs on.
 * @param args - The script it runs, then its arguments.
 * @param name - The process's name, which an error that it cannot start carries.
 * @returns How the child ended, once it ends.
 * @throws Error naming the process when it cannot start, and the error the runtime lookup throws
 *   when it cannot resolve `runtime`, for every child of that runtime.
 */
type RunChild = (runtime: Runtime, args: readonly string[], name: string) => Promise<RunEnd>;

/**
 * A series' child runner: it starts each child on the executable `find` resolves for its runtime,
 * as repset's own children start, with the flags they start with and `tsx` as the module a Node
 * child imports first. Each runtime is looked up once, at its first child, and every later child of
 * that runtime starts on the same executable.
 *
 * @param find - Resolves a runtime to the executable its children start on, with the probe timeout
 *   a repset run gets by default.
 * @returns The runner.
 */
export function childRunner(find: typeof findRuntime = findRuntime): RunChild {
  const lookups = new Map<Runtime, Promise<FoundRuntime>>();
  return async (runtime, args, name) => {
    let lookup = lookups.get(runtime);
    if (lookup === undefined) {
      lookup = find(runtime, { timeout: DEFAULT_TIMEOUT });
      lookups.set(runtime, lookup);
    }
    const { executable } = await lookup;
    return spawnedChild(executable, [...childRuntimeFlags(runtime, TS_LOADER), ...args], name);
  };
}

/**
 * Runs `executable` as a child that ignores its input and output and writes its errors to this
 * process's, without blocking the event loop, so a signal that stops the series is heard while it
 * runs.
 *
 * @param executable - The program the child runs.
 * @param args - The program's arguments.
 * @param name - The process's name, which an error that it cannot start carries.
 * @param env - The child's environment.
 * @returns How the child ended, once it ends.
 * @throws Error naming the process when it cannot start.
 */
export function spawnedChild(
  executable: string,
  args: readonly string[],
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RunEnd> {
  const child = spawn(executable, args, { env, stdio: ["ignore", "ignore", "inherit"] });
  return new Promise((resolveEnd, reject) => {
    child.once("error", (error) => {
      reject(new Error(`${name} cannot start: ${error.message}`, { cause: error }));
    });
    child.once("close", (status, signal) => {
      resolveEnd({ status, signal });
    });
  });
}
