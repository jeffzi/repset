/**
 * The parent side of a Chromium page: finding the browser build Playwright launches or the build
 * repset lists for a milestone, and running one request in a fresh browser, page and page server.
 *
 * `children` imports this module only when a run selects Chromium, and this module imports
 * `playwright-core` only when it launches, so a run without Chromium loads neither. It imports
 * `@puppeteer/browsers` only to find a milestone's build, so a run on plain `chromium` never loads
 * it.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import type { BrowserPlatform } from "@puppeteer/browsers";
import type { Browser, BrowserType, CDPSession, LaunchOptions, Page } from "playwright-core";

import type { ChildError, ChildRequest, Failed } from "../child-protocol.js";
import {
  checkResult,
  checkReturnedValue,
  howItEnded,
  isFailed,
  noResult,
} from "../child-result.js";
import type {
  FoundRuntime,
  LookupOptions,
  Outcome,
  OutcomeOf,
  ReturnedValueOutcome,
  StartOptions,
} from "../children.js";
import CHROMIUM_VERSIONS from "../chromium-versions.json" with { type: "json" };
import {
  functionBytes,
  isPageProfilerAction,
  PAGE_PROFILER,
  RETAINED_SAMPLING,
  SAMPLING,
} from "../heap-profile.js";
import { SAMPLE_LOOP } from "../measure/memory-pairs.js";
import { ConfigError, MAX_TIMEOUT } from "../options.js";
import { OutputTail } from "../output-tail.js";
import type { ReturnedValueRequest } from "../returned-value.js";
import { packageVersion } from "../run.js";
import { describe, thrownMessage } from "../utils.js";
import { type PageServer, startPageServer } from "./page-server.js";

/** The page entry, one directory up, with its extension: `page.js` built, `page.ts` from source. */
const PAGE_ENTRY = join(import.meta.dirname, "..", `page${extname(import.meta.filename)}`);

/** The entry of a page asked for a returned value, beside {@link PAGE_ENTRY}. */
const RETURNED_VALUE_ENTRY = join(
  import.meta.dirname,
  "..",
  `returned-value-page${extname(import.meta.filename)}`,
);

/** The browser build Playwright launches headless, as its install command names it. */
const BUILD = "chromium-headless-shell";

/**
 * Playwright handles none of these signals, so stopping stays repset's alone. On each of them it
 * would close the browser while repset stops the run, and on `SIGINT` it would then exit with 130,
 * racing the run's write of its interrupted report. `--expose-gc` gives `measure` its collector.
 */
const LAUNCH: LaunchOptions = {
  handleSIGINT: false,
  handleSIGTERM: false,
  handleSIGHUP: false,
  args: ["--js-flags=--expose-gc"],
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

/** A position in a module the page server sent, as a stack names it: the URL, line and column. */
const SERVED_POSITION = /(https?:\/\/[^\s()]+):(\d+):(\d+)/gu;

type Bounded<T> =
  | { readonly kind: "done"; readonly value: T }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "timeout"; readonly timeout: number }
  | { readonly kind: "stopped" };

// ---------------------------------------------------------------------------
// Runtime lookup
// ---------------------------------------------------------------------------

/**
 * Finds a Chromium build by launching it once: the build Playwright launches, or the build repset
 * lists for `milestone`, installed under `.cache/puppeteer` in the home directory.
 *
 * @param milestone - The milestone whose listed build to find, or `undefined` for Playwright's.
 * @param options - How long the launch may take, and the stop signal that ends it.
 * @returns The build, as {@link startPage} takes it, and the version the browser reports, or
 *   `undefined` when the stop signal fired first.
 * @throws {@link ConfigError} When the milestone has no build for this system, naming the oldest
 *   milestone that has one, when the build is not installed, naming the command that installs it,
 *   when it does not start, with Playwright's reason, or when the launch runs past `timeout`.
 * @throws Error When repset lists no build for `milestone`, or when the installed package whose
 *   install command a missing build names has no readable version.
 */
