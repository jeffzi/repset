import { type ChildProcess, execFile } from "node:child_process";
import { chmodSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { chromium } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";

import { parsedJson } from "../../scripts/read-report.js";
import type { ChildRequest, MeasureRequest } from "../../src/child-protocol.js";
import { findRuntime, type Outcome, type StartOptions } from "../../src/children.js";
import { MAX_TIMEOUT } from "../../src/options.js";
import { property } from "../../src/utils.js";
import {
  chromiumFound,
  emptyHome,
  LOOKUP,
  NAMES_SHORT_TIMEOUT,
  runOn,
  SHORT_TIMEOUT_MS,
  startFrom,
  STOP_AFTER_MS,
  stopSoon,
  timed,
} from "../child-start.js";
import {
  buildOf,
  chromiumAt,
  milestonesFor,
  milestonesWithout,
  NEWEST_MILESTONE,
  OLDEST_MILESTONE,
} from "../chromium-versions.js";
import { expectConfigError, namesWholeNumber } from "../config-error.js";
import {
  failedMatching,
  type MeasureKinds,
  MEMORY_ONLY,
  measureRequest,
  RETAINED_ONLY,
} from "../fake-children.js";
import { band } from "../fake-memory-probe.js";
import { fixturePath, pageFixture, ROOT } from "../fixture-path.js";
import { interceptBrowsers } from "../hung-browser.js";
import { leftOpenBy } from "../open-resources.js";
import { parseReport } from "../report-file.js";
import { type Ended, runCli } from "../run-to-end.js";
import { positionIn } from "../source-position.js";
import { POSIX, RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir, temporaryProject } from "../temporary-dir.js";

const run = promisify(execFile);

/** The built page entry: a page cannot load `src/`, whose imports name `.js` files. */
const PAGE_ENTRY = join(ROOT, "dist", "page.js");

const PLAYWRIGHT_DIR = join(ROOT, "node_modules", "playwright-core");

/** The JSON file at `path`, parsed and left unchecked. */
function jsonAt(path: string): unknown {
  return parsedJson(readFileSync(path, "utf8"), path);
}

/** The headless shell build `browsers` lists; throws when it lists none. */
function headlessShellIn(browsers: unknown): { revision: string; browserVersion: string } {
  const listed = property(browsers, "browsers");
  const entries: unknown[] = Array.isArray(listed) ? listed : [];
  const shell = entries.find((entry) => property(entry, "name") === "chromium-headless-shell");
  const revision = property(shell, "revision");
  const browserVersion = property(shell, "browserVersion");
  if (typeof revision !== "string" || typeof browserVersion !== "string")
    throw new Error("no chromium-headless-shell in browsers.json");
  return { revision, browserVersion };
}

const PLAYWRIGHT_VERSION: unknown = property(
  jsonAt(join(PLAYWRIGHT_DIR, "package.json")),
  "version",
);

/** The headless shell build the installed `playwright-core` pins, as its `browsers.json` lists it. */
const HEADLESS_SHELL = headlessShellIn(jsonAt(join(PLAYWRIGHT_DIR, "browsers.json")));

const PUPPETEER_BROWSERS_VERSION: unknown = property(
  jsonAt(join(ROOT, "node_modules", "@puppeteer", "browsers", "package.json")),
  "version",
);

/** The milestone `REPSET_TEST_CHROMIUM` names for the browser tests, unset for Playwright's build. */
const TEST_MILESTONE = process.env["REPSET_TEST_CHROMIUM"];

const TEST_CHROMIUM =
  TEST_MILESTONE === undefined ? "chromium" : chromiumAt(Number(TEST_MILESTONE));

const TEST_VERSION =
  TEST_MILESTONE === undefined ? HEADLESS_SHELL.browserVersion : buildOf(Number(TEST_MILESTONE));

/** The newest listed milestone with no build for Linux on Arm, if any. */
const NO_LINUX_ARM_BUILD = milestonesWithout("linux-arm64").at(-1);

const KILL_BROWSER_AFTER_MS = 1000;

/** How often {@link killBrowserSoon} and {@link goneSoon} look for a process. */
const SHELL_POLL_MS = 50;

/**
 * How soon a call stopped while its browser hangs must return on a slow machine. It is well under
 * {@link LOOKUP}'s timeout, which a call that waits for the launch to end runs into.
 */
const HUNG_STOP_MS = 15_000;

/** The `timeout` of a launch that hangs with no stop, longer than a stopped call waits for its launch. */
const HUNG_TIMEOUT_MS = 8000;

/** The `--timeout` of a command whose browser hangs, short of the time its test gives the command. */
const HUNG_RUN_TIMEOUT_MS = 25_000;

/** How long a process may take to disappear once it was killed. */
const GONE_WITHIN_MS = 5000;

/** The host the page server listens on, which a stack must not name. */
const SERVER_HOST = "127.0.0.1";

/** A once request on the page fixture `name`'s case `id`. */
function onceOf(name: string, id: string): ChildRequest {
  return { mode: "once", file: pageFixture(name), id };
}

/** A list request on the page fixture `name`. */
function listOf(name: string): ChildRequest {
  return { mode: "list", file: pageFixture(name) };
}

/** The URL, line and column a stack gives for the first `marker` in `file`. */
function placeIn(file: string, marker: string): string {
  const { line, column } = positionIn(readFileSync(file, "utf8"), marker);
  return `${pathToFileURL(file).href}:${String(line)}:${String(column)}`;
}

/** A measure request on the page fixture `name`'s case `id`, short enough for a test. */
function measureOf(name: string, id: string): ChildRequest {
  return { ...measureRequest(pageFixture(name), id), minTime: 20, minSamples: 8 };
}

/** The samples the raw samples test asks for: their list takes several megabytes. */
const MANY_SAMPLES = 200_000;

/**
 * The calls per sample of the raw samples test. A page's clock steps 5 µs, and the empty body is
 * timed over a few dozen samples only: at this count they last long enough for the clock to see them.
 */
const SHORT_BODY_CALLS = 2000;

/** A request reading the page fixture `name`'s case `id` for `kinds`. */
function heapOf(name: string, id: string, kinds: MeasureKinds): MeasureRequest {
  return measureRequest(pageFixture(name), id, kinds);
}

/** How far the median of `outcome`'s `kind` block lies from `bytes`, or `NaN` when it holds none. */
function missBy(outcome: Outcome<"measure">, kind: "memory" | "retained", bytes: number): number {
  const block = outcome.status === "ok" ? outcome.result[kind] : null;
  return Math.abs((block?.stats?.median ?? Number.NaN) - bytes);
}

/** How many lines of `output` are exactly `line`. */
function countLines(output: string, line: string): number {
  return output.split("\n").filter((each) => each === line).length;
}

/** Runs `request` in a page, from the built page entry. */
async function inPage<R extends ChildRequest>(
  request: R,
  options: Partial<StartOptions> = {},
): Promise<Outcome<R["mode"]>> {
  return startFrom(await chromiumFound(TEST_CHROMIUM), PAGE_ENTRY, request, options);
}

/** Whether `text` names `source` and not the page server's address, as `{ source, server }`. */
function sourceAndServer(
  text: string | null | undefined,
  source: string,
): { source: boolean | undefined; server: boolean | undefined } {
  return { source: text?.includes(source), server: text?.includes(SERVER_HOST) };
}

/** Each process of the system as a line `<pid> <parent pid> <command>`. */
async function processLines(): Promise<string[]> {
  const { stdout } =
    process.platform === "win32"
      ? await run("powershell", [
          "-NoProfile",
          "-Command",
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }',
        ])
      : await run("ps", ["-A", "-o", "pid=,ppid=,command="]);
  return stdout.split("\n");
}

