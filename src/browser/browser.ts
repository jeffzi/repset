/**
 * The parent side of a browser page: finding the Chromium or WebKit build Playwright launches, or
 * the build repset lists for a Chromium milestone, and running one request in a fresh browser, page
 * and page server.
 *
 * `children` imports this module only when a run selects a browser, and this module imports
 * `playwright-core` only when it launches, so a run without a browser loads neither. It imports
 * `@puppeteer/browsers` only to find a milestone's build, so a run on plain `chromium` or `webkit`
 * never loads it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import type { BrowserPlatform } from "@puppeteer/browsers";
import type { Browser, BrowserType, CDPSession, LaunchOptions, Page } from "playwright-core";

import type { ChildError, ChildRequest } from "../child-protocol.js";
import { checkResult, howItEnded, isFailed, noResult } from "../child-result.js";
import type { FoundRuntime, LookupOptions, Outcome, StartOptions } from "../children.js";
import CHROMIUM_VERSIONS from "../chromium-versions.json" with { type: "json" };
import {
  functionBytes,
  PAGE_PROFILER,
  PROFILER_WANTED,
  RETAINED_SAMPLING,
  SAMPLING,
} from "../heap-profile.js";
import { SAMPLE_LOOP } from "../measure/memory-pairs.js";
import {
  type BrowserRuntime,
  entryMilestone,
  RUNTIME_NAMES,
  type RuntimeEntry,
} from "../measure/runtime.js";
import { ConfigError, MAX_TIMEOUT } from "../options.js";
import { OutputTail } from "../output-tail.js";
import { packageVersion } from "../run.js";
import { describe, property, thrownMessage } from "../utils.js";
import { type PageServer, startPageServer } from "./page-server.js";

/** The page entry, one directory up, with its extension: `page.js` built, `page.ts` from source. */
const PAGE_ENTRY = join(import.meta.dirname, "..", `page${extname(import.meta.filename)}`);

interface BrowserTraits {
  /** The build Playwright launches headless, as its install command names it. */
  readonly build: string;
  readonly args: string[];
  /** The start of its message for an import that failed because a module could not be fetched. */
  readonly failedImport: string;
}

const TRAITS: Readonly<Record<BrowserRuntime, BrowserTraits>> = {
  chromium: {
    build: "chromium-headless-shell",
    // Gives `measure` its collector.
    args: ["--js-flags=--expose-gc"],
    failedImport: "Failed to fetch dynamically imported module",
  },
  // No flag exposes WebKit's collector: see `exposeCollector`.
  webkit: { build: "webkit", args: [], failedImport: "Importing a module script failed." },
};

/**
 * Playwright handles none of these signals, so stopping stays repset's alone. On each of them it
 * would close the browser while repset stops the run, and on `SIGINT` it would then exit with 130,
 * racing the run's write of its interrupted report.
 */
const SIGNALS: LaunchOptions = {
  handleSIGINT: false,
  handleSIGTERM: false,
  handleSIGHUP: false,
};

/** Chrome for Testing's name for each platform `@puppeteer/browsers` detects. */
const DOWNLOAD_PLATFORMS: Readonly<Record<BrowserPlatform, string>> = {
  linux: "linux64",
  linux_arm: "linux-arm64",
  mac: "mac-x64",
  mac_arm: "mac-arm64",
  win32: "win32",
  win64: "win64",
};

/** Playwright's launch error for a build that is not installed, naming the path it looked at. */
const MISSING_BUILD = /Executable doesn't exist at (.+)$/mu;

/** The line of Playwright's launch error naming the process it started; an error without one started none. */
const LAUNCHED_PROCESS = /<launched> pid=(\d+)/u;

/** The flag Playwright starts either browser with, which tells its process from any other. */
const PIPE_FLAG = /^--(?:inspector|remote-debugging)-pipe$/u;

/** A position in a module the page server sent, as a stack names it: the URL, line and column. */
const SERVED_POSITION = /(https?:\/\/\S+):(\d+):(\d+)/gu;

interface BrowserBuild {
  readonly browser: BrowserRuntime;
  /** The `build` of its {@link TRAITS} for the one Playwright launches, or another build's path. */
  readonly executable: string;
}

interface Launched {
  readonly instance: Browser;
  /** Its process id, or `undefined` when Node did not report the start. */
  readonly pid: number | undefined;
}

type Bounded<T> =
  | { readonly kind: "done"; readonly value: T }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "timeout"; readonly timeout: number }
  | { readonly kind: "stopped" };

