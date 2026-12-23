/**
 * The parent side of a child: finding the runtimes children run on, and starting the child entry
 * on one of them to read back its result.
 */
import { type ChildProcess, spawn, type StdioOptions } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { extname, join } from "node:path";

import type { ChildRequest, Failed } from "./child-protocol.js";
import {
  type Captured,
  type ChildFailed,
  type Ending,
  howItEnded,
  isFailed,
  type Mode,
  noResult,
  readResult,
  readReturnedValue,
  type ResultByMode,
} from "./child-result.js";
import {
  entryMilestone,
  entryRuntime,
  type ProcessRuntime,
  type Runtime,
  type RuntimeEntry,
  runningRuntime,
} from "./measure/runtime.js";
import { ConfigError, failedWith } from "./options.js";
import { OutputTail } from "./output-tail.js";
import { RESULT_FD } from "./result-fd.js";
import type { Returned, ReturnedValueRequest } from "./returned-value.js";
import { unsupportedVersion, versionStanding } from "./supported-versions.js";
import { describe } from "./utils.js";

/** The child entry beside this module, with its extension: `child.js` built, `child.ts` from source. */
const CHILD_ENTRY = join(import.meta.dirname, `child${extname(import.meta.filename)}`);

/** The entry of a child asked for a returned value, beside this module like {@link CHILD_ENTRY}. */
const RETURNED_VALUE_ENTRY = join(
  import.meta.dirname,
  `returned-value-child${extname(import.meta.filename)}`,
);

/**
 * How long to wait for a spawned process's pipes to close once it exited. A process it started can
 * hold them open for as long as it lives, and the call must not wait for it.
 */
const CLOSE_GRACE_MS = 250;

/** A runtime children can start on: the executable to spawn and the version it reports. */
export interface FoundRuntime {
  readonly runtime: Runtime;
  /**
   * The executable to spawn; for Chromium, `chromium-headless-shell` for the build Playwright
   * launches, or the path of a listed milestone's build.
   */
  readonly executable: string;
  readonly version: string;
}

/** How a child is started beside its runtime and request. */
export interface StartOptions {
  /** How many milliseconds the child may run before it is killed. */
  readonly timeout: number;
  /** The module a Node child imports first; a Bun child ignores it. */
  readonly nodeImport: string | undefined;
  /** Kills the child when it fires; the call then ends as stopped. */
  readonly signal?: AbortSignal | undefined;
  /**
   * The file to start in place of the entry beside this module that answers the request, in a child
   * or, for Chromium, in the page.
   */
  readonly entry?: string | undefined;
}

interface SucceededWith<T> extends Captured {
  readonly status: "ok";
  readonly result: T;
}

/**
 * Generic over the mode, not the result: TypeScript then relates two of them by mode, so a child
 * starter that answers with any mode's outcome still fits `startChild`.
 */
interface Succeeded<M extends Mode> extends SucceededWith<ResultByMode[M]> {}

interface Stopped extends Captured {
  readonly status: "stopped";
}

/**
 * How a child's call ended: the result its request's mode `M` asks for, a failure, or a stop the
 * caller asked for.
 */
export type Outcome<M extends Mode = Mode> = Succeeded<M> | ChildFailed | Stopped;

/** How the call of a child asked for a returned value ended, as {@link Outcome} says. */
export type ReturnedValueOutcome = OutcomeOf<Returned>;

/** How the call of a child whose result is a `T` ended. */
export type OutcomeOf<T> = SucceededWith<T> | ChildFailed | Stopped;

/** How a spawned process ended, or the error that kept it from starting. */
type Ended = Ending | { readonly kind: "error"; readonly error: Error };

// ---------------------------------------------------------------------------
// Runtime discovery
// ---------------------------------------------------------------------------

/**
 * The environment variable that, when set, lets a runtime of a newer major than the supported ones
 * run. It is internal, so no message names it.
 */
const ALLOW_NEWER_MAJOR = "REPSET_ALLOW_NEWER_MAJOR";

