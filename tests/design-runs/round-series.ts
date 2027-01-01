/** Fakes for tests of the design scripts that measure in rounds and keep a header. */
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import type { RunEnd } from "../../scripts/command-run.js";
import type { QuietClock } from "../../scripts/design/contests/accepted-runs.js";
import { isRecord, property } from "../../src/utils.js";
import { temporaryDir } from "../temporary-dir.js";
import { fakeClock } from "./design-series.js";

/** A one-minute load under the quiet threshold. */
export const QUIET = 0.5;

/** The machine a fake script runs on: its clock and load, its project root, and what each process does to the load. */
export interface Machine {
  clock?: QuietClock;
  root?: string;
  afterProcess?: () => void;
}

/** The lines of the header a script keeps in `out`, its one `.txt` file. */
export function headerLines(out: string): string[] {
  const names = readdirSync(out).filter((name) => name.endsWith(".txt"));
  const [name] = names;
  if (names.length !== 1 || name === undefined) {
    throw new Error(`expected one header in ${out}, found [${names.join(", ")}]`);
  }
  return readFileSync(join(out, name), "utf8").trimEnd().split("\n");
}

/** The printed `lines` after the header kept in `out`. */
export function afterHeader(lines: readonly string[], out: string): string[] {
  return lines.slice(headerLines(out).length);
}

/** The tables in `lines`, each the run of lines between blank lines. */
export function tablesIn(lines: readonly string[]): string[][] {
  const tables: string[][] = [];
  let table: string[] = [];
  for (const line of [...lines, ""]) {
    if (line.trim() !== "") {
      table.push(line);
    } else if (table.length > 0) {
      tables.push(table);
      table = [];
    }
  }
  return tables;
}

/** A fake machine: its clock, the sleeps it was asked for, and the hook each process calls. */
export interface FakeMachine {
  readonly sleeps: number[];
  readonly clock: QuietClock;
  readonly afterProcess: () => void;
}

/** A machine whose load reads 0.5 at first and after any sleep, and once a process of a round's try runs, that try's end load from `endLoads`, the last one forever. */
export function fakeMachine(endLoads: readonly number[], countsPerRound: number): FakeMachine {
  let load = QUIET;
  let now = 0;
  let processes = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      load: () => load,
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
        load = QUIET;
        await Promise.resolve();
      },
    },
    afterProcess: () => {
      const tryIndex = Math.floor(processes / countsPerRound);
      processes += 1;
      load = endLoads[Math.min(tryIndex, endLoads.length - 1)] ?? QUIET;
    },
  };
}

/** The relative paths of every file under `dir`. */
export function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((path) =>
    statSync(join(dir, path)).isFile(),
  );
}

/** Replaces each file directly in `dir` whose name `pattern` matches with its `.gz`, as a published set holds it. */
export function compressMatching(dir: string, pattern: RegExp): void {
  for (const name of readdirSync(dir).filter((entry) => pattern.test(entry))) {
    writeFileSync(join(dir, `${name}.gz`), gzipSync(readFileSync(join(dir, name))));
    rmSync(join(dir, name));
  }
}

/** What a round script's run takes from the test: its clock, its project root, and its printers. */
export interface RunInput {
  clock: QuietClock;
  root?: string;
  output: { line: (text: string) => void; error: (text: string) => void };
}

/** Runs a round script through `run` on `machine`, quiet by default, returning its status and the lines it printed and the errors. */
export async function capturedRun(
  machine: Machine,
  run: (input: RunInput) => Promise<number>,
): Promise<{ status: number; lines: string[]; errors: string[] }> {
  const lines: string[] = [];
  const errors: string[] = [];
  const status = await run({
    clock: machine.clock ?? fakeClock([QUIET]),
    ...(machine.root === undefined ? {} : { root: machine.root }),
    output: {
      line: (text: string) => lines.push(...text.split("\n")),
      error: (text: string) => errors.push(text),
    },
  });
  return { status, lines, errors };
}

/** What a script that starts processes also takes from the test: how to run one. */
interface ProcessInput<Process> extends RunInput {
  runProcess: (process: Process) => { status: number; signal: null };
}

/** Runs a round script through `run` on `machine`, where `end` writes what each process leaves and gives its exit status; returns its status, its lines and errors, and the processes it ran. */
export async function processRun<Process>(
  machine: Machine,
  end: (process: Process, call: number) => number,
  run: (input: ProcessInput<Process>) => Promise<number>,
): Promise<{ status: number; lines: string[]; errors: string[]; processes: Process[] }> {
  const processes: Process[] = [];
  const runProcess = (process: Process) => {
    processes.push(process);
    machine.afterProcess?.();
    return { status: end(process, processes.length), signal: null };
  };
  const captured = await capturedRun(machine, (input) => run({ runProcess, ...input }));
  return { ...captured, processes };
}