// ---------------------------------------------------------------------------
// Runtime lookup
// ---------------------------------------------------------------------------

/**
 * Finds a browser build by launching it once: the build Playwright launches, or the build repset
 * lists for the Chromium milestone `entry` names, installed under `.cache/puppeteer` in the home
 * directory.
 *
 * @param browser - The browser `entry` runs on.
 * @param entry - The entry to find: `chromium` or `webkit` for Playwright's build, or
 *   `chromium@<milestone>`.
 * @param options - How long the launch may take, and the stop signal that ends it.
 * @returns The build, as {@link startPage} takes it, and the version the browser reports, or
 *   `undefined` when the stop signal fired first.
 * @throws {@link ConfigError} When the milestone has no build for this system, naming the oldest
 *   milestone that has one, when the build is not installed, naming the command that installs it,
 *   when it does not start, with Playwright's reason, or when the launch runs past `timeout`.
 * @throws Error When repset lists no build for the milestone, when the installed package whose
 *   install command a missing build names has no readable version, or when the browser cannot be
 *   closed.
 */
export async function findBrowser(
  browser: BrowserRuntime,
  entry: RuntimeEntry,
  options: LookupOptions,
): Promise<FoundRuntime | undefined> {
  if (options.signal?.aborted === true) return undefined;
  const milestone = entryMilestone(entry);
  const executable =
    milestone === undefined ? TRAITS[browser].build : await milestoneBuild(milestone);
  const launching = launch({ browser, executable }, options.timeout);
  const ended = await bounded(launching, options);
  await closeAfter(ended, launching);
  if (ended.kind === "done") {
    return { entry, runtime: browser, executable, version: ended.value.instance.version() };
  }
  if (ended.kind === "stopped") return undefined;
  if (ended.kind === "timeout") {
    throw new ConfigError(
      `${RUNTIME_NAMES[browser]} did not start within its ${String(ended.timeout)} ms timeout`,
    );
  }
  throw await launchError(browser, ended.error);
}

/**
 * Finds the executable of the build repset lists for `milestone`.
 *
 * @param milestone - A milestone repset lists.
 * @returns The executable's path.
 * @throws {@link ConfigError} When the milestone has no build for this system, or its build is not
 *   installed.
 * @throws Error When repset lists no build for `milestone`, or when the installed
 *   `@puppeteer/browsers` has no readable version.
 */
async function milestoneBuild(milestone: number): Promise<string> {
  const listed = CHROMIUM_VERSIONS.find((version) => version.milestone === milestone);
  if (listed === undefined) throw new Error(`repset lists no build for Chromium ${milestone}`);
  const browsers = await import("@puppeteer/browsers");
  const platform = browsers.detectBrowserPlatform();
  const download = platform === undefined ? undefined : DOWNLOAD_PLATFORMS[platform];
  if (platform === undefined || download === undefined || !listed.platforms.includes(download)) {
    throw new ConfigError(noBuildText(milestone, download));
  }
  const directory = join(homedir(), ".cache", "puppeteer");
  const executable = browsers.computeExecutablePath({
    browser: browsers.Browser.CHROMEHEADLESSSHELL,
    buildId: listed.build,
    cacheDir: directory,
    platform,
  });
  if (existsSync(executable)) return executable;
  const version = await installedVersion("@puppeteer/browsers");
  throw new ConfigError(
    `the build of Chromium ${milestone} is not installed at ${executable}: install it with npx @puppeteer/browsers@${version} install chrome-headless-shell@${listed.build} --path "${directory}"`,
  );
}

/** Says that Chromium `milestone` has no build for this system, naming the oldest listed milestone that has one. */
function noBuildText(milestone: number, download: string | undefined): string {
  const system = `${process.platform} on ${process.arch}`;
  const withBuild =
    download === undefined
      ? []
      : CHROMIUM_VERSIONS.filter(({ platforms }) => platforms.includes(download)).map(
          (version) => version.milestone,
        );
  const oldest =
    withBuild.length === 0
      ? "no milestone repset lists has one"
      : `the oldest milestone with one is ${Math.min(...withBuild)}`;
  return `Chromium ${milestone} has no build for ${system}: ${oldest}`;
}

// ---------------------------------------------------------------------------
// Running a request in a page
// ---------------------------------------------------------------------------

