// The CPUs a process ran on, read from Linux's `/proc`, and the hooks that let a case of the timing
// accuracy bench file record them around its timed span.
//
// The bench file loads repset only from `dist/`, so this module imports nothing from `src/`.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";

/** The environment variable naming the file a recording case appends its CPU record to. */
export const CPU_FILE_VAR = "DIAGNOSE_CPU_FILE";

/** Index of `processor` (field 39 of a `stat` file) among the fields after the command name. */
const PROCESSOR_INDEX_AFTER_NAME = 36;

/** Whether `error` is the error a read of a missing file throws. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Reads the CPU a process or thread last ran on from its `/proc` `stat` file.
 *
 * The command name sits between the first `(` and the last `)` of the line and may hold spaces and
 * parentheses itself, so the fields are counted from the last `)`.
 *
 * @param path - The `stat` file to read.
 * @param readText - Returns the text of the file at a path; throws an `ENOENT` error when the file
 *   does not exist.
 * @returns The `processor` field, or `null` when the stat file does not exist.
 * @throws Error naming the line read, when it holds too few fields after the command name or its
 *   `processor` field is not a non-negative integer.
 * @throws Whatever `readText` throws other than an `ENOENT` error, unwrapped.
 */
function statCpu(path: string, readText: (path: string) => string): number | null {
  let line: string;
  try {
    line = readText(path).trim();
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const nameEnd = line.lastIndexOf(")");
  const afterName = nameEnd === -1 ? "" : line.slice(nameEnd + 1);
  const processor = afterName.trim().split(/\s+/)[PROCESSOR_INDEX_AFTER_NAME];
  if (processor === undefined || !/^\d+$/.test(processor)) {
    throw new Error(`no processor field in ${path} line '${line}'`);
  }
  return Number(processor);
}

/**
 * Reads the CPU a process last ran on from Linux's `/proc/<pid>/stat`.
 *
 * @param pid - The process to look up.
 * @param readText - Returns the text of the file at a path; throws an `ENOENT` error when the file
 *   does not exist.
 * @returns The `processor` field, or `null` when the stat file does not exist (no `/proc`, or the
 *   process is gone).
 * @throws Error naming the line read, when it holds too few fields after the command name or its
 *   `processor` field is not a non-negative integer.
 * @throws Whatever `readText` throws other than an `ENOENT` error, unwrapped.
 */
export function lastCpu(pid: number, readText: (path: string) => string): number | null {
  return statCpu(`/proc/${pid}/stat`, readText);
}

/**
 * Reads the CPU each thread of this process last ran on, from `/proc/self/task/<thread id>/stat`.
 *
 * @param readText - Returns the text of the file at a path; throws an `ENOENT` error when the file
 *   does not exist.
 * @param listDir - Returns the entry names of the directory at a path; throws an `ENOENT` error
 *   when the directory does not exist.
 * @returns Each thread's `processor` field in listing order, without the threads that ended between
 *   the listing and their stat read; `null` when `/proc/self/task` does not exist.
 * @throws Error naming the line read, when a stat line holds no valid `processor` field.
 * @throws Whatever `readText` or `listDir` throws other than an `ENOENT` error, unwrapped.
 */
export function threadCpus(
  readText: (path: string) => string,
  listDir: (path: string) => readonly string[],
): number[] | null {
  let threadIds: readonly string[];
  try {
    threadIds = listDir("/proc/self/task");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const cpus: number[] = [];
  for (const threadId of threadIds) {
    const cpu = statCpu(`/proc/self/task/${threadId}/stat`, readText);
    if (cpu !== null) cpus.push(cpu);
  }
  return cpus;
}

/** Reads the file at `path` as UTF-8 text. */
export function readUtf8(path: string): string {
  return readFileSync(path, "utf8");
}

/** Lists the entry names of the directory at `path`. */
export function listNames(path: string): string[] {
  return readdirSync(path);
}

/** What {@link cpuRecordHooks} reads and writes: the environment, `/proc` and the record file. */
export interface CpuRecordIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readText: (path: string) => string;
  readonly listDir: (path: string) => readonly string[];
  readonly appendText: (path: string, text: string) => void;
}

const PROCESS_IO: CpuRecordIo = {
  env: process.env,
  readText: readUtf8,
  listDir: listNames,
  appendText: (path, text) => {
    appendFileSync(path, text);
  },
};

/** A case's `setup` and `teardown`, as `bench` takes them. */
export interface CpuRecordHooks<State> {
  readonly setup: () => State;
  readonly teardown?: ((state: State) => void) | undefined;
}

/**
 * Wraps a case's `setup` so the case records the CPUs its process ran on around the timed span.
 *
 * When `DIAGNOSE_CPU_FILE` names a path, `setup` reads the main thread's last CPU after building
 * the state, and `teardown` reads it again with each thread's, then appends one JSON line
 * `{"cpuStart", "cpuEnd", "threadCpus"}` to that file, each `null` where `/proc` does not exist.
 * Otherwise the hooks are `setup` alone, reading and writing nothing.
 *
 * @param setup - The case's own `setup`.
 * @param io - Where the environment, `/proc` and the record file are reached; this process's by
 *   default.
 * @returns The hooks to give `bench`. They throw what `setup`, {@link lastCpu},
 *   {@link threadCpus} or `io.appendText` throws, unwrapped.
 */
export function cpuRecordHooks<State>(
  setup: () => State,
  io: CpuRecordIo = PROCESS_IO,
): CpuRecordHooks<State> {
  const file = io.env[CPU_FILE_VAR];
  if (file === undefined || file === "") return { setup };
  let cpuStart: number | null = null;
  return {
    setup: () => {
      const state = setup();
      cpuStart = lastCpu(process.pid, io.readText);
      return state;
    },
    teardown: () => {
      const record = {
        cpuStart,
        cpuEnd: lastCpu(process.pid, io.readText),
        threadCpus: threadCpus(io.readText, io.listDir),
      };
      io.appendText(file, `${JSON.stringify(record)}\n`);
    },
  };
}
