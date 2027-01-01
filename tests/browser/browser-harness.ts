import { type ChildProcess, execFile } from "node:child_process";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { onTestFinished } from "vitest";

import { parsedJson } from "../../scripts/read-report.js";
import type { ChildRequest } from "../../src/child-protocol.js";
import type { Outcome, StartOptions } from "../../src/children.js";
import type { RuntimeEntry } from "../../src/measure/runtime.js";
import { property } from "../../src/utils.js";
import { browserFound, startFrom } from "../child-start.js";
import { measureRequest } from "../fake-children.js";
import { pageFixture, ROOT } from "../fixture-path.js";
import { interceptBrowsers } from "../hung-browser.js";
import { positionIn } from "../source-position.js";
import { temporaryProject } from "../temporary-dir.js";

const run = promisify(execFile);

/** The built page entry: a page cannot load `src/`, whose imports name `.js` files. */
const PAGE_ENTRY = join(ROOT, "dist", "page.js");

const PLAYWRIGHT_DIR = join(ROOT, "node_modules", "playwright-core");

/** The JSON file at `path`, parsed and left unchecked. */
export function jsonAt(path: string): unknown {
  return parsedJson(readFileSync(path, "utf8"), path);
}

export const PLAYWRIGHT_VERSION: unknown = property(
  jsonAt(join(PLAYWRIGHT_DIR, "package.json")),
  "version",
);

/** The build of the browser `name` the installed `playwright-core` pins; throws when it lists none. */
export function pinnedBuild(name: string): { revision: string; browserVersion: string } {
  const listed = property(jsonAt(join(PLAYWRIGHT_DIR, "browsers.json")), "browsers");
  const entries: unknown[] = Array.isArray(listed) ? listed : [];
  const build = entries.find((entry) => property(entry, "name") === name);
  const revision = property(build, "revision");
  const browserVersion = property(build, "browserVersion");
  if (typeof revision !== "string" || typeof browserVersion !== "string")
    throw new Error(`no ${name} in browsers.json`);
  return { revision, browserVersion };
}

/** How often a test that waits for a process to start or exit looks for it. */
export const POLL_MS = 50;

/**
 * How soon a call stopped while its browser hangs must return on a slow machine. It is well under the
 * timeout of `LOOKUP` in `child-start.ts`, which a call that waits for the launch to end runs into.
 */
export const HUNG_STOP_MS = 15_000;

/** How long a process may take to disappear once it was killed. */
export const GONE_WITHIN_MS = 5000;

/** The host the page server listens on, which a stack must not name. */
const SERVER_HOST = "127.0.0.1";

/** A once request on the page fixture `name`'s case `id`. */
export function onceOf(name: string, id: string): ChildRequest {
  return { mode: "once", file: pageFixture(name), id };
}

/** A list request on the page fixture `name`. */
export function listOf(name: string): ChildRequest {
  return { mode: "list", file: pageFixture(name) };
}

/** The URL, line and column a stack gives for the first `marker` in `file`. */
export function placeIn(file: string, marker: string): string {
  const { line, column } = positionIn(readFileSync(file, "utf8"), marker);
  return `${pathToFileURL(file).href}:${String(line)}:${String(column)}`;
}

/** A measure request on the page fixture `name`'s case `id`, short enough for a test. */
export function measureOf(name: string, id: string): ChildRequest {
  return { ...measureRequest(pageFixture(name), id), minTime: 20, minSamples: 8 };
}

/** Whether `text` names `source` and not the page server's address, as `{ source, server }`. */
export function sourceAndServer(
  text: string | null | undefined,
  source: string,
): { source: boolean | undefined; server: boolean | undefined } {
  return { source: text?.includes(source), server: text?.includes(SERVER_HOST) };
}

/** How a failure names `file` and, when one is given, the module that imported it. */
export function loadOf(file: string, importer?: string): string {
  return importer === undefined
    ? `cannot load ${file}`
    : `cannot load ${file}, imported from ${importer}`;
}

/** The bytes a listing with every process's environment may take: well over Node's limit of 1 MiB. */
const MAX_LISTING_BYTES = 64 * 1024 * 1024;

/**
 * Lists the processes of the system.
 *
 * @param options - What the listing shows.
 * @param options.withEnvironment - Ends each line with the process's environment, except on Windows.
 * @returns The lines of the process listing, each process as `<pid> <parent pid> <command>`. On
 *   Windows, the command is the process's name and executable path.
 * @throws If the listing command fails or its output exceeds the buffer limit.
 */
export async function processLines({ withEnvironment = false } = {}): Promise<string[]> {
  const { stdout } =
    process.platform === "win32"
      ? await run("powershell", [
          "-NoProfile",
          "-Command",
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.ExecutablePath)" }',
        ])
      : await run("ps", [withEnvironment ? "axe" : "ax", "-ww", "-o", "pid=,ppid=,command="], {
          maxBuffer: MAX_LISTING_BYTES,
        });
  return stdout.split("\n");
}

/** Sends `signal` to `pid`: `false` when it has already exited; any other failure throws. */
function signalled(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (property(error, "code") !== "ESRCH") throw error;
    return false;
  }
}

/** Kills `pid`, unless it has already exited. */
export function killUnlessGone(pid: number): void {
  signalled(pid, "SIGKILL");
}

/** The browsers this process starts until the test ends, which then kills those still running. */
export function browsersStarted(options: {
  readonly hang: boolean;
  readonly onStart?: () => void;
}): readonly ChildProcess[] {
  const browsers: ChildProcess[] = [];
  const restore = interceptBrowsers((browser) => {
    browsers.push(browser);
    options.onStart?.();
  }, options);
  onTestFinished(() => {
    restore();
    for (const browser of browsers) browser.kill("SIGKILL");
  });
  return browsers;
}

/** Whether `browser` has exited, as this process sees it. */
export function hasExited(browser: ChildProcess): boolean {
  return browser.exitCode !== null || browser.signalCode !== null;
}

/** Whether the process `pid` exists. */
export function isRunning(pid: number): boolean {
  return signalled(pid, 0);
}

/** Whether the system still runs `browser`, which Windows denies before this process hears of its exit. */
export function stillRuns({ pid }: ChildProcess): boolean {
  return pid !== undefined && isRunning(pid);
}

/** A browsers directory whose file `executable` is a script printing `banana` on stderr and exiting 1. */
export function brokenBrowsersAt(executable: string): string {
  const dir = temporaryProject("repset-browsers-", {
    [executable]: "#!/bin/sh\necho banana >&2\nexit 1\n",
  });
  chmodSync(join(dir, executable), 0o755);
  return dir;
}

/** Runs `request` in a page of the browser `entry` names, from the built page entry. */
export async function inPageOf<R extends ChildRequest>(
  entry: RuntimeEntry,
  request: R,
  options: Partial<StartOptions> = {},
): Promise<Outcome<R["mode"]>> {
  return startFrom(await browserFound(entry), PAGE_ENTRY, request, options);
}