/**
 * Runs one request in a fresh browser and page, which a fresh page server feeds the benchmark file.
 *
 * @param build - The build to launch, as {@link findBrowser} found it.
 * @param request - What the page is asked to do.
 * @param options - The request's timeout, the caller's stop signal, and the file the page imports
 *   in place of the page entry.
 * @returns The page's result or its own failure, a failure in phase `child` when the page gave no
 *   result that answers `request`, the browser could not start or died, or the request ran past
 *   `timeout`, or a stop when `signal` fired. Each carries the last bytes the page logged and of the
 *   errors nothing caught in it. An import that failed in `load` carries the page server's reasons
 *   when it could not send a module, and every stack names source files by their `file:` URL.
 * @throws Error When the page server cannot start, or the browser cannot be closed.
 */
export async function startPage<R extends ChildRequest>(
  build: BrowserBuild,
  request: R,
  options: StartOptions,
): Promise<Outcome<R["mode"]>> {
  const tail = new OutputTail();
  if (options.signal?.aborted === true) return { status: "stopped", output: tail.text() };
  const entry = options.entry ?? PAGE_ENTRY;
  const { browser } = build;
  const asked = Promise.withResolvers<undefined>();
  const server = await startPageServer({
    file: request.file,
    cwd: process.cwd(),
    browser,
    entry,
    mayLoad: asked.promise,
  });
  const launching = launch(build, options.timeout);
  try {
    const answering = answered({ browser, launching, server, asked, entry, request, tail });
    const ended = await bounded(answering, options);
    // Closed before the outcome is built, so a timeout or a stop has ended the page's work first.
    await closeAfter(ended, launching);
    return pageOutcome(ended, request, { browser, server }, tail.text());
  } finally {
    await server.close();
  }
}

/**
 * How long past the caller's timeout Playwright's own launch timeout ends a launch that hangs. The
 * caller's bound must end the wait first, so a timeout reads as one; Playwright's only frees the
 * launch afterwards.
 */
const LAUNCH_GRACE_MS = 1000;

/**
 * Launches a build headless; Playwright gives up {@link LAUNCH_GRACE_MS} after `timeout` milliseconds,
 * or after {@link MAX_TIMEOUT} when that sum would pass it, since a longer timer fires after 1 ms.
 *
 * Playwright names a browser's process only when its launch fails, so the process is read from the
 * event Node publishes for each one it starts. Two launches can overlap, so each keeps only the
 * processes started in its own async context.
 *
 * @param build - The build.
 * @param timeout - How long the caller waits for the launch, in milliseconds.
 * @returns The browser and its process id.
 * @throws Error What Playwright throws when the build is missing, does not start or runs past its
 *   own timeout.
 */
async function launch({ browser, executable }: BrowserBuild, timeout: number): Promise<Launched> {
  const playwright: Readonly<Record<BrowserRuntime, BrowserType>> = await import("playwright-core");
  const { build, args } = TRAITS[browser];
  const context = new AsyncLocalStorage<ChildProcess[]>();
  const processes: ChildProcess[] = [];
  const onStart = (message: unknown): void => {
    const started = property(message, "process");
    if (started instanceof ChildProcess) context.getStore()?.push(started);
  };
  subscribe("child_process", onStart);
  try {
    const instance = await context.run(processes, async () =>
      playwright[browser].launch({
        ...SIGNALS,
        args,
        ...(executable === build ? {} : { executablePath: executable }),
        timeout: Math.min(timeout + LAUNCH_GRACE_MS, MAX_TIMEOUT),
      }),
    );
    // Node publishes the event before the process has its arguments and its id, so they are read only
    // now that the launch is over.
    const own = processes.findLast(({ spawnargs }) => spawnargs.some((arg) => PIPE_FLAG.test(arg)));
    return { instance, pid: own?.pid };
  } finally {
    unsubscribe("child_process", onStart);
  }
}

/**
 * How long a stopped call waits for its browser to close, a launch still in flight included. A normal
 * launch and close take about 0.1 s on an idle laptop, so this leaves a loaded machine 50 times that
 * to have the browser gone when the call returns. It is not set higher because a person who
 * presses Ctrl-C while a launch hangs waits all of it.
 */
const STOP_GRACE_MS = 5000;

/**
 * Closes the browser a launch started, once the wait on it ended. After a stop it returns within
 * {@link STOP_GRACE_MS}: a launch still hanging then is closed in the background if it settles, and
 * Playwright kills its process when this one exits.
 *
 * @param ended - How the wait on the browser ended.
 * @param launching - The launch.
 * @throws Error When the browser cannot be closed.
 */