/** How long a runtime lookup's version probe may run, and the stop signal that ends it. */
export type LookupOptions = Pick<StartOptions, "timeout" | "signal">;

/**
 * Finds the executable a runtime's children start on, and its version.
 *
 * The runtime the parent runs on is its own executable, with the version from `process.versions`.
 * Bun is looked up by name on `PATH` and probed with `--version`, which is killed at `timeout` or
 * when `signal` fires. Plain `chromium` is the build Playwright launches, and `chromium@<milestone>`
 * the build repset lists for that milestone, each launched once to read its version.
 *
 * @param entry - The runtime entry to find.
 * @param options - How long the version probe or the launch may run, and the stop signal that ends
 *   it.
 * @returns The executable and the version it reports, without a leading `v`, or `undefined` when
 *   the stop signal ended the probe or the launch; a lookup with no stop signal always finds one.
 * @throws {@link ConfigError} When no executable for `runtime` is on `PATH`, or its probe exits
 *   non-zero, dies on a signal, runs past `timeout`, cannot be started or prints nothing, or when
 *   the version is older than the oldest supported one, is a newer major while
 *   {@link ALLOW_NEWER_MAJOR} is unset, or does not start with three numbers. For Chromium, when
 *   its build is not installed, does not start, or runs past `timeout` while it launches, and for a
 *   milestone, when it has no build for this system.
 * @throws Error When `process.versions` holds no version for the runtime this process runs on, or,
 *   for Chromium, when repset lists no build for the milestone, or when the installed
 *   `@puppeteer/browsers` or `playwright-core` has no readable version.
 */
export function findRuntime(
  entry: RuntimeEntry,
  options: LookupOptions & { readonly signal?: undefined },
): Promise<FoundRuntime>;
export function findRuntime(
  entry: RuntimeEntry,
  options: LookupOptions,
): Promise<FoundRuntime | undefined>;
export async function findRuntime(
  entry: RuntimeEntry,
  options: LookupOptions,
): Promise<FoundRuntime | undefined> {
  const runtime = entryRuntime(entry);
  // Checked before PATH: a `chromium` executable found there is never the build repset launches.
  if (runtime === "chromium") {
    return (await import("./chromium/browser.js")).findChromium(entryMilestone(entry), options);
  }
  if (runtime === runningRuntime()) {
    const version = process.versions[runtime];
    if (version === undefined) throw new Error(`process.versions holds no ${runtime} version`);
    return checkedRuntime({ runtime, executable: process.execPath, version });
  }
  const executable = onPath(runtime);
  if (executable === undefined) throw new ConfigError(`no ${runtime} executable on PATH`);
  const version = await probeVersion(executable, options);
  return version === undefined ? undefined : checkedRuntime({ runtime, executable, version });
}

/**
 * Refuses a runtime whose version repset does not support.
 *
 * @param found - The runtime found.
 * @returns `found`, when its version is supported, or is a newer major and
 *   {@link ALLOW_NEWER_MAJOR} is set.
 * @throws {@link ConfigError} When the version is older than the oldest supported one, is a newer
 *   major while the variable is unset, or does not start with three numbers.
 */
function checkedRuntime(found: FoundRuntime & { readonly runtime: ProcessRuntime }): FoundRuntime {
  const { runtime, executable, version } = found;
  const standing = versionStanding(runtime, version);
  if (standing === "unreadable") {
    throw new ConfigError(
      `cannot read a ${runtime} version from what ${executable} reports: ${describe(version)}`,
    );
  }
  const allowed = standing === "newer-major" && process.env[ALLOW_NEWER_MAJOR] !== undefined;
  if (standing === "supported" || allowed) return found;
  throw new ConfigError(unsupportedVersion(runtime, version, executable));
}

/**
 * Finds the first executable file named `name` in a `PATH` directory, in `PATH` order.
 *
 * @param name - The executable's name, without an extension.
 * @returns The executable's path, or `undefined` when no `PATH` directory holds one.
 */
