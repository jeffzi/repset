import { spawnSync, type SpawnSyncReturns } from "node:child_process";

import { KILL_AFTER_MS } from "./spawn-limits.js";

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
