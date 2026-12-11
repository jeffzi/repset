/**
 * The `repset` command: reads the command line, runs, lists or runs once the selected cases, and
 * prints what a person or a tool reads, returning the exit code.
 */
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Writable } from "node:stream";
import { styleText } from "node:util";

import { CommanderError } from "commander";

import { findRuntime as realFindRuntime, startChild as realStartChild } from "../children.js";
import type { Runtime } from "../measure/runtime.js";
import { ConfigError, failedWith, resolveOptions } from "../options.js";
import type { Report } from "../report.js";
import { packageVersion, run, type RunInput, runOnce } from "../run.js";
import type { OnceInput } from "../schedule.js";
import { type ChildFunctions, ListingError, selectCases, shownPath } from "../select.js";
import { errorStack, isInstance, thrownMessage } from "../utils.js";
import {
  type Command,
  commandLine,
  noColorGiven,
  OUTPUT_STDOUT,
  parseCommand,
  REPOSITORY,
} from "./command-line.js";
import { progressOn, type Progress } from "./progress.js";
import { failureLines, formatTable, paint } from "./table.js";

/** Where the command prints: `process.stdout` and `process.stderr` fit. */
export interface Output {
  /**
   * Writes `text`.
   *
   * @param text - The text to write.
   * @returns Whatever the stream returns, such as Node's `false` when it wants a pause; the
   *   command ignores it.
   */
  write(text: string): unknown;
  /** Whether the stream is a terminal, which shows color unless the environment turns it off. */
  readonly isTTY?: boolean | undefined;
  /**
   * The bits per color the terminal shows, which Node's and Bun's terminals lower to one bit under
   * `NO_COLOR` or a dumb `TERM`; a terminal without it shows color.
   *
   * @returns The bits per color the terminal shows.
   */
  getColorDepth?(): number;
  /** The terminal's width in columns, which the live progress line is cut to; uncut when absent. */
  readonly columns?: number | undefined;
}

/** The signals that interrupt a run. */
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

type Signal = (typeof SIGNALS)[number];

/** What delivers the interrupting signals: `process` fits. */
interface SignalSource {
  /**
   * Listens for an interrupting signal.
   *
   * @param signal - The signal to listen for.
   * @param listener - Called when the signal arrives.
   * @returns Whatever the source returns; the command ignores it.
   */
  on(signal: Signal, listener: () => void): unknown;
  /**
   * Stops listening for an interrupting signal.
   *
   * @param signal - The signal to stop listening for.
   * @param listener - The listener {@link SignalSource.on} added.
   * @returns Whatever the source returns; the command ignores it.
   */
  off(signal: Signal, listener: () => void): unknown;
}

/**
 * A stream the command prints to and watches for failed writes: `process.stdout` and
 * `process.stderr` fit.
 */