async function closeAfter(ended: Bounded<unknown>, launching: Promise<Launched>): Promise<void> {
  const closing = closeLate(launching);
  if (ended.kind !== "stopped") {
    await closing;
    return;
  }
  const closed = await bounded(closing, { timeout: STOP_GRACE_MS });
  if (closed.kind === "failed") throw closed.error;
}

/**
 * How long a browser has to close before it is killed. On Linux, WebKit does not close while its page
 * is stuck in a loop, as after a case that timed out: it took 10 s in a container and past the 30 s
 * Playwright waits on a CI runner. The request has ended by then, so a kill loses nothing, and
 * Playwright still removes the browser's temporary directories. Otherwise a close takes about 0.1 s.
 */
const CLOSE_GRACE_MS = 1000;

/**
 * Closes the browser a launch started, once the launch settled, and waits until it is gone. One that
 * has not closed within {@link CLOSE_GRACE_MS} is killed. A launch that failed can leave its process
 * running, which is killed and waited on for up to {@link KILL_WAIT_MS}.
 *
 * @param launching - The launch.
 * @throws Error When the browser cannot be closed.
 */
async function closeLate(launching: Promise<Launched>): Promise<void> {
  let launched: Launched;
  try {
    launched = await launching;
  } catch (error) {
    await killLaunched(error);
    return;
  }
  const { instance, pid } = launched;
  if (!instance.isConnected()) return;
  const closing = instance.close();
  const closed = await bounded(closing, { timeout: CLOSE_GRACE_MS });
  if (closed.kind === "timeout" && pid !== undefined) killBrowser(pid);
  // After a close or a kill, this settles once Playwright removed its temporary directories.
  await closing;
}

/** How long to wait for a killed browser to be gone, so one the system cannot end does not hang the call. */
const KILL_WAIT_MS = 5000;

const KILL_POLL_MS = 5;

/**
 * Kills the process a failed launch started, if any, and waits up to {@link KILL_WAIT_MS} until it is
 * gone. Playwright reports the failure at once but gives a hung process 30 s to close by itself.
 *
 * @param error - What the launch threw.
 */
async function killLaunched(error: unknown): Promise<void> {
  const launched = LAUNCHED_PROCESS.exec(thrownMessage(error));
  if (launched === null) return;
  const pid = Number(launched[1]);
  killBrowser(pid);
  // The process, not its group: macOS refuses to signal a group whose processes have all exited but
  // are not reaped yet, which would read as gone too early.
  const deadline = performance.now() + KILL_WAIT_MS;
  while (signalled(pid, 0) && performance.now() < deadline) await delay(KILL_POLL_MS);
}

/**
 * Kills a browser. Playwright starts it as the leader of its own process group, so the helpers in
 * that group die with it. The others, as WebKit's on macOS, exit once the browser is gone. Windows
 * has no process groups, so there only the browser itself is killed.
 *
 * @param pid - The browser's process id.
 */
function killBrowser(pid: number): void {
  signalled(process.platform === "win32" ? pid : -pid, "SIGKILL");
}

/**
 * Sends `signal` to a browser this process started.
 *
 * @param target - The browser's process id, or its negative for the whole process group.
 * @param signal - The signal, or 0 to only look whether the target exists.
 * @returns Whether the target took it; `false` when it has already exited.
 */
function signalled(target: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(target, signal);
  } catch {
    // The browser runs as this user, so a refusal only ever means there is no process left to signal.
    return false;
  }
}

/** The browser a request's page runs in, and the server that feeds it the benchmark file and the page entry. */
interface ServedPage {
  readonly browser: BrowserRuntime;
  readonly server: PageServer;
}

interface PageRun extends ServedPage {
  readonly launching: Promise<Launched>;
  /** Lets the server send the blank page, once the page has asked for it. */
  readonly asked: PromiseWithResolvers<undefined>;
  readonly entry: string;
  readonly request: ChildRequest;
  /** Keeps what the page logs and the errors nothing caught in it. */
  readonly tail: OutputTail;
}

/**
 * Runs the request in a page of the launched browser.
 *
 * @param run - The browser, its launch, the page server, the page entry, the request and the output
 *   tail.
 * @returns What the page answered, unchecked.
 * @throws Error When the browser could not start or died, when the page could not be opened, when the
 *   collector or the heap profiler could not be exposed to it, or when the page entry fails to load.
 */