export async function findChromium(
  milestone: number | undefined,
  options: LookupOptions,
): Promise<FoundRuntime | undefined> {
  if (options.signal?.aborted === true) return undefined;
  const executable = milestone === undefined ? BUILD : await milestoneBuild(milestone);
  const launching = launch(executable, options.timeout);
  const ended = await bounded(launching, options);
  await closeLate(launching);
  if (ended.kind === "done")
    return { runtime: "chromium", executable, version: ended.value.version() };
  if (ended.kind === "stopped") return undefined;
  if (ended.kind === "timeout") {
    throw new ConfigError(`Chromium did not start within its ${String(ended.timeout)} ms timeout`);
  }
  throw await launchError(ended.error);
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
    `the build of Chromium ${milestone} is not installed at ${executable}: install it with npx @puppeteer/browsers@${version} install chrome-headless-shell@${listed.build} --path ${directory}`,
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
 * @param executable - The build to launch, as {@link findChromium} found it.
 * @param request - What the page is asked to do.
 * @param options - The request's timeout, the caller's stop signal, and the file the page imports
 *   in place of the page entry.
 * @returns The page's result or its own failure, a failure in phase `child` when the page gave no
 *   result that answers `request`, the browser could not start or died, or the request ran past
 *   `timeout`, or a stop when `signal` fired. Each carries the last bytes the page logged and of the
 *   errors nothing caught in it. A failure in `load` carries the page server's reasons when it
 *   could not send a module, and every stack names source files by their `file:` URL.
 * @throws Error When the page server cannot start.
 */
export async function startPage<R extends ChildRequest>(
  executable: string,
  request: R,
  options: StartOptions,
): Promise<Outcome<R["mode"]>> {
  const profiled = request.mode === "measure" && (request.memory || request.retained);
  const { entry = PAGE_ENTRY } = options;
  return runPage({ executable, entry, request, profiled }, options, (value) =>
    checkResult(value, request),
  );
}

/**
 * Runs one case once in a fresh browser and page and reads back what its body returned, as
 * {@link startPage} runs a request.
 *
 * @param executable - The build to launch, as {@link findChromium} found it.
 * @param request - The benchmark file and the case.
 * @param options - The request's timeout, the caller's stop signal, and the file the page imports
 *   in place of the page entry for returned values.
 * @returns The encoding of what the body returned or the reason there is none, or a failure or a
 *   stop as {@link startPage} gives them.
 * @throws Error When the page server cannot start.
 */
export async function startReturnedValuePage(
  executable: string,
  request: ReturnedValueRequest,
  options: StartOptions,
): Promise<ReturnedValueOutcome> {
  const { entry = RETURNED_VALUE_ENTRY } = options;
  return runPage({ executable, entry, request, profiled: false }, options, checkReturnedValue);
}

interface PageRequest {
  /** The file the page imports to answer the request. */
  readonly entry: string;
  readonly request: ChildRequest | ReturnedValueRequest;
  /** Whether the page reads its heap, and so needs the profiler exposed to it. */
  readonly profiled: boolean;
}

/**
 * Launches a browser and a page server, runs one request in a page, and closes both.
 *
 * @param run - The build to launch, the request, and the entry that answers it.
 * @param options - The request's timeout and the caller's stop signal.
 * @param check - Checks what the page answered, returning it or what was wrong with it.
 * @returns How the request ended.
 * @throws Error When the page server cannot start.
 */
async function runPage<T>(
  { executable, entry, request, profiled }: PageRequest & { readonly executable: string },
  options: StartOptions,
  check: (value: unknown) => T | Failed | string,
): Promise<OutcomeOf<T>> {
  const tail = new OutputTail();
  if (options.signal?.aborted === true) return { status: "stopped", output: tail.text() };
  const server = await startPageServer({ file: request.file, cwd: process.cwd(), entry });
  const launching = launch(executable, options.timeout);
  try {
    const ended = await bounded(
      answered({ launching, server, entry, request, profiled, tail }),
      options,
    );
    // Closed before the outcome is built, so a timeout or a stop has ended the page's work first.
    await closeLate(launching);
    return pageOutcome(ended, check, server, tail.text());
  } finally {
    await closeLate(launching);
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
 * When each launched browser is gone: Playwright says so once it removed the browser's profile
 * directory, which it also does, in the background, for a browser that died.
 */
const disconnections = new WeakMap<Browser, Promise<void>>();

/**
 * Launches a build headless; Playwright gives up {@link LAUNCH_GRACE_MS} after `timeout` milliseconds,
 * or after {@link MAX_TIMEOUT} when that sum would pass it, since a longer timer fires after 1 ms.
 *
 * @param executable - {@link BUILD} for the build Playwright launches, or another build's path.
 * @param timeout - How long the caller waits for the launch, in milliseconds.
 * @returns The browser.
 * @throws Error What Playwright throws when the build is missing, does not start or runs past its
 *   own timeout.
 */
async function launch(executable: string, timeout: number): Promise<Browser> {
  const playwright: { chromium: BrowserType } = await import("playwright-core");
  const browser = await playwright.chromium.launch({
    ...LAUNCH,
    ...(executable === BUILD ? {} : { executablePath: executable }),
    timeout: Math.min(timeout + LAUNCH_GRACE_MS, MAX_TIMEOUT),
  });
  disconnections.set(
    browser,
    new Promise((resolve) => {
      browser.once("disconnected", () => {
        resolve();
      });
    }),
  );
  return browser;
}

/** Closes the browser a launch started, once it settled, and waits until it is gone; a launch that failed left none. */
async function closeLate(launching: Promise<Browser>): Promise<void> {
  const browser = await launching.catch(() => undefined);
  if (browser === undefined) return;
  await browser.close();
  await disconnections.get(browser);
}

interface PageRun extends PageRequest {
  readonly launching: Promise<Browser>;
  /** Feeds the page the benchmark file and the entry that answers the request. */
  readonly server: PageServer;
  /** Keeps what the page logs and the errors nothing caught in it. */
  readonly tail: OutputTail;
}

/**
 * Runs the request in a page of the launched browser.
 *
 * @param run - The launch, the page server, the entry that answers the request, the request, whether
 *   it reads the heap, and the output tail.
 * @returns What the page answered, unchecked.
 * @throws Error When the browser could not start or died, or the page could not be opened.
 */
async function answered(run: PageRun): Promise<unknown> {
  const { launching, server, entry, request, profiled, tail } = run;
  const page = await (await launching).newPage();
  page.on("console", (message) => {
    tail.add(`${message.text()}\n`);
  });
  page.on("pageerror", (error) => {
    tail.add(`${sourceStack(error.stack ?? error.message, server)}\n`);
  });
  if (profiled) await exposeProfiler(page);
  await page.goto(server.origin);
  // An expression, not a function: Playwright sends a function's source to the page, and a
  // coverage tool's counters inside it name variables the page does not have.
  const args = `${JSON.stringify(request)}, ${JSON.stringify(server.urlOf(request.file))}`;
  return page.evaluate<unknown>(
    `import(${JSON.stringify(server.urlOf(entry))}).then((entry) => entry.answerPage(${args}))`,
  );
}

/**
 * Exposes the page's sampling heap profiler to it as {@link PAGE_PROFILER}, driven over a DevTools
 * session, for the memory pass that runs in the page.
 *
 * @param page - The page, before it loads.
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
 * @returns The bytes recorded under the pass's sample loop on a stop, `null` on a start.
 * @throws Error When the action is none of those, or the profiler refuses the step, or TypeError
 *   when its profile holds no tree of nodes naming their function.
 */
async function profilerStep(session: CDPSession, action: unknown): Promise<number | null> {
  if (!isPageProfilerAction(action)) {
    throw new Error(`the heap profiler takes no action ${describe(action)}`);
  }
  if (action === "stop") {
    const { profile } = await session.send("HeapProfiler.stopSampling");
    return functionBytes(profile, SAMPLE_LOOP);
  }
  await session.send(
    "HeapProfiler.startSampling",
    action === "allocated" ? SAMPLING : RETAINED_SAMPLING,
  );
  return null;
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
  let timer: NodeJS.Timeout | undefined;
  let stop: (() => void) | undefined;
  const cut = new Promise<Bounded<T>>((resolve) => {
    timer = setTimeout(resolve, timeout, { kind: "timeout", timeout });
    stop = () => {
      resolve({ kind: "stopped" });
    };
    if (signal?.aborted === true) stop();
    signal?.addEventListener("abort", stop, { once: true });
  });
  const settled = work.then(
    (value): Bounded<T> => ({ kind: "done", value }),
    (error: unknown): Bounded<T> => ({ kind: "failed", error }),
  );
  try {
    return await Promise.race([settled, cut]);
  } finally {
    clearTimeout(timer);
    if (stop !== undefined) signal?.removeEventListener("abort", stop);
  }
}

// ---------------------------------------------------------------------------
// Building the outcome
// ---------------------------------------------------------------------------

/**
 * Builds the outcome of a request the page ran.
 *
 * @param ended - How the request ended.
 * @param check - Checks what the page answered, returning it or what was wrong with it.
 * @param server - The page server, whose failures and source positions the outcome reads.
 * @param output - The tail of what the page logged.
 * @returns A stop; the page's result; its own failure, with source stacks and, in `load`, the
 *   server's reasons; or a failure in phase `child` saying how the request ended.
 */
function pageOutcome<T>(
  ended: Bounded<unknown>,
  check: (value: unknown) => T | Failed | string,
  server: PageServer,
  output: string,
): OutcomeOf<T> {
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
  const read = check(ended.value);
  if (typeof read === "string") return noResult(`the page gave no usable answer: ${read}`, output);
  if (!isFailed(read)) return { status: "ok", result: read, output };
  return { status: "failed", error: sourceError(read.error, server), output };
}

/**
 * Names source files in a failure the page answered with: a `load` failure takes the server's
 * reasons when it could not send a module, since the browser's own message names no file.
 *
 * @param error - The failure the page answered with.
 * @param server - The page server, whose failure reasons and source positions are read.
 * @returns The failure with its stacks naming source files, or with the server's reasons as its
 *   message for a `load` failure.
 */
function sourceError(error: ChildError, server: PageServer): ChildError {
  const reasons = server.failures;
  if (error.phase === "load" && reasons.length > 0) {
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
 * @param error - What the launch threw.
 * @returns A `ConfigError` naming the install command when the build is not installed, or one
 *   carrying Playwright's reason.
 * @throws Error When the installed playwright-core's package.json cannot be read or holds no
 *   version.
 */
async function launchError(error: unknown): Promise<ConfigError> {
  const message = stripVTControlCharacters(thrownMessage(error));
  const missing = MISSING_BUILD.exec(message);
  if (missing === null)
    return new ConfigError(`Chromium did not start: ${message}`, { cause: error });
  const version = await installedVersion("playwright-core");
  return new ConfigError(
    `the Chromium build playwright-core ${version} launches is not installed at ${missing[1] ?? ""}: install it with npx playwright-core@${version} install ${BUILD}`,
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
