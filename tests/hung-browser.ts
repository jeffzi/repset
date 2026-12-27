import childProcess, { type ChildProcess, type SpawnOptions } from "node:child_process";

/** How long a hung browser runs before it ends by itself, so a failed test leaves no process behind. */
const LINGER_MS = 60_000;

/**
 * Hands each browser Playwright starts in this process to `started`.
 *
 * @param started - Receives each browser's process.
 * @param options - With `hang`, a Node process that never answers starts in the browser's place, on
 *   the pipes Playwright opened for it.
 * @returns The function that undoes this.
 */
export function interceptBrowsers(
  started: (browser: ChildProcess) => void,
  { hang }: { readonly hang: boolean },
): () => void {
  const { spawn } = childProcess;
  const intercepted = (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess => {
    if (!args.includes("--remote-debugging-pipe")) return spawn(command, args, options);
    const browser = hang
      ? spawn(process.execPath, ["-e", `setTimeout(() => 0, ${String(LINGER_MS)})`], options)
      : spawn(command, args, options);
    started(browser);
    return browser;
  };
  Object.assign(childProcess, { spawn: intercepted });
  return () => {
    Object.assign(childProcess, { spawn });
  };
}