/** The processes `parent` started whose command names the headless shell. */
async function headlessShellsOf(parent: number): Promise<number[]> {
  return (await processLines()).flatMap((line) => {
    const [pid, ppid, ...words] = line.trim().split(/\s+/u);
    return Number(ppid) === parent && words.join(" ").includes("headless") ? [Number(pid)] : [];
  });
}

/** Kills `pid`, unless it has already exited. */
function killUnlessGone(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (property(error, "code") !== "ESRCH") throw error;
  }
}

/**
 * Kills this process's headless shells {@link KILL_BROWSER_AFTER_MS} after the first one starts.
 * The shells are listed again after the wait: a shell still closing from the lookup's own browser
 * when the first listing ran has exited by then, and the run's browser has started.
 */
async function killBrowserSoon(): Promise<void> {
  await chromiumFound(TEST_CHROMIUM);
  while ((await headlessShellsOf(process.pid)).length === 0) await delay(SHELL_POLL_MS);
  await delay(KILL_BROWSER_AFTER_MS);
  for (const pid of await headlessShellsOf(process.pid)) killUnlessGone(pid);
}

/** The browsers this process starts until the test ends, which then kills those still running. */
function browsersStarted(options: {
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
function hasExited(browser: ChildProcess): boolean {
  return browser.exitCode !== null || browser.signalCode !== null;
}

/** Whether the process `pid` is gone within {@link GONE_WITHIN_MS}; one that is not is killed. */
async function goneSoon(pid: number): Promise<boolean> {
  for (let waited = 0; waited < GONE_WITHIN_MS; waited += SHELL_POLL_MS) {
    if (!isRunning(pid)) return true;
    await delay(SHELL_POLL_MS);
  }
  killUnlessGone(pid);
  return false;
}

/** Whether the process `pid` exists. */
function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (property(error, "code") !== "ESRCH") throw error;
    return false;
  }
}