function onPath(name: string): string | undefined {
  // Without a shell, Windows starts only these, so a `.cmd` on PATH would be found but not run.
  const extensions = process.platform === "win32" ? [".com", ".exe"] : [""];
  for (const dir of pathEntries(process.env["PATH"] ?? "")) {
    if (dir === "") continue;
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Splits a `PATH` value into its entries by the rule of the platform this process runs on.
 *
 * On Windows `;` separates the entries, and double quotes keep the `;` of a directory name in its
 * entry. Elsewhere `:` separates them, and a quote is part of the directory name.
 *
 * @param path - The value of `PATH`.
 * @returns The entries in order, without the quotes Windows reads; some can be empty.
 */
function pathEntries(path: string): string[] {
  if (process.platform !== "win32") return path.split(":");
  const entries = path.matchAll(/(?:"[^"]*(?:"|$)|[^;"])+/gu);
  return Array.from(entries, ([entry]) => entry.replaceAll('"', ""));
}

/** Whether `path` is a file this process may execute; a path that cannot be read is not one. */
function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Runs `<executable> --version`.
 *
 * @param executable - The executable to probe.
 * @param options - How long the probe may run, and the stop signal that kills it.
 * @returns What it printed on stdout, trimmed, without the `v` a version starts with, or
 *   `undefined` when the stop signal killed it.
 * @throws {@link ConfigError} When the probe cannot be started, exits non-zero, dies on a signal,
 *   runs past `timeout` or prints nothing.
 */
async function probeVersion(
  executable: string,
  options: LookupOptions,
): Promise<string | undefined> {
  let printed = "";
  const ended = await runProcess(
    {
      executable,
      args: ["--version"],
      stdio: ["ignore", "pipe", "ignore"],
      read: ([, stdout]) => {
        stdout?.setEncoding("utf8").on("data", (text: string) => {
          printed += text;
        });
      },
    },
    options,
  );
  if (ended.kind === "error") throw failedWith(`cannot run ${executable} --version`, ended.error);
  if (ended.kind === "stopped") return undefined;
  if (ended.kind === "timeout" || ended.code !== 0) {
    throw new ConfigError(howItEnded(`${executable} --version`, ended));
  }
  const version = printed.trim().replace(/^v(?=\d+\.\d+\.\d+)/, "");
  if (version === "") throw new ConfigError(`${executable} --version printed nothing`);
  return version;
}

// ---------------------------------------------------------------------------
// Child process and output capture
// ---------------------------------------------------------------------------

/**
 * Starts the child entry on one runtime with one request, in this process's working directory, and
 * reads back its result. On Chromium, a fresh browser page answers it instead.
 *
 * Nothing the child prints reaches this process's stdout or stderr.
 *
 * @param runtime - The runtime to start the child on.
 * @param request - What the child is asked to do.
 * @param options - The child's timeout, the module a Node child imports first, the caller's stop
 *   signal, and the file to start in place of the child entry.
 * @returns The child's result, the child's own failure, a failure in phase `child` when it left no
 *   result that answers `request`, could not start or ran past `timeout`, or a stop when `signal`
 *   fired while it ran. Each carries the end of what the child printed, as an {@link OutputTail} keeps it. A
 *   result line the child wrote stands however the child then ended, unless the caller's signal
 *   stopped it.
 * @throws Error What starting the process throws, such as an argument `spawn` rejects, or, on
 *   Chromium, when the page server cannot start.
 */
export async function startChild<R extends ChildRequest>(
  runtime: FoundRuntime,
  request: R,
  options: StartOptions,
): Promise<Outcome<R["mode"]>> {
  if (runtime.runtime === "chromium")
    return (await import("./chromium/browser.js")).startPage(runtime.executable, request, options);
  const { entry = CHILD_ENTRY } = options;
  return startProcess({ runtime, entry, request }, options, (written) =>
    readResult(written, request),
  );
}

/**
 * Starts a child that runs one case once and sends back what its body returned, as
 * {@link startChild} starts one that answers a request. On Chromium, a fresh browser page does it.
 *
 * Its entry is not the one of a measuring child, so nothing it needs is loaded where a case is timed.
 *
 * @param runtime - The runtime to start the child on.
 * @param request - The benchmark file and the case.
 * @param options - The child's timeout, the module a Node child imports first, the caller's stop
 *   signal, and the file to start in place of the entry for returned values.
 * @returns The encoding of what the body returned or the reason there is none, the child's own
 *   failure, a failure in phase `child` when it left neither, could not start or ran past
 *   `timeout`, or a stop when `signal` fired while it ran. Each carries the end of what the child
 *   printed.
 * @throws Error What starting the process throws, such as an argument `spawn` rejects, or, on
 *   Chromium, when the page server cannot start.
 */
export async function startReturnedValue(
  runtime: FoundRuntime,
  request: ReturnedValueRequest,
  options: StartOptions,
): Promise<ReturnedValueOutcome> {
  if (runtime.runtime === "chromium") {
    const { startReturnedValuePage } = await import("./chromium/browser.js");
    return startReturnedValuePage(runtime.executable, request, options);
  }
  const { entry = RETURNED_VALUE_ENTRY } = options;
  return startProcess({ runtime, entry, request }, options, readReturnedValue);
}

/** A child to start: its entry, the runtime it starts on and the request it gets as its argument. */
interface ChildToStart {
  readonly runtime: FoundRuntime;
  readonly entry: string;
  readonly request: ChildRequest | ReturnedValueRequest;
}

/**
 * Starts a child process and reads back its result, capturing what it prints.
 *
 * @param child - The child to start.
 * @param options - The child's timeout, the module a Node child imports first, and the caller's stop
 *   signal.
 * @param read - Reads what the child wrote on file descriptor {@link RESULT_FD}: its result, or what
 *   was wrong with it.
 * @returns How the child's call ended.
 * @throws Error What `spawn` throws for an argument it rejects.
 */
async function startProcess<T>(
  { runtime, entry, request }: ChildToStart,
  options: StartOptions,
  read: (written: string) => T | Failed | string,
): Promise<OutcomeOf<T>> {
  const tail = new OutputTail();
  const resultChunks: Buffer[] = [];
  const ended = await runProcess(
    {
      executable: runtime.executable,
      args: [
        ...childRuntimeFlags(runtime.runtime, options.nodeImport),
        entry,
        JSON.stringify(request),
      ],
      // `stdio` is positional: descriptor RESULT_FD exists in the child only when every slot
      // below it is filled, so the slots between stderr and the result's are pipes too.
      stdio: ["ignore", ...Array.from({ length: RESULT_FD }, () => "pipe" as const)],
      read: (streams) => {
        const [, stdout, stderr] = streams;
        // Each stream decodes on its own, so a character split across chunks stays whole.
        for (const stream of [stdout, stderr]) {
          stream?.setEncoding("utf8").on("data", (text: string) => {
            tail.add(text);
          });
        }
        streams[RESULT_FD]?.on("data", (chunk: Buffer) => {
          resultChunks.push(chunk);
        });
      },
    },
    options,
  );
  if (ended.kind === "error") {
    return noResult(`could not start the child: ${ended.error.message}`, tail.text());
  }
  const written = Buffer.concat(resultChunks).toString("utf8");
  return outcomeOf(ended, read(written), tail.text());
}

/** A process to spawn, and what reads its streams. */
interface ProcessToRun {
  readonly executable: string;
  readonly args: readonly string[];
  readonly stdio: StdioOptions;
  /** Listens to the process's streams; never called for a process that started without them. */
  readonly read: (streams: ChildProcess["stdio"]) => void;
}

/**
 * Spawns a process and waits for it to end, killing it at `timeout` or when `signal` fires.
 *
 * `spawn` throws some of the system's refusals to start a process, such as `ENOEXEC`, and emits
 * others as an `error` event, such as `ENOENT`. Both end the same way here.
 *
 * @param run - The process to spawn, and what reads its streams.
 * @param options - How long it may run, and the stop signal that kills it.
 * @returns How it ended, or the system's error that kept it from starting.
 * @throws Error What `spawn` throws for an argument it rejects.
 */
async function runProcess(run: ProcessToRun, options: LookupOptions): Promise<Ended> {
  let child: ChildProcess;
  try {
    child = spawn(run.executable, run.args, { stdio: run.stdio, windowsHide: true });
  } catch (error) {
    if (isSystemError(error)) return { kind: "error", error };
    throw error;
  }
  const ended = processEnded(child, options);
  const streams = streamsOf(child);
  if (streams !== undefined) run.read(streams);
  return ended;
}

/** Whether `error` comes from the operating system; an argument `spawn` rejects has no `errno`. */
function isSystemError(error: unknown): error is Error {
  return error instanceof Error && "errno" in error;
}

/**
 * Reads the streams of a spawned process.
 *
 * @param child - The process just spawned. Its parameter type makes `stdio` optional, which
 *   `ChildProcess` does not.
 * @returns Its streams, or `undefined` when the process was out of file descriptors for them:
 *   `spawn` then leaves `stdio` unset and emits the error.
 */
function streamsOf(child: Partial<Pick<ChildProcess, "stdio">>): ChildProcess["stdio"] | undefined {
  return child.stdio;
}

/**
 * Waits for a spawned process to end, killing it at `timeout` or when `signal` fires.
 *
 * Once the process exited, its pipes get {@link CLOSE_GRACE_MS} to close before they are
 * destroyed, so a process it started that holds them open does not hold the wait.
 *
 * @param child - The process just spawned.
 * @param options - How long it may run, and the stop signal that kills it.
 * @returns How it ended, or the error that kept it from starting.
 */
async function processEnded(child: ChildProcess, options: LookupOptions): Promise<Ended> {
  const { timeout, signal } = options;
  return new Promise((resolve) => {
    let ending: Ending | undefined;
    const kill = (killed: Exclude<Ending, { kind: "exit" }>): void => {
      ending ??= killed;
      child.kill("SIGKILL");
    };
    const stop = (): void => {
      kill({ kind: "stopped" });
    };
    const timer = setTimeout(kill, timeout, { kind: "timeout", timeout });
    if (signal?.aborted === true) stop();
    signal?.addEventListener("abort", stop, { once: true });

    const disarm = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };

    const settle = (ended: Ended): void => {
      disarm();
      for (const stream of streamsOf(child) ?? []) stream?.destroy();
      resolve(ended);
    };

    child.once("error", (error) => {
      settle({ kind: "error", error });
    });
    child.once("exit", (code, exitSignal) => {
      disarm();
      const ended = ending ?? { kind: "exit", code, signal: exitSignal };
      const grace = setTimeout(settle, CLOSE_GRACE_MS, ended);
      child.once("close", () => {
        clearTimeout(grace);
        settle(ended);
      });
    });
  });
}