async function answered(run: PageRun): Promise<unknown> {
  const { browser, launching, server, asked, entry, request, tail } = run;
  const page = await (await launching).instance.newPage();
  page.on("console", (message) => {
    tail.add(`${message.text()}\n`);
  });
  page.on("pageerror", (error) => {
    tail.add(`${sourceStack(error.stack ?? error.message, server)}\n`);
  });
  if (browser === "webkit") await exposeCollector(page);
  // The answer's isolation headers make WebKit move the page to another process. In every load that
  // hung, that move came before the first process reported its request, and WebKit cancelled the load
  // without starting it again. So the answer waits for that report.
  page.once("request", () => {
    asked.resolve(undefined);
  });
  await page.goto(server.origin);
  // An expression, not a function: Playwright sends a function's source to the page, and a
  // coverage tool's counters inside it name variables the page does not have.
  const args = `${JSON.stringify(request)}, ${JSON.stringify(server.urlOf(request.file))}`;
  const inEntry = async (call: string): Promise<unknown> =>
    page.evaluate<unknown>(
      `import(${JSON.stringify(server.urlOf(entry))}).then((entry) => entry.${call})`,
    );
  const answer = await inEntry(`answerPage(${args})`);
  if (answer !== PROFILER_WANTED) return answer;
  await exposeProfiler(page);
  return inEntry("finishAnswer()");
}

/**
 * Exposes WebKit's collector to the page as `gc`, the global that V8's `--expose-gc` flag defines.
 *
 * Only the parent can ask WebKit for a collection, so the page's `gc` answers later. WebKit has no
 * minor collection to ask for on its own, so a call for one collects nothing.
 *
 * @param page - The page, before it loads.
 * @throws Error When the function cannot be exposed.
 */
async function exposeCollector(page: Page): Promise<void> {
  await page.exposeFunction("gc", async (options: unknown) => {
    if (property(options, "type") !== "minor") await page.requestGC();
  });
}

/**
 * Exposes the page's sampling heap profiler to it as {@link PAGE_PROFILER}, driven over a DevTools
 * session, for the memory pass that runs in the page.
 *
 * Call it only once timing is over: the session and the function it adds to the page can move the
 * timings of the case.
 *
 * @param page - The page, waiting to start the memory pass.
 * @throws Error When the session cannot be opened or the function cannot be exposed.
 */
async function exposeProfiler(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await page.exposeFunction(PAGE_PROFILER, async (action: unknown) =>
    profilerStep(session, action),
  );
}

/**
 * Starts or stops the sampling heap profiler, as the page asks.
 *
 * @param session - The page's DevTools session.
 * @param action - `allocated` or `retained` to start sampling with those options, `stop` to stop.
 * @returns The bytes `functionBytes` counts for the pass's sample loop on a stop, `null` on a start.
 * @throws Error When the action is none of those, or the profiler refuses the step, or TypeError
 *   when its profile holds no tree of nodes naming their function.
 */
async function profilerStep(session: CDPSession, action: unknown): Promise<number | null> {
  switch (action) {
    case "allocated":
      await session.send("HeapProfiler.startSampling", SAMPLING);
      return null;
    case "retained":
      await session.send("HeapProfiler.startSampling", RETAINED_SAMPLING);
      return null;
    case "stop": {
      const { profile } = await session.send("HeapProfiler.stopSampling");
      return functionBytes(profile, SAMPLE_LOOP);
    }
    default:
      throw new Error(`the heap profiler takes no action ${describe(action)}`);
  }
}

/**
 * Runs `work` until it settles, `timeout` passes or the stop signal fires.
 *
 * @param work - The work; it keeps running when the bound ends the wait first.
 * @param options - How long to wait, and the stop signal that ends the wait.
 * @returns How the work ended, or which bound came first.
 */