/** Whether the system still runs `browser`, which Windows denies before this process hears of its exit. */
function stillRuns({ pid }: ChildProcess): boolean {
  return pid !== undefined && isRunning(pid);
}

/** Each result of the report `ended` printed as `<id> <status> <runtime name>`. */
function resultLines(ended: Ended): string[] {
  return parseReport(ended.stdout, "stdout").results.map(
    ({ id, status, runtime }) => `${id} ${status} ${runtime.name}`,
  );
}

/** A browsers directory whose headless shell is a script printing `banana` on stderr and exiting 1. */
function brokenBrowsers(): string {
  const [root = ""] = chromium.executablePath().split(/[/\\]chromium-\d+[/\\]/u);
  const shellDir = join(root, `chromium_headless_shell-${HEADLESS_SHELL.revision}`);
  const shell = readdirSync(shellDir, { recursive: true, encoding: "utf8" }).find(
    (entry) => basename(entry) === "chrome-headless-shell",
  );
  if (shell === undefined) throw new Error(`no headless shell under ${shellDir}`);
  const relativeShell = relative(root, join(shellDir, shell));
  const dir = temporaryProject("repset-browsers-", {
    [relativeShell]: "#!/bin/sh\necho banana >&2\nexit 1\n",
  });
  chmodSync(join(dir, relativeShell), 0o755);
  return dir;
}

describe("findRuntime for Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the timeout is the largest the options accept", () => {
    it("returns the version the browser reports", async () => {
      const found = await findRuntime(TEST_CHROMIUM, { timeout: MAX_TIMEOUT });

      expect(found).toStrictEqual({
        entry: TEST_CHROMIUM,
        runtime: "chromium",
        executable: expect.any(String),
        version: TEST_VERSION,
      });
    });
  });

  describe("when the launch runs past the timeout", () => {
    it("throws a ConfigError naming the timeout", async () => {
      const found = findRuntime("chromium", { timeout: 3 });

      await expectConfigError(found, [/\b3\b/u]);
    });

    it("gives a launch that hangs its whole timeout, leaving no browser process", async () => {
      await chromiumFound(TEST_CHROMIUM);
      const browsers = browsersStarted({ hang: true });

      const [, elapsed] = await timed(async () =>
        expectConfigError(findRuntime(TEST_CHROMIUM, { timeout: HUNG_TIMEOUT_MS }), [
          namesWholeNumber(HUNG_TIMEOUT_MS),
        ]),
      );
      const running = browsers.map((browser) => stillRuns(browser));

      expect(running).toStrictEqual([false]);
      expect(elapsed).toBeGreaterThanOrEqual(HUNG_TIMEOUT_MS);
    });
  });

  describe("when the stop signal fires while the browser launches", () => {
    it("returns undefined", async () => {
      // The first lookup loads the browser modules, which would outlast the timer below.
      await chromiumFound();
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort();
      }, 0);

      const found = await findRuntime("chromium", { ...LOOKUP, signal: controller.signal });

      expect(found).toBeUndefined();
    });
  });

  it("leaves no browser process, server or timer after it returns", async () => {
    await chromiumFound(TEST_CHROMIUM);

    const left = await leftOpenBy(async () => findRuntime(TEST_CHROMIUM, LOOKUP));

    expect({ left, shells: await headlessShellsOf(process.pid) }).toStrictEqual({
      left: [],
      shells: [],
    });
  });
});

