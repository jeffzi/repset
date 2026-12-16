import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { join } from "node:path";

import { ROOT } from "./fixture-path.js";
import { KILL_AFTER_MS } from "./spawn-limits.js";

/** The built command's entry. */
export const CLI_ENTRY = join(ROOT, "dist", "cli.js");

/** How the built command ended. */
export interface Ended {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunOptions {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  /** What each standard stream is: a number is a file descriptor open in this process. */
  readonly stdio?: (number | "ignore" | "pipe")[];
  /** How long the command may run, in milliseconds: {@link KILL_AFTER_MS} by default. */
  readonly timeout?: number;
}

/** Runs a command to its end, killing one that outlives its timeout, since Vitest's own cannot interrupt `spawnSync`; throws the spawn's own error. */
export function runToEnd(
  command: string,
  args: readonly string[],
  options: RunOptions,
): SpawnSyncReturns<string> {
  const run = spawnSync(command, args, {
    timeout: KILL_AFTER_MS,
    ...options,
    encoding: "utf8",
    // repset handles SIGTERM, so a hung one outlives the default signal.
    killSignal: "SIGKILL",
  });
  if (run.error !== undefined) throw run.error;
  return run;
}

/** Runs the built command with `args` to its end, from `cwd` (the repository root by default), with `env` added to its environment and `nodeFlags` given to Node. */
export function runCli(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly nodeFlags?: readonly string[];
  } = {},
): Ended {
  const { cwd = ROOT, env = {}, nodeFlags = [] } = options;
  const { status, stdout, stderr } = runToEnd(
    process.execPath,
    [...nodeFlags, CLI_ENTRY, ...args],
    { cwd, env: { ...process.env, ...env } },
  );
  return { code: status, stdout, stderr };
}
