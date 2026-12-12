import { spawnSync, type SpawnSyncReturns } from "node:child_process";

import { KILL_AFTER_MS } from "./spawn-limits.js";

interface RunOptions {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdio?: readonly ("ignore" | "pipe")[];
  /** How long the command may run, in milliseconds: {@link KILL_AFTER_MS} by default. */
  readonly timeout?: number;
}

/**
 * Runs a command to its end, killing one that never exits: Vitest's own timeout cannot interrupt a
 * test that waits on `spawnSync`.
 *
 * @param command - The executable.
 * @param args - Its arguments.
 * @param options - Where and how it runs.
 * @returns How the command exited and what it printed.
 * @throws The spawn's own error, as when the command cannot start or ran past its timeout.
 */
export function runToEnd(
  command: string,
  args: readonly string[],
  { cwd, env = process.env, stdio = ["pipe", "pipe", "pipe"], timeout = KILL_AFTER_MS }: RunOptions,
): SpawnSyncReturns<string> {
  const run = spawnSync(command, args, {
    cwd,
    env,
    stdio: [...stdio],
    encoding: "utf8",
    timeout,
    // repset handles SIGTERM, so a hung one outlives the default signal.
    killSignal: "SIGKILL",
  });
  if (run.error !== undefined) throw run.error;
  return run;
}