describe("findRuntime for a Chromium milestone", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the milestone's build is missing", () => {
    it("throws a ConfigError naming the install command's version, build and quoted directory", async () => {
      const directory = emptyHome();

      const found = findRuntime(chromiumAt(OLDEST_MILESTONE), LOOKUP);

      await expectConfigError(found, [
        String(PUPPETEER_BROWSERS_VERSION),
        buildOf(OLDEST_MILESTONE),
        `"${directory}"`,
      ]);
    });
  });

  describe("when the milestone has no build for the system", () => {
    it.runIf(NO_LINUX_ARM_BUILD !== undefined)(
      "throws a ConfigError naming the system and the oldest milestone with a build for it",
      async () => {
        emptyHome();
        runOn("linux", "arm64");

        const found = findRuntime(chromiumAt(NO_LINUX_ARM_BUILD ?? 0), LOOKUP);

        await expectConfigError(found, [
          /linux/iu,
          /arm64/u,
          namesWholeNumber(Math.min(...milestonesFor("linux-arm64"))),
        ]);
      },
    );
  });

  describe("when no listed milestone has a build for the system", () => {
    it("throws a ConfigError naming the system and its architecture", async () => {
      emptyHome();
      runOn("freebsd", "x64");

      const found = findRuntime(chromiumAt(NEWEST_MILESTONE), LOOKUP);

      await expectConfigError(found, ["freebsd", "x64"]);
    });
  });
});

describe("a stop while the browser launches", { timeout: SPAWN_TIMEOUT_MS }, () => {
  const launches: {
    call: string;
    launch: (signal: AbortSignal) => Promise<unknown>;
    stopped: unknown;
  }[] = [
    {
      call: "findRuntime",
      launch: async (signal) => findRuntime(TEST_CHROMIUM, { ...LOOKUP, signal }),
      stopped: undefined,
    },
    {
      call: "startChild",
      launch: async (signal) => inPage(onceOf("fruit.ts", "apple"), { signal }),
      stopped: { status: "stopped", output: "" },
    },
  ];

  describe("when the launch hangs", () => {
    it.each(launches)(
      "ends $call as stopped long before its timeout, leaving no server",
      async ({ launch, stopped }) => {
        await chromiumFound(TEST_CHROMIUM);
        const controller = new AbortController();
        browsersStarted({
          hang: true,
          onStart: () => {
            controller.abort();
          },
        });
        let ended: [unknown, number] = ["not ended", Number.NaN];

        const left = await leftOpenBy(async () => {
          ended = await timed(async () => launch(controller.signal));
        });

        const [outcome, elapsed] = ended;
        expect({
          outcome,
          servers: left.filter((resource) => resource === "TCPServerWrap"),
        }).toStrictEqual({ outcome: stopped, servers: [] });
        expect(elapsed).toBeLessThan(HUNG_STOP_MS);
      },
    );
  });

  describe("when the browser then starts", () => {
    it.each(launches)(
      "closes it before $call returns, leaving no server or timer",
      async ({ launch }) => {
        await chromiumFound(TEST_CHROMIUM);
        const controller = new AbortController();
        const browsers = browsersStarted({
          hang: false,
          onStart: () => {
            controller.abort();
          },
        });
        let exited: boolean[] = [];

        const left = await leftOpenBy(async () => {
          await launch(controller.signal);
          exited = browsers.map((browser) => hasExited(browser));
        });

        expect({ exited, left }).toStrictEqual({ exited: [true], left: [] });
      },
    );
  });
});