/**
 * Builds the flags a child's runtime starts with, before the script it runs.
 *
 * @param runtime - The runtime the child starts on.
 * @param nodeImport - The module a Node child imports first, or `undefined` for none.
 * @returns `--expose-gc`, then `--import <nodeImport>` on Node when a module is given.
 */
export function childRuntimeFlags(runtime: Runtime, nodeImport: string | undefined): string[] {
  const imports = runtime === "node" && nodeImport !== undefined ? ["--import", nodeImport] : [];
  return ["--expose-gc", ...imports];
}

/**
 * Builds the outcome of a child that ended.
 *
 * @param ending - How the child ended.
 * @param read - The result the child wrote, or what was wrong with what it wrote.
 * @param output - The tail of the child's stdout and stderr.
 * @returns A stop when the caller stopped the child; otherwise the result or the child's own
 *   failure when it wrote one, or a failure in phase `child` saying how it ended.
 */
function outcomeOf<T>(ending: Ending, read: T | Failed | string, output: string): OutcomeOf<T> {
  if (ending.kind === "stopped") return { status: "stopped", output };
  if (typeof read !== "string") {
    return isFailed(read)
      ? { status: "failed", error: read.error, output }
      : { status: "ok", result: read, output };
  }
  return noResult(`${howItEnded("the child", ending)}: ${read}`, output);
}