/** Whether one of `errors`, read without the usage text after its message, names each of `words`. */
export function errorNames(errors: readonly string[], ...words: readonly string[]): boolean {
  return errors.some((text) => {
    const message = text.split("\nusage: ")[0] ?? "";
    return words.every((word) => message.includes(word));
  });
}

/** How a fake process ends: its exit status and what it wrote to its reading path, if anything. */
export interface Ending {
  status: number;
  written?: object;
}

/** What the process numbered `call` from 1 over a run does. */
export type Behavior<Process> = (process: Process, call: number) => Ending;

/** A behavior whose third process exits 1 after its body threw `banana`, the rest as `measured` says. */
export function thirdThrows<Process>(measured: Behavior<Process>): Behavior<Process> {
  return (process, call) =>
    call === 3 ? { status: 1, written: { error: "RangeError: banana" } } : measured(process, call);
}

/** The ending of a process whose body threw an error naming a file under `root` and its reading path. */
export function pathsError(
  root: string,
  { readingPath }: { readonly readingPath: string },
): Ending {
  const bench = join(root, "scripts", "design", "banana.bench.ts");
  return { status: 1, written: { error: `RangeError: ${bench}:3:9 wrote ${readingPath}` } };
}

/** How many errors the lines kept in `out` hold, and those that name `out` or `root`. */
export function errorsWithPaths(
  out: string,
  root: string,
): { readonly errors: number; readonly absolute: readonly string[] } {
  const errors = keptLinesIn(out)
    .map((line) => property(line, "error"))
    .filter((error) => typeof error === "string");
  return {
    errors: errors.length,
    absolute: errors.filter((error) => error.includes(out) || error.includes(root)),
  };
}

/** An `end` for {@link processRun} that writes what `behavior` says to the process's reading path. */
export function writingEnd<Process extends { readingPath: string }>(
  behavior: (process: Process, call: number) => Ending,
): (process: Process, call: number) => number {
  return (process, call) => {
    const ending = behavior(process, call);
    if (ending.written !== undefined) {
      writeFileSync(process.readingPath, JSON.stringify(ending.written));
    }
    return ending.status;
  };
}

/** The process numbered `call` from 1 over the run. */
export function processAt<Process>(processes: readonly Process[], call: number): Process {
  const process = processes[call - 1];
  if (process === undefined) throw new Error(`expected a process numbered ${call}`);
  return process;
}

/** The processes of `round`. */
export function processesOf<Process extends { round: number }>(
  processes: readonly Process[],
  round: number,
): Process[] {
  return processes.filter((process) => process.round === round);
}

/** Runs `run` on a fresh reading path in a temporary directory named from `prefix`; returns how it ended and the reading it wrote, parsed. */
export async function builtReading(
  prefix: string,
  run: (readingPath: string) => Promise<RunEnd>,
): Promise<{ end: RunEnd; written: unknown }> {
  const readingPath = join(temporaryDir(prefix), "reading.json");
  const end = await run(readingPath);
  const written: unknown = JSON.parse(readFileSync(readingPath, "utf8"));
  return { end, written };
}

/** Rewrites the first line kept in `file` with `change`'s keys set on it. */
export function rewriteFirstKeptLine(
  file: string,
  change: Readonly<Record<string, unknown>>,
): void {
  const [first = "", ...rest] = readFileSync(file, "utf8").split("\n");
  const kept: unknown = JSON.parse(first);
  if (!isRecord(kept)) throw new Error(`${file}'s first line is not an object`);
  writeFileSync(file, [JSON.stringify({ ...kept, ...change }), ...rest].join("\n"));
}

/** Every line kept in the `.jsonl` files directly under `dir`, each parsed. */
export function keptLinesIn(dir: string): unknown[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => readFileSync(join(dir, name), "utf8").trimEnd().split("\n"))
    .map((line): unknown => JSON.parse(line));
}

/** The line kept in `dir` whose `keys` match `process`'s. */
export function keptLineOf<Process>(
  dir: string,
  process: Process,
  keys: readonly (keyof Process & string)[],
): unknown {
  return keptLinesIn(dir).find((line) => keys.every((key) => property(line, key) === process[key]));
}

/** Runs `run` into a fresh `--out` on a machine whose rounds of `perRound` processes end at `endLoads`, on `root` when given; returns its result, the `--out` and the sleeps. */
export async function loadedRun<Run>(
  {
    endLoads,
    perRound,
    prefix,
    root,
  }: { endLoads: readonly number[]; perRound: number; prefix: string; root?: string },
  run: (out: string, machine: Machine) => Promise<Run>,
): Promise<Run & { out: string; sleeps: number[] }> {
  const machine = fakeMachine(endLoads, perRound);
  const out = temporaryDir(prefix);
  const result = await run(out, {
    clock: machine.clock,
    afterProcess: machine.afterProcess,
    ...(root === undefined ? {} : { root }),
  });
  return { ...result, out, sleeps: machine.sleeps };
}