describe("a run on Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when SIGINT arrives while the browser hangs at launch", () => {
    it("exits 130 long before the timeout, leaving no browser process", async () => {
      const preload = pathToFileURL(fixturePath("cli", "stop-hung-launch.ts")).href;

      const [ended, elapsed] = await timed(async () =>
        runCli(
          [
            pageFixture("fruit.ts"),
            "--runtime",
            TEST_CHROMIUM,
            "--timeout",
            String(HUNG_RUN_TIMEOUT_MS),
          ],
          { nodeFlags: ["--import", preload] },
        ),
      );

      const pid = Number(/^hung browser (\d+)$/mu.exec(ended.stderr)?.[1]);
      expect({ code: ended.code, gone: await goneSoon(pid) }).toStrictEqual({
        code: 130,
        gone: true,
      });
      expect(elapsed).toBeLessThan(HUNG_STOP_MS);
    });
  });

  describe("when the browser build is missing", () => {
    it("exits 2 before any case runs, naming the Playwright version to install the build with", () => {
      const empty = temporaryDir("repset-browsers-");

      const ended = runCli([pageFixture("fruit.ts"), "--runtime", "chromium"], {
        env: { PLAYWRIGHT_BROWSERS_PATH: empty },
      });

      expect(ended).toStrictEqual({
        code: 2,
        stdout: "",
        stderr: expect.stringContaining(String(PLAYWRIGHT_VERSION)),
      });
    });
  });

  describe("when the browser build does not start", () => {
    it.runIf(POSIX)("exits 2 before any case runs, with Playwright's reason", () => {
      const browsers = brokenBrowsers();

      const ended = runCli([pageFixture("fruit.ts"), "--runtime", "chromium"], {
        env: { PLAYWRIGHT_BROWSERS_PATH: browsers },
      });

      expect(ended).toStrictEqual({
        code: 2,
        stdout: "",
        stderr: expect.stringContaining("banana"),
      });
    });
  });

  it("runs the next case after one that passes its timeout", () => {
    const ended = runCli([
      pageFixture("endless.ts"),
      "--runtime",
      TEST_CHROMIUM,
      "--timeout",
      "3000",
      "--min-time",
      "20",
      "-o",
      "-",
    ]);

    expect(resultLines(ended)).toStrictEqual([
      "apple ok chromium",
      "loop failed chromium",
      "pear ok chromium",
    ]);
  });
});