async function bounded<T>(work: Promise<T>, options: LookupOptions): Promise<Bounded<T>> {
  const { timeout, signal } = options;
  const cut = Promise.withResolvers<Bounded<T>>();
  const timer = setTimeout(cut.resolve, timeout, { kind: "timeout", timeout });
  const stop = (): void => {
    cut.resolve({ kind: "stopped" });
  };
  if (signal?.aborted === true) stop();
  signal?.addEventListener("abort", stop, { once: true });
  const settled = work.then(
    (value): Bounded<T> => ({ kind: "done", value }),
    (error: unknown): Bounded<T> => ({ kind: "failed", error }),
  );
  try {
    return await Promise.race([settled, cut.promise]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

// ---------------------------------------------------------------------------
// Building the outcome
// ---------------------------------------------------------------------------

/**
 * Builds the outcome of a request the page ran.
 *
 * @param ended - How the request ended.
 * @param request - The request.
 * @param served - The browser, and the page server, whose failures and source positions the outcome
 *   reads.
 * @param output - The tail of what the page logged.
 * @returns A stop; the page's result; its own failure, with source stacks or, for an import that
 *   failed in `load`, the server's reasons; or a failure in phase `child` saying how the request
 *   ended.
 */
function pageOutcome<M extends ChildRequest["mode"]>(
  ended: Bounded<unknown>,
  request: ChildRequest & { readonly mode: M },
  served: ServedPage,
  output: string,
): Outcome<M> {
  if (ended.kind === "stopped") return { status: "stopped", output };
  if (ended.kind === "timeout") {
    return noResult(howItEnded("the page", ended), output);
  }
  if (ended.kind === "failed") {
    return noResult(
      `the page gave no answer: ${stripVTControlCharacters(thrownMessage(ended.error))}`,
      output,
    );
  }
  const read = checkResult(ended.value, request);
  if (typeof read === "string") return noResult(`the page gave no usable answer: ${read}`, output);
  if (!isFailed(read)) return { status: "ok", result: read, output };
  return { status: "failed", error: sourceError(read.error, served), output };
}

/**
 * Names source files in a failure the page answered with: a failed import takes the server's
 * reasons when it could not send a module, since the browser's own message does not name the source
 * file. Any other error is the benchmark file's own, even after an import it caught failed.
 *
 * @param error - The failure the page answered with.
 * @param served - The browser, and the page server, whose failure reasons and source positions are
 *   read.
 * @returns The failure with its stacks naming source files, or with the server's reasons as its
 *   message for an import that failed in `load`.
 */
function sourceError(error: ChildError, { browser, server }: ServedPage): ChildError {
  const reasons = server.failures;
  const importFailed =
    error.phase === "load" && error.message.startsWith(TRAITS[browser].failedImport);
  if (importFailed && reasons.length > 0) {
    return { ...error, message: reasons.join("\n"), stack: null };
  }
  const named = (stack: string | null): string | null =>
    stack === null ? null : sourceStack(stack, server);
  const { teardownError } = error;
  return {
    ...error,
    stack: named(error.stack),
    teardownError:
      teardownError === null ? null : { ...teardownError, stack: named(teardownError.stack) },
  };
}

/** `stack` with each position in a module the server sent replaced by its source file's `file:` URL, line and column. */
function sourceStack(stack: string, server: PageServer): string {
  return stack.replaceAll(
    SERVED_POSITION,
    (position, url: string, line: string, column: string) => {
      const located = server.locate(url, Number(line), Number(column));
      return located === undefined
        ? position
        : `${located.url}:${String(located.line)}:${String(located.column)}`;
    },
  );
}

// ---------------------------------------------------------------------------
// Launch errors
// ---------------------------------------------------------------------------

/**
 * Turns Playwright's launch error into the run's.
 *
 * @param browser - The browser that was launched.
 * @param error - What the launch threw.
 * @returns A `ConfigError` naming the install command when the build is not installed, or one
 *   carrying Playwright's reason.
 * @throws Error When the installed playwright-core's package.json cannot be read or holds no
 *   version.
 */
async function launchError(browser: BrowserRuntime, error: unknown): Promise<ConfigError> {
  const name = RUNTIME_NAMES[browser];
  const message = stripVTControlCharacters(thrownMessage(error));
  const missing = MISSING_BUILD.exec(message);
  if (missing === null)
    return new ConfigError(`${name} did not start: ${message}`, { cause: error });
  const version = await installedVersion("playwright-core");
  return new ConfigError(
    `the ${name} build playwright-core ${version} launches is not installed at ${missing[1] ?? ""}: install it with npx playwright-core@${version} install ${TRAITS[browser].build}`,
    { cause: error },
  );
}

/**
 * The installed version of a package, as its `package.json` holds it.
 *
 * @param name - The package's name.
 * @returns Its version.
 * @throws Error When its `package.json` cannot be read or holds no version.
 */
async function installedVersion(name: string): Promise<string> {
  return packageVersion(fileURLToPath(import.meta.resolve(`${name}/package.json`)));
}
