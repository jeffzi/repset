/**
 * How a command a script runs ended, the errors that name a command that could not start, and
 * running a child without blocking the event loop, which the scripts share for every command they
 * run, such as git, oxfmt and repset.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";

import { howItEnded } from "../src/child-result.js";
import { property } from "../src/utils.js";

/** How a run ended: its exit status, and the signal that killed it, absent or `null` if none. */
export interface RunEnd {
  readonly status: number | null;
  readonly signal?: NodeJS.Signals | null;
}

/** How a `spawnSync` run ended: its exit status and signal, and the error it reported, if any. */
export interface SpawnEnd extends RunEnd {
  readonly error?: Error | undefined;
}

/** How one child process ended and what it printed on stdout. */
export interface ChildRun extends RunEnd {
  readonly stdout: string;
}

/** How a command ended and what it printed to each stream. */
export interface CommandRun extends ChildRun {
  readonly stderr: string;
}

/**
 * Says how a run that did not end cleanly ended.
 *
 * @param subject - What ran, as the sentence's subject.
 * @param end - The run's exit status and signal.
 * @returns `<subject> was killed by <signal>`, or `<subject> exited with status <status>`.
 */
export function howRunEnded(subject: string, end: RunEnd): string {
  return howItEnded(subject, { kind: "exit", code: end.status, signal: end.signal ?? null });
}

/**
 * Says why a spawn failed: the command could not start, or `spawnSync` stopped it because it printed
 * more than its buffer holds.
 *
 * @param subject - What the spawn runs, as a sentence's subject.
 * @param error - The error the spawn reported.
 * @returns The sentence, which ends with `error`'s message.
 */
function spawnFailure(subject: string, error: Error): string {
  const reason =
    property(error, "code") === "ENOBUFS"
      ? "printed more than spawnSync's buffer holds and was stopped"
      : "cannot start";
  return `${subject} ${reason}: ${error.message}`;
}

/**
 * Throws a spawn failure as an error naming what failed: a command that cannot start, such as a
 * missing executable, or one `spawnSync` stopped because it printed more than its buffer holds.
 *
 * @param subject - What the spawn runs, as a sentence's subject.
 * @param error - The error `spawnSync` reported, if any.
 * @throws Error naming `subject` and holding `error`'s message when `error` is set, saying the
 *   command printed past the buffer when `error`'s code is `ENOBUFS`, and that it cannot start
 *   otherwise.
 */
export function throwSpawnError(subject: string, error: Error | undefined): void {
  if (error !== undefined) throw new Error(spawnFailure(subject, error), { cause: error });
}

/**
 * Says why a `spawnSync` run that did not end cleanly failed, without throwing. The spawn error
 * comes first: `spawnSync` kills a command that overflows its buffer, and that signal is not why it
 * failed.
 *
 * @param subject - What ran, as the sentence's subject.
 * @param end - The run's exit status and signal, and the error `spawnSync` reported, if any.
 * @returns `<subject> cannot start: <message>` when the command could not start,
 *   `<subject> printed more than spawnSync's buffer holds and was stopped: <message>` when it
 *   overflowed the buffer, and how it ended, as {@link howRunEnded} says, when no error was reported.
 */
export function runFailure(subject: string, end: SpawnEnd): string {
  return end.error === undefined ? howRunEnded(subject, end) : spawnFailure(subject, end.error);
}

/**
 * Runs `command` in `cwd` with `args`, its stderr going to this process's.
 *
 * @param subject - What runs, as a sentence's subject, which the error for a command that cannot
 *   start names.
 * @param command - The executable to run.
 * @param args - The executable's arguments.
 * @param options - The working directory, and the complete environment the command runs with.
 * @returns How the run ended and what it printed on stdout.
 * @throws Error naming `subject` when the command cannot start or prints more than its output
 *   buffer holds.
 */
export function spawnChild(
  subject: string,
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): ChildRun {
  const run = spawnSync(command, args, {
    ...options,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  throwSpawnError(subject, run.error);
  return run;
}

/**
 * Waits for a child started without blocking the event loop, so a signal is heard while it runs.
 *
 * @param subject - What the child runs, as a sentence's subject.
 * @param child - The child just spawned.
 * @returns How the child ended, once it ends and its streams close.
 * @throws Error naming `subject` when the child cannot start.
 */
export function runEndOf(subject: string, child: ChildProcess): Promise<RunEnd> {
  return new Promise((resolveEnd, reject) => {
    child.once("error", (error) => {
      reject(new Error(spawnFailure(subject, error), { cause: error }));
    });
    child.once("close", (status, signal) => {
      resolveEnd({ status, signal });
    });
  });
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
  return runEndOf(name, spawn(executable, args, { env, stdio: ["ignore", "ignore", "inherit"] }));
}