describe("startChild on Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the request is answered", () => {
    it("measures a case with a time block whose gc is null", async () => {
      const outcome = await inPage(measureOf("fruit.ts", "apple"));

      expect(outcome).toMatchObject({
        status: "ok",
        result: {
          status: "ok",
          time: { stats: { sampleCount: expect.any(Number) }, gc: null },
          memory: null,
          retained: null,
        },
      });
    });

    it("names the source file's file: URL, line and column in a stack", async () => {
      const place = placeIn(pageFixture("throws.ts"), 'new Error("kiwi")');

      const outcome = await inPage(onceOf("throws.ts", "kiwi"));

      const stack = outcome.status === "failed" ? outcome.error.stack : null;
      expect(sourceAndServer(stack, place)).toStrictEqual({ source: true, server: false });
    });

    it("names the source file's file: URL in a stack when its path holds parentheses", async () => {
      const dir = realpathSync(
        temporaryProject("repset-page-", { "kiwi (1).js": 'throw new Error("kiwi");\n' }),
      );
      const file = join(dir, "kiwi (1).js");

      const outcome = await inPage({ mode: "list", file });

      const stack = outcome.status === "failed" ? outcome.error.stack : null;
      expect(sourceAndServer(stack, placeIn(file, "new Error"))).toStrictEqual({
        source: true,
        server: false,
      });
    });

    it("names the source file in the stack of a teardown that failed after the case", async () => {
      const place = placeIn(pageFixture("throws.ts"), 'new Error("date")');

      const outcome = await inPage(onceOf("throws.ts", "pear"));

      const stack = outcome.status === "failed" ? outcome.error.teardownError?.stack : null;
      expect(sourceAndServer(stack, place)).toStrictEqual({ source: true, server: false });
    });
  });

  describe("when raw samples are asked", () => {
    it("returns a list of several megabytes whole", async () => {
      const outcome = await inPage({
        ...measureRequest(pageFixture("short-body.ts"), "apple"),
        minTime: 0,
        minSamples: MANY_SAMPLES,
        callsPerSample: SHORT_BODY_CALLS,
        rawSamples: true,
      });

      const time = outcome.status === "ok" ? outcome.result.time : null;
      expect(outcome).toMatchObject({ status: "ok" });
      expect(time?.stats.sampleCount).toBeGreaterThanOrEqual(MANY_SAMPLES);
      expect(time?.rawSamples).toHaveLength(time?.stats.sampleCount ?? 0);
    });
  });

  describe("when the benchmark file imports a stylesheet", () => {
    it("gives the file the stylesheet's rules", async () => {
      const outcome = await inPage(listOf("stylesheet.js"));

      expect(outcome).toMatchObject({ status: "ok", result: { cases: [{ id: "banana" }] } });
    });
  });

  describe("when memory is measured", () => {
    it.each([
      { id: "object", bytes: 20 },
      { id: "object-per-call", bytes: 20 },
    ])("reads $id within $bytes bytes per call's band", async ({ id, bytes }) => {
      const outcome = await inPage(heapOf("memory.ts", id, MEMORY_ONLY));

      expect(missBy(outcome, "memory", bytes)).toBeLessThanOrEqual(band(bytes));
    });
  });

  describe("when retained is measured", () => {
    it.each([
      { id: "object", bytes: 0 },
      { id: "kept-object", bytes: 20 },
    ])("reads $id within $bytes bytes per call's band", async ({ id, bytes }) => {
      const outcome = await inPage(heapOf("memory.ts", id, RETAINED_ONLY));

      expect(missBy(outcome, "retained", bytes)).toBeLessThanOrEqual(band(bytes));
    });
  });

  describe("when a case fails while its memory is read", () => {
    it.each([
      { phase: "setup", id: "setup-third" },
      { phase: "fn", id: "fn-third" },
    ])("tears down every state it built when a per-call $phase throws", async ({ phase, id }) => {
      const outcome = await inPage(heapOf("teardown.ts", id, MEMORY_ONLY));

      const built = countLines(outcome.output, "setup");
      expect(built).toBeGreaterThan(0);
      expect({
        phase: outcome.status === "failed" ? outcome.error.phase : outcome.status,
        torn: countLines(outcome.output, "teardown"),
      }).toStrictEqual({ phase, torn: built });
    });
  });

  describe("when the page asks the heap profiler for an action it does not take", () => {
    it("fails in load with an error naming that action", async () => {
      const outcome = await inPage(heapOf("profiler-action.ts", "apple", MEMORY_ONLY));

      expect(outcome).toMatchObject({
        status: "failed",
        error: {
          phase: "load",
          message: expect.stringContaining("banana"),
        },
      });
    });
  });

  describe("when the page cannot load a module", () => {
    it("fails in load with the server's reason", async () => {
      const outcome = await inPage(listOf("node-import.ts"));

      expect(outcome).toMatchObject({
        status: "failed",
        error: { phase: "load", message: expect.stringContaining("node:path") },
      });
    });

    it("keeps the message and stack of an error the file throws after catching the failed import", async () => {
      const place = placeIn(pageFixture("caught-import.js"), 'new Error("plum")');

      const outcome = await inPage(listOf("caught-import.js"));

      expect(outcome).toMatchObject({
        status: "failed",
        error: { phase: "load", message: "plum", stack: expect.stringContaining(place) },
      });
    });
  });

  describe("when the request runs past its timeout", () => {
    it("fails a case whose body loops in phase child naming the timeout, in time", async () => {
      await chromiumFound(TEST_CHROMIUM);

      const [outcome, elapsed] = await timed(async () =>
        inPage(onceOf("endless.ts", "loop"), { timeout: SHORT_TIMEOUT_MS }),
      );

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringMatching(NAMES_SHORT_TIMEOUT), expect.any(String)),
      );
      expect(elapsed).toBeLessThan(SHORT_TIMEOUT_MS + RETURN_MARGIN_MS);
    });

    it("fails a case whose launch hangs in phase child, leaving no browser process", async () => {
      await chromiumFound(TEST_CHROMIUM);
      const browsers = browsersStarted({ hang: true });

      const outcome = await inPage(onceOf("fruit.ts", "apple"), { timeout: SHORT_TIMEOUT_MS });
      const running = browsers.map((browser) => stillRuns(browser));

      expect({ outcome, running }).toMatchObject({
        outcome: { status: "failed", error: { phase: "child" } },
        running: [false],
      });
    });
  });

  describe.runIf(POSIX)("when the browser dies", () => {
    it("fails a case in phase child", async () => {
      const [outcome] = await Promise.all([
        inPage(onceOf("endless.ts", "loop")),
        killBrowserSoon(),
      ]);

      expect(outcome).toMatchObject({ status: "failed", error: { phase: "child" } });
    });
  });

  describe("when the stop signal fires", () => {
    it("ends as stopped within the return margin", async () => {
      await chromiumFound(TEST_CHROMIUM);

      const [outcome, elapsed] = await timed(async () =>
        inPage(onceOf("endless.ts", "loop"), { signal: stopSoon() }),
      );

      expect(outcome).toStrictEqual({ status: "stopped", output: "" });
      expect(elapsed).toBeLessThan(STOP_AFTER_MS + RETURN_MARGIN_MS);
    });
  });

  describe("when an error nothing catches reaches the page", () => {
    it.each([
      { why: "a timer's throw", id: "timer", message: "melon" },
      { why: "a rejected promise nobody awaits", id: "rejection", message: "fig" },
    ])("fails the case in phase child naming $why", async ({ id, message }) => {
      const outcome = await inPage(onceOf("uncaught.ts", id));

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringContaining(message), expect.any(String)),
      );
    });

    it.each([
      { why: "the import's", request: listOf("uncaught-load.ts"), phase: "load", message: "pear" },
      { why: "fn's", request: onceOf("uncaught.ts", "fn"), phase: "fn", message: "kiwi" },
    ])("keeps $why own failure", async ({ request, phase, message }) => {
      const outcome = await inPage(request);

      expect(outcome).toMatchObject({ status: "failed", error: { phase, message } });
    });
  });

  describe("when the file replaces setTimeout with one that never calls back", () => {
    it.each([
      {
        act: "lists its cases",
        request: listOf("replaced-timer.ts"),
        result: { cases: [{ id: "apple" }] },
      },
      { act: "runs a case once", request: onceOf("replaced-timer.ts", "apple"), result: {} },
      {
        act: "measures a case",
        request: measureOf("replaced-timer.ts", "apple"),
        result: { time: { stats: { sampleCount: expect.any(Number) } } },
      },
    ])("$act", async ({ request, result }) => {
      const outcome = await inPage(request);

      expect(outcome).toMatchObject({ status: "ok", result: { status: "ok", ...result } });
    });
  });

  describe("when the page prints", () => {
    it("keeps what the page logged", async () => {
      const outcome = await inPage(onceOf("loud.ts", "pear"));

      expect(outcome.output).toBe("plum\npear\n");
    });

    it("names the source file in the stack of an uncaught error it keeps", async () => {
      const file = pageFixture("uncaught.ts");

      const outcome = await inPage(onceOf("uncaught.ts", "timer"));

      expect(sourceAndServer(outcome.output, pathToFileURL(file).href)).toStrictEqual({
        source: true,
        server: false,
      });
    });
  });

  describe("after the request ends", () => {
    const endings: { why: string; act: () => Promise<unknown>; posix?: boolean }[] = [
      { why: "an answer", act: async () => inPage(onceOf("fruit.ts", "apple")) },
      {
        why: "a timeout",
        act: async () => inPage(onceOf("endless.ts", "loop"), { timeout: SHORT_TIMEOUT_MS }),
      },
      {
        why: "a stop",
        act: async () => inPage(onceOf("endless.ts", "loop"), { signal: stopSoon() }),
      },
      {
        why: "a browser that died",
        act: async () => Promise.all([inPage(onceOf("endless.ts", "loop")), killBrowserSoon()]),
        posix: true,
      },
    ];

    it.each(endings.filter(({ posix }) => posix !== true || POSIX))(
      "leaves no browser process, server or timer after $why",
      async ({ act }) => {
        await chromiumFound(TEST_CHROMIUM);

        const left = await leftOpenBy(act);

        expect({ left, shells: await headlessShellsOf(process.pid) }).toStrictEqual({
          left: [],
          shells: [],
        });
      },
    );
  });
});
