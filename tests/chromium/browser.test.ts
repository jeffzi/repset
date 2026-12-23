import { execFile } from "node:child_process";
import { chmodSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { chromium } from "playwright-core";
import { describe, expect, it, vi } from "vitest";

import { startReturnedValue as startBuiltReturnedValue } from "../../dist/children.js";
import { parsedJson } from "../../scripts/read-report.js";
import type { ChildRequest, MeasureRequest } from "../../src/child-protocol.js";
import {
  findRuntime,
  type Outcome,
  type ReturnedValueOutcome,
  type StartOptions,
} from "../../src/children.js";
import { MAX_TIMEOUT } from "../../src/options.js";
import { property } from "../../src/utils.js";
import {
  chromiumFound,
  isLargeReturned,
  listReturned,
  LOOKUP,
  NAMES_SHORT_TIMEOUT,
  onBuiltNode,
  returnedInstead,
  runOn,
  SHORT_TIMEOUT_MS,
  startCheck,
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
import { pageFixture, ROOT } from "../fixture-path.js";
import { leftOpenBy } from "../open-resources.js";
import { parseReport } from "../report-file.js";
import { type Ended, runCli } from "../run-to-end.js";
import { positionIn } from "../source-position.js";
import { KILL_AFTER_MS, POSIX, RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir, temporaryProject } from "../temporary-dir.js";

const run = promisify(execFile);

/** The built page entry: a page cannot load `src/`, whose imports name `.js` files. */
const PAGE_ENTRY = join(ROOT, "dist", "page.js");

/** The built page entry of the check of returned values. */
const CHECK_ENTRY = join(ROOT, "dist", "returned-value-page.js");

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

/** How often {@link killBrowserSoon} looks for the headless shell. */
const SHELL_POLL_MS = 50;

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

/** A measure request on the page fixture `name`'s case `id`, short enough for a test. */
function measureOf(name: string, id: string): ChildRequest {
  return { ...measureRequest(pageFixture(name), id), minTime: 20, minSamples: 8 };
}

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

/** An outcome with a failure cut to its phase and message, which hold no runtime's own frames. */
function comparable(outcome: Outcome): object {
  return outcome.status === "failed"
    ? { phase: outcome.error.phase, message: outcome.error.message }
    : outcome;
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

/** Each result of the report `ended` printed as `<id> <status> <runtime name>`. */
function resultLines(ended: Ended): string[] {
  return parseReport(ended.stdout, "stdout").results.map(
    ({ id, status, runtime }) => `${id} ${status} ${runtime.name}`,
  );
}

/** Points the home directory at a fresh empty directory, returning where repset installs builds under it. */
function emptyHome(): string {
  const home = temporaryDir("repset-home-");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  return join(home, ".cache", "puppeteer");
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
  });

  describe("when the stop signal fires while the browser launches", () => {
    it("returns undefined", async () => {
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
    it("throws a ConfigError naming the install command's version, build and directory", async () => {
      const directory = emptyHome();

      const found = findRuntime(chromiumAt(OLDEST_MILESTONE), LOOKUP);

      await expectConfigError(found, [
        String(PUPPETEER_BROWSERS_VERSION),
        buildOf(OLDEST_MILESTONE),
        directory,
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
    it("throws a ConfigError naming the system and that no listed milestone has one", async () => {
      emptyHome();
      runOn("freebsd", "x64");

      const found = findRuntime(chromiumAt(NEWEST_MILESTONE), LOOKUP);

      await expectConfigError(found, [/freebsd on x64/u, /no milestone repset lists has one/u]);
    });
  });
});

describe("a run on Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the browser build is missing", () => {
    it("exits 2 before any case runs, naming the install command", () => {
      const empty = temporaryDir("repset-browsers-");

      const ended = runCli([pageFixture("fruit.ts"), "--runtime", "chromium"], {
        env: { PLAYWRIGHT_BROWSERS_PATH: empty },
      });

      expect(ended).toStrictEqual({
        code: 2,
        stdout: "",
        stderr: expect.stringContaining(
          `npx playwright-core@${String(PLAYWRIGHT_VERSION)} install chromium-headless-shell`,
        ),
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
    it.each([
      { why: "a listing", request: listOf("fruit.ts") },
      { why: "a case that fails in fn", request: onceOf("throws.ts", "kiwi") },
    ])("answers $why as a Node child does", async ({ request }) => {
      const nodeOutcome = await onBuiltNode(request);

      const outcome = await inPage(request);

      expect(comparable(outcome)).toStrictEqual(comparable(nodeOutcome));
    });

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
      const file = pageFixture("throws.ts");
      const { line, column } = positionIn(readFileSync(file, "utf8"), 'new Error("kiwi")');

      const outcome = await inPage(onceOf("throws.ts", "kiwi"));

      const stack = outcome.status === "failed" ? outcome.error.stack : null;
      expect(
        sourceAndServer(stack, `${pathToFileURL(file).href}:${String(line)}:${String(column)}`),
      ).toStrictEqual({ source: true, server: false });
    });

    it("names the source file in the stack of a teardown that failed after the case", async () => {
      const file = pageFixture("throws.ts");
      const { line, column } = positionIn(readFileSync(file, "utf8"), 'new Error("date")');

      const outcome = await inPage(onceOf("throws.ts", "pear"));

      const stack = outcome.status === "failed" ? outcome.error.teardownError?.stack : null;
      expect(
        sourceAndServer(stack, `${pathToFileURL(file).href}:${String(line)}:${String(column)}`),
      ).toStrictEqual({ source: true, server: false });
    });
  });

  describe("when memory is measured", () => {
    it.each([
      { id: "zero", bytes: 0 },
      { id: "object", bytes: 20 },
      { id: "zero-per-call", bytes: 0 },
      { id: "object-per-call", bytes: 20 },
    ])("reads $id within $bytes bytes per call's band", async ({ id, bytes }) => {
      const outcome = await inPage(heapOf("memory.ts", id, MEMORY_ONLY));

      expect(missBy(outcome, "memory", bytes)).toBeLessThanOrEqual(band(bytes));
    });
  });

  describe("when retained is measured", () => {
    it.each([
      { id: "zero", bytes: 0 },
      { id: "kept-object", bytes: 20 },
    ])("reads $id within $bytes bytes per call's band", async ({ id, bytes }) => {
      const outcome = await inPage(heapOf("memory.ts", id, RETAINED_ONLY));

      expect(missBy(outcome, "retained", bytes)).toBeLessThanOrEqual(band(bytes));
    });
  });

  describe("when a case fails while its memory is read", () => {
    it.each([
      { why: "fn", id: "kiwi" },
      { why: "setup", id: "plum" },
      { why: "teardown", id: "fig" },
    ])("fails in $why as a Node child does", async ({ id }) => {
      const request = heapOf("throws.ts", id, MEMORY_ONLY);
      const nodeOutcome = await onBuiltNode(request);

      const outcome = await inPage(request);

      expect(comparable(outcome)).toStrictEqual(comparable(nodeOutcome));
    });

    it.each([
      { why: "a shared state's fn throws", id: "shared", phase: "fn" },
      { why: "a per-call fn throws", id: "per-call", phase: "fn" },
      { why: "a per-call setup throws", id: "setup-third", phase: "setup" },
    ])("tears down every state it built when $why", async ({ id, phase }) => {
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
      expect(outcome).not.toMatchObject({
        error: { message: expect.stringContaining("Failed to fetch") },
      });
    });
  });

  describe("when the request runs past its timeout", () => {
    it("fails a case whose body loops in phase child naming the timeout, in time", async () => {
      const [outcome, elapsed] = await timed(async () =>
        inPage(onceOf("endless.ts", "loop"), { timeout: SHORT_TIMEOUT_MS }),
      );

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringMatching(NAMES_SHORT_TIMEOUT), expect.any(String)),
      );
      expect(elapsed).toBeLessThan(SHORT_TIMEOUT_MS + RETURN_MARGIN_MS);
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

/** Asks a page for what the case `id` of the page fixture `name` returns, from the built page entry. */
async function returnedInPage(
  name: string,
  id: string,
  options: Partial<StartOptions> = {},
): Promise<ReturnedValueOutcome> {
  return startCheck(
    await chromiumFound(TEST_CHROMIUM),
    { file: pageFixture(name), id },
    { entry: CHECK_ENTRY, ...options },
  );
}

describe("startReturnedValue on Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the case runs", () => {
    it("returns the encoding of what it returned, from the entry beside dist/children.js", async () => {
      const outcome = await startBuiltReturnedValue(
        await chromiumFound(TEST_CHROMIUM),
        { file: pageFixture("returned.ts"), id: "list" },
        { timeout: KILL_AFTER_MS, nodeImport: undefined },
      );

      expect(outcome).toStrictEqual(listReturned());
    });

    it.each([
      { why: "null for undefined", id: "nothing", returned: null },
      { why: "the reason for a value with no encoding", id: "function", returned: "function" },
    ])("returns $why", async ({ id, returned }) => {
      const outcome = await returnedInPage("returned.ts", id);

      expect(outcome).toStrictEqual(returnedInstead(returned));
    });

    it("returns the whole encoding of a value of 12 MB", async () => {
      const outcome = await returnedInPage("returned.ts", "large");

      expect(isLargeReturned(outcome)).toBe(true);
    });

    it("keeps what the page printed out of the result", async () => {
      const outcome = await returnedInPage("loud.ts", "pear");

      expect(outcome).toStrictEqual({
        status: "ok",
        result: { status: "ok", returned: null },
        output: "plum\npear\n",
      });
    });
  });

  describe("when the case gives no value", () => {
    it.each([
      { why: "a body that throws", name: "throws.ts", id: "kiwi", phase: "fn", message: "kiwi" },
      {
        why: "a file that does not load",
        name: "node-import.ts",
        id: "apple",
        phase: "load",
        message: "node:path",
      },
      {
        why: "a timer's throw",
        name: "uncaught.ts",
        id: "timer",
        phase: "child",
        message: "melon",
      },
      {
        why: "a rejected promise nobody awaits",
        name: "uncaught.ts",
        id: "rejection",
        phase: "child",
        message: "fig",
      },
    ])("fails in phase $phase for $why", async ({ name, id, phase, message }) => {
      const outcome = await returnedInPage(name, id);

      expect(outcome).toMatchObject({
        status: "failed",
        error: { phase, message: expect.stringContaining(message) },
      });
    });

    it("fails in phase child naming the timeout it ran past", async () => {
      const outcome = await returnedInPage("endless.ts", "loop", { timeout: SHORT_TIMEOUT_MS });

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringMatching(NAMES_SHORT_TIMEOUT), expect.any(String)),
      );
    });

    it.runIf(POSIX)("fails in phase child when the browser dies", async () => {
      const [outcome] = await Promise.all([
        returnedInPage("endless.ts", "loop"),
        killBrowserSoon(),
      ]);

      expect(outcome).toMatchObject({ status: "failed", error: { phase: "child" } });
    });

    it("ends as stopped when the stop signal fires", async () => {
      const outcome = await returnedInPage("endless.ts", "loop", { signal: stopSoon() });

      expect(outcome).toStrictEqual({ status: "stopped", output: "" });
    });
  });
});
