import { spawnSync } from "node:child_process";

import { KILL_AFTER_MS } from "./spawn-limits.js";

/** `CI` values that mean "not a CI runner", compared lowercased. */
const NOT_CI: ReadonlySet<string> = new Set(["", "false", "0"]);

/** Whether the real-Bun cases must run: Bun is installed, or `ci` marks a CI runner, which unset, empty, `false` and `0` do not. */
export function requiresRealBun(bunInstalled: boolean, ci: string | undefined): boolean {
  return bunInstalled || (ci !== undefined && !NOT_CI.has(ci.toLowerCase()));
}

/** Whether spawning `bun` found an executable: a broken install counts, so its cases fail instead of being skipped. */
export function bunExecutableFound(spawnResult: { error?: Error | undefined }): boolean {
  const { error } = spawnResult;
  const missingExecutable = error !== undefined && "code" in error && error.code === "ENOENT";
  return !missingExecutable;
}

/** Whether this machine must run the real-Bun cases, from spawning `bun --version` and the `CI` environment variable. */
export function requiresRealBunHere(): boolean {
  const bunInstalled = bunExecutableFound(
    spawnSync("bun", ["--version"], { timeout: KILL_AFTER_MS, killSignal: "SIGKILL" }),
  );
  return requiresRealBun(bunInstalled, process.env["CI"]);
}