interface WatchedOutput extends Output {
  /**
   * Writes `text`; a write that fails reports its error to `done`, and a stream may report it
   * again afterwards as an `error` event.
   *
   * @param text - The text to write.
   * @param done - Called once the write is done, with the error when it failed.
   * @returns Whatever the stream returns, such as Node's `false` when it wants a pause; the
   *   command ignores it.
   */
  write(text: string, done?: (error?: Error | null) => void): unknown;
  /**
   * Listens for the error a failed write reports after it returns, such as `EPIPE` once the
   * reader went away.
   *
   * @param event - The `error` event.
   * @param listener - Called with the error.
   * @returns Whatever the stream returns; the command ignores it.
   */
  on(event: "error", listener: (error: Error) => void): unknown;
  /**
   * Stops listening for the error a failed write reports.
   *
   * @param event - The `error` event.
   * @param listener - The listener {@link WatchedOutput.on} added.
   * @returns Whatever the stream returns; the command ignores it.
   */
  off(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * What the command reads from and prints to, and the functions it starts children with; each child
 * function it leaves out is the real one.
 */
export interface CommandIo {
  readonly findRuntime?: ChildFunctions["findRuntime"] | undefined;
  readonly startChild?: ChildFunctions["startChild"] | undefined;
  /** The directory positional files, `--output` and `--config` are relative to; `process.cwd()` by default. */
  readonly cwd?: string | undefined;
  readonly stdout?: WatchedOutput | undefined;
  readonly stderr?: WatchedOutput | undefined;
  readonly signals?: SignalSource | undefined;
}

/** Where a crash's issue link opens a new issue, its body following. */
const NEW_ISSUE = `${REPOSITORY}/issues/new?body=`;

/** The longest crash issue link, short enough for browsers and GitHub to open. */
const MAX_ISSUE_LINK = 6000;

/** Whether each stream the command prints to shows color. */
export interface Colors {
  readonly stdout: boolean;
  readonly stderr: boolean;
}

/** The command's streams, working directory, stop signal and child functions, defaults applied. */
interface Context extends ChildFunctions {
  readonly cwd: string;
  readonly stdout: Output;
  readonly stderr: Output;
  readonly colors: Colors;
  readonly signal: AbortSignal;
  readonly progress: Progress;
}

// ---------------------------------------------------------------------------
// Color and errors
// ---------------------------------------------------------------------------

/**
 * Whether `output` shows color by `styleText`'s rules: `FORCE_COLOR` decides when set, otherwise a
 * terminal of more than one bit per color does, its color depth already applying `NO_COLOR` and a
 * dumb `TERM`. `styleText` judges only a real stream, so it judges one that reports what `output`
 * does.
 *
 * @param output - The stream the command prints to.
 * @returns Whether text styled for `output` keeps its escape codes.
 */
function showsColor(output: Output): boolean {
  const getColorDepth = output.getColorDepth?.bind(output);
  const stream = Object.assign(
    new Writable(),
    { isTTY: output.isTTY === true },
    getColorDepth === undefined ? {} : { getColorDepth },
  );
  return styleText("red", "x", { stream }) !== "x";
}

/**
 * Judges each stream on its own: it shows color when it would by `styleText`'s rules and the
 * command line does not give `--no-color`.
 *
 * @param args - The command's arguments.
 * @param stdout - The stream the command's output goes to.
 * @param stderr - The stream the command's progress and errors go to.
 * @returns Whether each stream shows color.
 */
export function streamColors(args: readonly string[], stdout: Output, stderr: Output): Colors {
  const noColor = noColorGiven(args);
  return { stdout: !noColor && showsColor(stdout), stderr: !noColor && showsColor(stderr) };
}

/** An error line: `message` behind a `repset:` prefix, red when `color` holds. */
function errorLine(message: string, color: boolean): string {
  return `${paint("red", "repset:", color)} ${message}\n`;
}

// ---------------------------------------------------------------------------
// Child functions
// ---------------------------------------------------------------------------

/** A child starter that shows each child on the progress before it starts it. */
function announcing(context: Context): typeof realStartChild {
  const { cwd, progress, startChild } = context;
  return async (runtime, request, options) => {
    if (request.mode === "list") {
      progress.starting(`listing ${shownPath(cwd, request.file)}`);
    } else {
      const verb = request.mode === "once" ? "running" : "measuring";
      progress.starting(`${verb} ${request.id} on ${runtime.runtime}`);
    }
    return startChild(runtime, request, options);
  };
}

/** What a run, a once run and a selection take from the context alike. */
function childInput(
  context: Context,
): Pick<
  OnceInput,
  "cwd" | "signal" | "findRuntime" | "startChild" | "onPlanned" | "onDebugFailure"
> {
  return {
    cwd: context.cwd,
    signal: context.signal,
    findRuntime: context.findRuntime,
    startChild: announcing(context),
    onPlanned: (total) => {
      context.progress.planned(total);
    },
    onDebugFailure: ({ error, output }) => {
      context.progress.printing(failureText(error.stack, output));
    },
  };
}

// ---------------------------------------------------------------------------
// Report file
// ---------------------------------------------------------------------------

/** The report as a file or stdout holds it: JSON indented by two spaces, and a newline. */
function reportText(report: Report): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/**
 * Writes `report` to `path` through a temporary file in the same directory renamed over it, so
 * the file always holds a whole report, creating the directory first when it is missing.
 *
 * @param path - The report file, as an absolute path.
 * @param report - The report to write.
 * @throws {Error} The error creating the directory or writing or renaming the file; the temporary
 *   file is removed first.
 */
function writeReport(path: string, report: Report): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(temporary, reportText(report));
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Writes `report` to `path` as {@link writeReport} does, turning any failure into the error the
 * command prints.
 *
 * @param path - The report file, as an absolute path.
 * @param shown - The report file as error messages show it.
 * @param report - The report to write.
 * @throws {ConfigError} When creating the directory or writing or renaming the file fails, its
 *   message naming `shown` and the failure.
 */
function writeReportOrFail(path: string, shown: string, report: Report): void {
  try {
    writeReport(path, report);
  } catch (error) {
    throw failedWith(`cannot write the report to ${shown}`, error);
  }
}

/**
 * The callbacks that write the report while the run goes on, when `--output` names a file.
 *
 * @param path - The report file, as an absolute path.
 * @param shown - The report file as error messages show it.
 * @returns `onSelected`, which writes the report's head and throws when that write fails, and
 *   `onResult`, which rewrites the report with each new result and the contest entries finished so
 *   far once `onSelected` ran and ignores a failed write: the caller writes the report once more
 *   when the run ends, which repairs the file or reports the failure.
 * @throws {ConfigError} From `onSelected`, when writing the report's head fails.
 */
function reportWrites(path: string, shown: string): Pick<RunInput, "onSelected" | "onResult"> {
  let current: Report | undefined;
  return {
    onSelected: (head) => {
      current = head;
      writeReportOrFail(path, shown, head);
    },
    onResult: (result, contests) => {
      if (current === undefined) return;
      current = { ...current, results: [...current.results, result], contests };
      try {
        writeReport(path, current);
      } catch {
        // The run goes on: the write when the run ends either repairs the file or reports the
        // failure, so a failure here has nothing left to tell.
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/**
 * Measures the selected cases, printing the table and the report where the flags send them.
 *
 * @param command - What the command line asks for.
 * @param context - The streams, the working directory, the stop signal and the child functions.
 * @returns 1 when a case failed or the last write of the report failed, 0 otherwise.
 * @throws {ConfigError} When the options or the selection are wrong or the first write of the
 *   report fails, before any case runs.
 * @throws {Error} The error reading the package's `package.json`, before any case runs, or what
 *   starting a child throws.
 */
async function measure(command: Command, context: Context): Promise<number> {
  const { stdout, stderr, progress } = context;
  const { output } = command;
  const toStdout = output === OUTPUT_STDOUT;
  const file =
    output === undefined || toStdout
      ? undefined
      : { name: output, path: resolve(context.cwd, output) };
  const writes = file === undefined ? undefined : reportWrites(file.path, file.name);
  let contested: ReadonlySet<string> = new Set();
  const report = await run({
    ...command.input,
    ...childInput(context),
    callsPerSample: command.callsPerSample,
    onDropped: (count) => {
      progress.dropped(count);
    },
    ...writes,
    onSelected: (head, contests) => {
      contested = new Set(contests.flat().map(({ id }) => id));
      writes?.onSelected?.(head, contests);
    },
  });
  progress.stop();
  const tableTo = toStdout ? "stderr" : "stdout";
  context[tableTo].write(
    formatTable(report.results, report.contests, {
      color: context.colors[tableTo],
      contested,
      cpu: report.host.cpu,
      measure: report.options.measure,
      runtimes: report.options.runtimes,
    }),
  );
  if (toStdout) stdout.write(reportText(report));
  let written = true;
  if (file !== undefined) {
    try {
      writeReportOrFail(file.path, file.name, report);
    } catch (error) {
      stderr.write(errorLine(thrownMessage(error), context.colors.stderr));
      written = false;
    }
  }
  const failed = report.results.some((result) => result.status === "failed");
  return failed || !written ? 1 : 0;
}

/**
 * Prints the selected case ids on stdout, one per line.
 *
 * @param command - What the command line asks for.
 * @param context - The streams, the working directory, the stop signal and the child functions.
 * @returns 0.
 * @throws {ConfigError} When the options or the selection are wrong.
 * @throws {Error} What starting a listing child throws, or what finding the runtime this process
 *   runs on throws.
 */
async function list(command: Command, context: Context): Promise<number> {
  const options = await resolveOptions({ ...command.input, cwd: context.cwd });
  const selection = await selectCases({
    options,
    files: command.input.files ?? [],
    ...childInput(context),
  });
  context.progress.stop();
  if (selection.status === "selected") {
    context.stdout.write(selection.cases.map((selected) => `${selected.id}\n`).join(""));
  }
  return 0;
}

/** Where a once run's teardown line starts, beneath the failed line it follows. */
const ONCE_INDENT = "  ";

/**
 * Runs every selected case once per runtime, printing a line per case and runtime with each further
 * line of a failure's message beneath its first, and a labelled line beneath a failed one whose
 * cleanup teardown failed too.
 *
 * @param command - What the command line asks for.
 * @param context - The streams, the working directory, the stop signal and the child functions.
 * @returns 1 when a case failed, 0 otherwise.
 * @throws {ConfigError} When the options or the selection are wrong.
 * @throws {Error} What starting a child throws.
 */
async function once(command: Command, context: Context): Promise<number> {
  const outcome = await runOnce({ ...command.input, ...childInput(context) });
  context.progress.stop();
  const color = context.colors.stdout;
  for (const result of outcome.results) {
    const ran = `${result.id} on ${result.runtime}`;
    if (result.status === "ok") {
      context.stdout.write(`${paint("green", "ok", color)} ${ran}\n`);
      continue;
    }
    const lead = `${paint("red", "failed", color)} ${ran}: phase ${result.error.phase}: `;
    context.stdout.write(
      failureLines(lead, result.error, ONCE_INDENT)
        .map((line) => `${line}\n`)
        .join(""),
    );
  }
  return outcome.results.some((result) => result.status === "failed") ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** `text`, with a newline at its end if it has none. */
function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/** A failure's stack, then its child's output, each ending with a newline; either may be empty. */
function failureText(stack: string | null, output: string): string {
  return [stack ?? "", output]
    .filter((text) => text !== "")
    .map(withNewline)
    .join("");
}

/**
 * Prints a `ConfigError`; a failed listing's stack and output tail come before its message.
 *
 * @param stderr - The stream the error goes to.
 * @param error - The error to print.
 * @param color - Whether `stderr` shows color.
 */
function printError(stderr: Output, error: ConfigError, color: boolean): void {
  const failure =
    error instanceof ListingError ? failureText(error.failureStack, error.output) : "";
  stderr.write(`${failure}${errorLine(error.message, color)}`);
}

/** What a crash report names beside the error. */
interface CrashAbout {
  /** The package's version, or `undefined` when reading it failed. */
  readonly version: string | undefined;
  readonly os: string;
  readonly runtime: string;
  /** Whether the stream the report goes to shows color; plain when absent. */
  readonly color?: boolean | undefined;
}

/**
 * Names a runtime with its version, as the crash report's runtime line shows it.
 *
 * @param runtime - The runtime running this process.
 * @param versions - Version numbers by component name, shaped like `process.versions`.
 * @returns `runtime`, a space, then its version from `versions`, or `unknown` when `versions` holds
 *   none for it.
 */
export function runtimeLabel(
  runtime: Runtime,
  versions: Readonly<Record<string, string | undefined>>,
): string {
  return `${runtime} ${versions[runtime] ?? "unknown"}`;
}

/** The percent-encoded longest start of `text`, cut on a whole character, that fits in `room`. */
function encodedStart(text: string, room: number): string {
  let left = room;
  let encoded = "";
  // A whole code point at a time, each encoded alone, so the cut splits no surrogate pair and
  // no percent-escape. toWellFormed: a lone surrogate would make encodeURIComponent throw.
  for (const char of text.toWellFormed()) {
    const escaped = encodeURIComponent(char);
    if (escaped.length > left) break;
    left -= escaped.length;
    encoded += escaped;
  }
  return encoded;
}

/**
 * Builds what `repset` prints when the command fails with an error that is not a
 * {@link ConfigError}.
 *
 * @param error - The thrown value.
 * @param about - The version, the OS, the runtime and whether the output shows color.
 * @returns The error's stack, then a line naming the version and the platform, ending with a link
 *   that opens a GitHub issue prefilled with them and the error's message. The message is cut to
 *   keep the link within {@link MAX_ISSUE_LINK} characters; the stack holds it whole. Each line
 *   ends with a newline.
 */
export function crashReport(error: unknown, about: CrashAbout): string {
  const version = about.version ?? "unknown";
  const message = thrownMessage(error);
  const stack = errorStack(error) ?? message;
  const head = encodeURIComponent(
    `- repset: ${version}\n- OS: ${about.os}\n- Runtime: ${about.runtime}\n\n\`\`\`text\n`,
  );
  const foot = encodeURIComponent("\n```\n");
  const room = MAX_ISSUE_LINK - NEW_ISSUE.length - head.length - foot.length;
  const link = `${NEW_ISSUE}${head}${encodedStart(message, room)}${foot}`;
  const line = `version ${version} crashed on ${about.os} with ${about.runtime}; report it at ${link}`;
  return `${withNewline(stack)}${errorLine(line, about.color === true)}`;
}

/** A stream as the command writes to it, and what it learned of the stream's failure. */
interface GuardedOutput {
  /**
   * Writes to the stream until a write fails, then drops every write; reads the stream's terminal
   * traits as they are now.
   */
  readonly output: Output;
  /** The first error a write to the stream failed with, or `undefined` when none failed. */
  failure(): Error | undefined;
  /**
   * Waits for every write made so far, then stops listening for the stream's errors unless one
   * arrived or `keepListening` is set.
   *
   * @param keepListening - Whether to keep taking the stream's errors, for a stream its caller
   *   still writes to.
   * @returns Once every write made so far is done.
   */
  close(keepListening?: boolean): Promise<void>;
}

/**
 * Watches `stream` for a failed write, which Node reports after the write returns: to the
 * write's callback, then as an `error` event.
 *
 * @param stream - A stream the command prints to.
 * @param onFailure - Called once, with the first error a write failed with.
 * @returns The output to write to in place of `stream`, and what it learned of its failure.
 */
function guardOutput(stream: WatchedOutput, onFailure: (error: Error) => void): GuardedOutput {
  let failure: Error | undefined;
  let pending = Promise.resolve();
  const fail = (error: Error): void => {
    if (failure !== undefined) return;
    failure = error;
    onFailure(error);
  };
  stream.on("error", fail);
  return {
    output: {
      write: (text) => {
        if (failure !== undefined) return false;
        pending = new Promise((done) => {
          stream.write(text, (error) => {
            if (error !== undefined && error !== null) fail(error);
            done();
          });
        });
        return true;
      },
      // Getters, not copies: a terminal's width changes as it is resized, and the live progress
      // line is cut to the width at each redraw.
      get isTTY() {
        return stream.isTTY;
      },
      get columns() {
        return stream.columns;
      },
    },
    failure: () => failure,
    close: async (keepListening = false) => {
      await pending;
      // A failed stream emits its error after the write's callback ran, so the listener stays to
      // take it: an error event with no listener crashes the process.
      if (failure === undefined && !keepListening) stream.off("error", fail);
    },
  };
}

/** What stopped the command first: a signal, or a write to stdout or stderr that failed. */
type Stop = { readonly signal: Signal } | { readonly error: Error };

/**
 * The POSIX numbers of the signals the exit code reports, the same on every platform. Node's
 * `os.constants.signals` has no `SIGPIPE` on Windows, so the codes cannot come from it.
 */
const SIGNAL_NUMBERS = { SIGHUP: 1, SIGINT: 2, SIGPIPE: 13, SIGTERM: 15 } as const satisfies Record<
  Signal | "SIGPIPE",
  number
>;

/** A shell reports a process a signal ended as this plus the signal's number. */
const SIGNAL_EXIT_BASE = 128;

/** Whether `error` says the reader of the stream went away. */
function closedPipe(error: Error): boolean {
  return "code" in error && error.code === "EPIPE";
}

/**
 * The code the command exits with, as a shell reports a process that `stop` ended.
 *
 * @param stop - What stopped the command first, or `undefined` when nothing did.
 * @param code - The code the command would exit with had nothing stopped it.
 * @returns `code` when nothing stopped the command, 128 plus the number of the signal that did,
 *   128 plus `SIGPIPE`'s number when stdout's or stderr's reader went away, and 1 when a write to
 *   either failed otherwise.
 */
function stoppedCode(stop: Stop | undefined, code: number): number {
  if (stop === undefined) return code;
  if ("signal" in stop) return SIGNAL_EXIT_BASE + SIGNAL_NUMBERS[stop.signal];
  return closedPipe(stop.error) ? SIGNAL_EXIT_BASE + SIGNAL_NUMBERS.SIGPIPE : 1;
}

/**
 * Reads the command line and runs what it asks for.
 *
 * @param args - The command's arguments, without the runtime and the script.
 * @param context - The streams, the working directory, the stop signal and the child functions.
 * @returns The action's code, 0 when `--help` or `--version` printed, and 2 when the command
 *   line, the config or the selection is wrong, which it prints.
 * @throws {Error} An error that is not a {@link ConfigError}, such as one reading the package's
 *   `package.json`.
 */
async function perform(args: readonly string[], context: Context): Promise<number> {
  try {
    const parser = commandLine(await packageVersion(), context.stdout, context.colors);
    const command = parseCommand(args, parser);
    const actions = { run: measure, list, once };
    return await actions[command.mode](command, context);
  } catch (error) {
    context.progress.stop();
    // Commander ends a run that printed the help or the version with an error of exit code 0.
    if (isInstance(error, CommanderError)) return 0;
    if (!isInstance(error, ConfigError)) throw error;
    printError(context.stderr, error, context.colors.stderr);
    return 2;
  }
}

/**
 * Runs the `repset` command. It sets no `process.exitCode` and never exits the process, so the
 * caller decides when to end it and stdout drains first.
 *
 * A signal or a failed write to stdout or stderr stops the run: the running child is killed, no
 * other case starts, nothing more goes to the failed stream, and the report file still gets the
 * finished results.
 *
 * @param args - The command's arguments, without the runtime and the script.
 * @param io - The working directory, the streams, the signal source and the child functions; the
 *   process's own by default.
 * @returns 0 when every selected case ran or `--help` or `--version` printed, 1 when one failed,
 *   the last report write failed or a write to stdout or stderr failed with an error other than
 *   `EPIPE`, 2 when the command line, the config or the selection is wrong, 130, 143 or 129 when
 *   `SIGINT`, `SIGTERM` or `SIGHUP` interrupted it, and 141 when stdout's or stderr's reader went
 *   away. The first of a signal, a failed write to stdout and a failed write to stderr sets the
 *   code, even when a wrong selection or config follows it.
 * @throws {Error} An error that is not a {@link ConfigError}, such as one reading the package's
 *   `package.json`.
 */
export async function main(args: readonly string[], io: CommandIo = {}): Promise<number> {
  const rawStderr = io.stderr ?? process.stderr;
  const rawStdout = io.stdout ?? process.stdout;
  // Judged before the command line is checked, so a usage error honors --no-color too.
  const colors = streamColors(args, rawStdout, rawStderr);
  const controller = new AbortController();
  let stop: Stop | undefined;
  const stopWith = (cause: Stop): void => {
    stop ??= cause;
    controller.abort();
  };
  const listeners = SIGNALS.map((signal) => {
    const listener = (): void => {
      stopWith({ signal });
    };
    return [signal, listener] as const;
  });
  const signals = io.signals ?? process;
  for (const [signal, listener] of listeners) signals.on(signal, listener);
  const guard = (stream: WatchedOutput): GuardedOutput =>
    guardOutput(stream, (error) => {
      stopWith({ error });
    });
  const stdout = guard(rawStdout);
  const stderr = guard(rawStderr);
  const progress = progressOn(stderr.output, colors.stderr);
  let code: number;
  try {
    try {
      code = await perform(args, {
        cwd: io.cwd ?? process.cwd(),
        stdout: stdout.output,
        stderr: stderr.output,
        colors,
        signal: controller.signal,
        progress,
        findRuntime: io.findRuntime ?? realFindRuntime,
        startChild: io.startChild ?? realStartChild,
      });
    } finally {
      for (const [signal, listener] of listeners) signals.off(signal, listener);
      // Even on a crash: a write still in flight may yet fail, and its error needs the listener.
      await stdout.close();
    }
    const failure = stdout.failure();
    if (failure !== undefined && !closedPipe(failure)) {
      const named = "code" in failure ? String(failure.code) : failure.message;
      stderr.output.write(errorLine(`cannot write to stdout: ${named}`, colors.stderr));
    }
  } finally {
    // Closed last: the line naming stdout's failure is stderr's last write. Still listened to, as
    // the caller writes a crash report to stderr when this throws.
    await stderr.close(true);
  }
  return stoppedCode(stop, code);
}
