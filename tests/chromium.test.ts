import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { chromium } from "playwright-core";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { startChild as startBuiltChild } from "../dist/children.js";
import type { ChildRequest, MeasureRequest } from "../src/child-protocol.js";
import {
  findRuntime,
  startChild,
  type FoundRuntime,
  type Outcome,
  type StartOptions,
} from "../src/children.js";
import {
  buildOf,
  chromiumAt,
  milestonesFor,
  milestonesWithout,
  NEWEST_MILESTONE,
  OLDEST_MILESTONE,
} from "./chromium-versions.js";
import { expectConfigError } from "./config-error.js";
import { type MeasureKinds, MEMORY_ONLY, measureRequest, RETAINED_ONLY } from "./fake-children.js";
import { pageFixture, ROOT } from "./fixture-path.js";
import { runToEnd } from "./run-to-end.js";
import { KILL_AFTER_MS, POSIX, RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { temporaryDir, temporaryProject } from "./temporary-dir.js";

const run = promisify(execFile);

/** The built page entry: a page cannot load `src/`, whose imports name `.js` files. */
const PAGE_ENTRY = join(ROOT, "dist", "page.js");

const CLI_ENTRY = join(ROOT, "dist", "cli.js");

/** The installed `playwright-core`'s directory. */
const PLAYWRIGHT_DIR = join(ROOT, "node_modules", "playwright-core");

/** The installed `playwright-core`'s version. */
const PLAYWRIGHT_VERSION: unknown = JSON.parse(
  readFileSync(join(PLAYWRIGHT_DIR, "package.json"), "utf8"),
).version;

/** The headless shell build the installed `playwright-core` pins, as its `browsers.json` lists it. */
const HEADLESS_SHELL: { revision: string; browserVersion: string } = JSON.parse(
  readFileSync(join(PLAYWRIGHT_DIR, "browsers.json"), "utf8"),
).browsers.find((entry: { name: string }) => entry.name === "chromium-headless-shell");

const PUPPETEER_BROWSERS_VERSION: unknown = JSON.parse(
  readFileSync(join(ROOT, "node_modules", "@puppeteer", "browsers", "package.json"), "utf8"),
).version;

const PLAYWRIGHT_MILESTONE = Number(HEADLESS_SHELL.browserVersion.split(".")[0]);

/** The milestone `REPSET_TEST_CHROMIUM` names for the browser tests, unset for Playwright's build. */
const TEST_MILESTONE = process.env["REPSET_TEST_CHROMIUM"];

const TEST_CHROMIUM =
  TEST_MILESTONE === undefined ? "chromium" : chromiumAt(Number(TEST_MILESTONE));

const TEST_VERSION =
  TEST_MILESTONE === undefined ? HEADLESS_SHELL.browserVersion : buildOf(Number(TEST_MILESTONE));

/** The newest listed milestone with no build for Linux on Arm, if any. */
const NO_LINUX_ARM_BUILD = milestonesWithout("linux-arm64").at(-1);

/** How a runtime lookup is bounded when its launch must not be killed. */
const LOOKUP = { timeout: KILL_AFTER_MS } as const;

/** The `timeout` of a request that must be killed. */
const SHORT_TIMEOUT_MS = 1000;

/** Matches `SHORT_TIMEOUT_MS` as a whole number. */
const NAMES_SHORT_TIMEOUT = new RegExp(`\\b${String(SHORT_TIMEOUT_MS)}\\b`, "u");

/** How long after a request starts its stop signal fires. */
const STOP_AFTER_MS = 300;

/** How long a test lets the browser run its page before it kills it. */
const KILL_BROWSER_AFTER_MS = 1000;

/** The bytes of output the parent keeps. */
const OUTPUT_TAIL_BYTES = 16 * 1024;

const NODE: FoundRuntime = {
  runtime: "node",
  executable: process.execPath,
  version: process.versions.node,
};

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

/** Memory record 12's band for a body of `bytes` per call: 8 bytes, or 0.2 % of the size if larger. */
function band(bytes: number): number {
  return Math.max(8, bytes * 0.002);
}

/** How far the median of `outcome`'s `kind` block lies from `bytes`, or `NaN` when it holds none. */
function missBy(outcome: Outcome<"measure">, kind: "memory" | "retained", bytes: number): number {
  const block = outcome.status === "ok" ? outcome.result[kind] : null;
  return Math.abs((block?.stats?.median ?? Number.NaN) - bytes);
}

/** How many lines of `output` are exactly `line`. */
function linesOf(output: string, line: string): number {
  return output.split("\n").filter((each) => each === line).length;
}

let browser: FoundRuntime | undefined;

/** Chromium as the lookup finds it, looked up once per file. */
async function chromiumFound(): Promise<FoundRuntime> {
  browser ??= await findRuntime(TEST_CHROMIUM, LOOKUP);
  return browser;
}

/** Runs `request` in a page, from the built page entry. */
async function inPage<R extends ChildRequest>(
  request: R,
  options: Partial<StartOptions> = {},
): Promise<Outcome<R["mode"]>> {
  return startChild(await chromiumFound(), request, {
    timeout: KILL_AFTER_MS,
    nodeImport: undefined,
    entry: PAGE_ENTRY,
    ...options,
  });
}

/** Runs `request` in a Node child started from the built child entry. */
async function onNode(request: ChildRequest): Promise<Outcome> {
  return startBuiltChild(NODE, request, { timeout: KILL_AFTER_MS, nodeImport: undefined });
}

/** An outcome with a failure cut to its phase and message, which hold no runtime's own frames. */
function comparable(outcome: Outcome): object {
  return outcome.status === "failed"
    ? { phase: outcome.error.phase, message: outcome.error.message }
    : outcome;
}

/** Runs `start` and returns what it resolved to with the milliseconds it took. */
async function timed<T>(start: () => Promise<T>): Promise<[T, number]> {
  const started = performance.now();
  const outcome = await start();
  return [outcome, performance.now() - started];
}

/** A signal that aborts `STOP_AFTER_MS` from now. */
function stopSoon(): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => {
    controller.abort();
  }, STOP_AFTER_MS);
  return controller.signal;
}

/** The failure of a request that left no answer, its message matching `message`. */
function noAnswerSaying(message: unknown): object {
  return {
    status: "failed",
    error: { phase: "child", message, stack: null, teardownError: null },
    output: expect.any(String),
  };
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

/**
 * Kills this process's headless shell once it has run for {@link KILL_BROWSER_AFTER_MS}. The lookup
 * runs first, so the browser it launches and closes is never the one killed.
 */
async function killBrowserSoon(): Promise<void> {
  await chromiumFound();
  let shells = await headlessShellsOf(process.pid);
  while (shells.length === 0) {
    await delay(50);
    shells = await headlessShellsOf(process.pid);
  }
  await delay(KILL_BROWSER_AFTER_MS);
  for (const pid of shells) process.kill(pid, "SIGKILL");
}

/** Waits until `child` printed that it measures `id`, or exited. */
async function untilMeasuring(child: ChildProcess, id: string): Promise<void> {
  let printed = "";
  await new Promise<void>((resolve) => {
    child.stderr?.on("data", (chunk: Buffer) => {
      printed += chunk.toString();
      if (printed.includes(`measuring ${id} on`)) resolve();
    });
    child.once("exit", () => {
      resolve();
    });
  });
}

/** What `act` left open in this process: each resource it added, by type. */
async function leftOpenBy(act: () => Promise<unknown>): Promise<string[]> {
  const before = watchedResources();
  await act();
  let left = addedSince(before);
  // A browser process that died is reaped a few turns after Playwright reports it gone.
  for (let waited = 0; left.length > 0 && waited < SETTLE_MS; waited += SETTLE_STEP_MS) {
    await delay(SETTLE_STEP_MS);
    left = addedSince(before);
  }
  return left;
}

/** How long {@link leftOpenBy} waits for a resource to be released before it counts it as left. */
const SETTLE_MS = 2000;

const SETTLE_STEP_MS = 10;

/** The watched resources the process holds now that it did not hold in `before`. */
function addedSince(before: readonly string[]): string[] {
  const left = watchedResources();
  for (const resource of before) {
    const index = left.indexOf(resource);
    if (index !== -1) left.splice(index, 1);
  }
  return left;
}

/** The kinds of resource a request must not leave: a process, a server, a socket or a timer. */
const WATCHED = new Set(["ProcessWrap", "TCPServerWrap", "TCPSocketWrap", "Timeout"]);

/** The process's active resources of a kind in `WATCHED`. */
function watchedResources(): string[] {
  return process.getActiveResourcesInfo().filter((resource) => WATCHED.has(resource));
}

/** The 1-based line and column of the first `text` in `file`. */
function positionOf(file: string, text: string): { line: number; column: number } {
  const lines = readFileSync(file, "utf8").split("\n");
  const line = lines.findIndex((content) => content.includes(text));
  return { line: line + 1, column: (lines[line]?.indexOf(text) ?? 0) + 1 };
}

interface Ended {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the built command with `args` from the repository root, with `env` added to its environment. */
function command(args: readonly string[], env: NodeJS.ProcessEnv = {}): Ended {
  const { status, stdout, stderr } = runToEnd(process.execPath, [CLI_ENTRY, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
  });
  return { code: status, stdout, stderr };
}

/** Each result of the report `ended` printed as `<id> <status> <runtime name>`. */
function resultLines(ended: Ended): string[] {
  const report: { results: { id: string; status: string; runtime: { name: string } }[] } =
    JSON.parse(ended.stdout);
  return report.results.map((result) => `${result.id} ${result.status} ${result.runtime.name}`);
}

/** Points the home directory at a fresh empty directory, returning where repset installs builds under it. */
function emptyHome(): string {
  const home = temporaryDir("repset-home-");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  return join(home, ".cache", "puppeteer");
}

/** Makes this process report `platform` and `arch` until the test ends. */
function runOn(platform: NodeJS.Platform, arch: NodeJS.Architecture): void {
  const saved = {
    platform: Object.getOwnPropertyDescriptor(process, "platform"),
    arch: Object.getOwnPropertyDescriptor(process, "arch"),
  };
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  Object.defineProperty(process, "arch", { value: arch, configurable: true });
  onTestFinished(() => {
    if (saved.platform !== undefined) Object.defineProperty(process, "platform", saved.platform);
    if (saved.arch !== undefined) Object.defineProperty(process, "arch", saved.arch);
  });
}

/**
 * A browsers directory holding, at the installed headless shell's path, a script that prints
 * `banana` on stderr and exits 1.
 */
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
  it("returns the version the browser reports", async () => {
    const found = await findRuntime(TEST_CHROMIUM, LOOKUP);

    expect(found).toStrictEqual({
      runtime: "chromium",
      executable: expect.any(String),
      version: TEST_VERSION,
    });
  });

  it("throws a ConfigError naming the timeout when the launch runs past it", async () => {
    const found = findRuntime("chromium", { timeout: 3 });

    await expectConfigError(found, [/\b3\b/u]);
  });

  it("returns undefined when the stop signal fires while the browser launches", async () => {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 0);

    const found = await findRuntime("chromium", { ...LOOKUP, signal: controller.signal });

    expect(found).toBeUndefined();
  });
});

describe("findRuntime for a Chromium milestone", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it.each([
    { why: "the oldest milestone's", milestone: OLDEST_MILESTONE },
    { why: "the build of the milestone Playwright pins", milestone: PLAYWRIGHT_MILESTONE },
  ])(
    "throws a ConfigError naming the install command when $why build is missing",
    async ({ milestone }) => {
      const directory = emptyHome();

      const found = findRuntime(chromiumAt(milestone), LOOKUP);

      await expectConfigError(found, [
        `npx @puppeteer/browsers@${String(PUPPETEER_BROWSERS_VERSION)} install chrome-headless-shell@${buildOf(milestone)} --path ${directory}`,
      ]);
    },
  );

  it.runIf(NO_LINUX_ARM_BUILD !== undefined)(
    "throws a ConfigError naming the system and the oldest milestone with a build for it, when the milestone has none",
    async () => {
      emptyHome();
      runOn("linux", "arm64");

      const found = findRuntime(chromiumAt(NO_LINUX_ARM_BUILD ?? 0), LOOKUP);

      await expectConfigError(found, [
        /linux/iu,
        /arm64/u,
        new RegExp(`\\b${String(Math.min(...milestonesFor("linux-arm64")))}\\b`, "u"),
      ]);
    },
  );

  it("throws a ConfigError naming the system and that no listed milestone has a build for it, on a system no build exists for", async () => {
    emptyHome();
    runOn("freebsd", "x64");

    const found = findRuntime(chromiumAt(NEWEST_MILESTONE), LOOKUP);

    await expectConfigError(found, [/freebsd on x64/u, /no milestone repset lists has one/u]);
  });
});

describe("a run on Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it("names the runtime chromium in the result of a file that imports bench and defineConfig from repset", () => {
    const ended = command([
      pageFixture("fruit.ts"),
      "--runtime",
      TEST_CHROMIUM,
      "--min-time",
      "20",
      "-o",
      "-",
    ]);

    expect({ code: ended.code, results: resultLines(ended) }).toStrictEqual({
      code: 0,
      results: [
        "apple ok chromium",
        "pear ok chromium",
        "sort/quick ok chromium",
        "sort/slow ok chromium",
      ],
    });
  });

  it("reads a contender's memory in its first repetition only", () => {
    const ended = command([
      pageFixture("memory-contest.ts"),
      "--runtime",
      TEST_CHROMIUM,
      "--measure",
      "time,memory",
      "--contest-repetition-count",
      "2",
      "--min-time",
      "20",
      "--min-sample-count",
      "8",
      "-o",
      "-",
    ]);

    const sizes = new Map([
      ["sum/zero", 0],
      ["sum/object", 20],
    ]);
    const results: {
      id: string;
      memory?: { median: number | null };
      measurements: { memory: unknown }[];
    }[] = JSON.parse(ended.stdout).results;
    expect(
      results.map(({ id, memory, measurements }) => {
        const bytes = sizes.get(id) ?? Number.NaN;
        return {
          id,
          inBand: Math.abs((memory?.median ?? Number.NaN) - bytes) <= band(bytes),
          read: measurements.map((measurement) => measurement.memory !== null),
        };
      }),
    ).toStrictEqual([
      { id: "sum/zero", inBand: true, read: [true, false] },
      { id: "sum/object", inBand: true, read: [true, false] },
    ]);
  });

  it("measures memory on Chromium alone when Bun is also given and time is not measured", () => {
    const ended = command([
      pageFixture("memory-contest.ts"),
      "--runtime",
      `bun,${TEST_CHROMIUM}`,
      "--measure",
      "memory",
      "-o",
      "-",
    ]);

    expect({ code: ended.code, results: resultLines(ended) }).toStrictEqual({
      code: 0,
      results: ["sum/zero ok chromium", "sum/object ok chromium"],
    });
  });

  it("exits 2 before any case runs, naming the install command, when the browser build is missing", () => {
    const empty = temporaryDir("repset-browsers-");

    const ended = command([pageFixture("fruit.ts"), "--runtime", "chromium"], {
      PLAYWRIGHT_BROWSERS_PATH: empty,
    });

    expect(ended).toStrictEqual({
      code: 2,
      stdout: "",
      stderr: expect.stringContaining(
        `npx playwright-core@${String(PLAYWRIGHT_VERSION)} install chromium-headless-shell`,
      ),
    });
  });

  it.runIf(POSIX)(
    "exits 2 before any case runs, with Playwright's reason, when the browser build does not start",
    () => {
      const browsers = brokenBrowsers();

      const ended = command([pageFixture("fruit.ts"), "--runtime", "chromium"], {
        PLAYWRIGHT_BROWSERS_PATH: browsers,
      });

      expect(ended).toStrictEqual({
        code: 2,
        stdout: "",
        stderr: expect.stringContaining("banana"),
      });
    },
  );

  it("runs the next case after one that passes its timeout", () => {
    const ended = command([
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

  it.runIf(POSIX)(
    "exits 130 on SIGINT during a case, writing the finished results to --output",
    async () => {
      const dir = temporaryDir("repset-sigint-");
      const output = join(dir, "report.json");
      const child = spawn(
        process.execPath,
        [
          CLI_ENTRY,
          pageFixture("endless.ts"),
          "--runtime",
          TEST_CHROMIUM,
          "--min-time",
          "20",
          "--min-sample-count",
          "8",
          "--output",
          output,
        ],
        {
          cwd: ROOT,
          stdio: ["ignore", "ignore", "pipe"],
          timeout: KILL_AFTER_MS,
          killSignal: "SIGKILL",
        },
      );
      const exited = once(child, "exit");

      await untilMeasuring(child, "loop");
      child.kill("SIGINT");
      const [code] = await exited;

      const report = existsSync(output) ? JSON.parse(readFileSync(output, "utf8")) : undefined;
      expect({
        code,
        apple: report?.results.find((result: { id: string }) => result.id === "apple")?.status,
      }).toStrictEqual({ code: 130, apple: "ok" });
    },
  );
});

describe("startChild on Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the request is answered", () => {
    it.each([
      { why: "a listing", request: listOf("fruit.ts") },
      { why: "a case that fails in fn", request: onceOf("throws.ts", "kiwi") },
      { why: "a case that fails in setup", request: onceOf("throws.ts", "plum") },
      { why: "a case that fails in teardown", request: onceOf("throws.ts", "fig") },
    ])("answers $why as a Node child does", async ({ request }) => {
      const nodeOutcome = await onNode(request);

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

    it("runs a body that uses the DOM", async () => {
      const outcome = await inPage(onceOf("dom.ts", "div"));

      expect(outcome).toStrictEqual({ status: "ok", result: { status: "ok" }, output: "" });
    });

    it("names the source file's file: URL, line and column in a stack", async () => {
      const file = pageFixture("throws.ts");
      const { line, column } = positionOf(file, 'new Error("kiwi")');

      const outcome = await inPage(onceOf("throws.ts", "kiwi"));

      const stack = outcome.status === "failed" ? outcome.error.stack : null;
      expect({
        source: stack?.includes(`${pathToFileURL(file).href}:${String(line)}:${String(column)}`),
        server: stack?.includes("127.0.0.1"),
      }).toStrictEqual({ source: true, server: false });
    });

    it("names the source file in the stack of a teardown that failed after the case", async () => {
      const file = pageFixture("throws.ts");
      const { line, column } = positionOf(file, 'new Error("date")');

      const outcome = await inPage(onceOf("throws.ts", "pear"));

      const stack = outcome.status === "failed" ? outcome.error.teardownError?.stack : null;
      expect({
        source: stack?.includes(`${pathToFileURL(file).href}:${String(line)}:${String(column)}`),
        server: stack?.includes("127.0.0.1"),
      }).toStrictEqual({ source: true, server: false });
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
      const nodeOutcome = await onNode(request);

      const outcome = await inPage(request);

      expect(comparable(outcome)).toStrictEqual(comparable(nodeOutcome));
    });

    it.each([
      { why: "a shared state's fn throws", id: "shared", phase: "fn" },
      { why: "a per-call fn throws", id: "per-call", phase: "fn" },
      { why: "a per-call setup throws", id: "setup-third", phase: "setup" },
    ])("tears down every state it built when $why", async ({ id, phase }) => {
      const outcome = await inPage(heapOf("teardown.ts", id, MEMORY_ONLY));

      const built = linesOf(outcome.output, "setup");
      expect(built).toBeGreaterThan(0);
      expect({
        phase: outcome.status === "failed" ? outcome.error.phase : outcome.status,
        torn: linesOf(outcome.output, "teardown"),
      }).toStrictEqual({ phase, torn: built });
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
    it.each([
      { why: "a listing whose file loops at top level", request: listOf("top-level-loop.ts") },
      { why: "a case whose body loops", request: onceOf("endless.ts", "loop") },
    ])("fails $why in phase child naming the timeout, in time", async ({ request }) => {
      const [outcome, elapsed] = await timed(async () =>
        inPage(request, { timeout: SHORT_TIMEOUT_MS }),
      );

      expect(outcome).toStrictEqual(noAnswerSaying(expect.stringMatching(NAMES_SHORT_TIMEOUT)));
      expect(elapsed).toBeLessThan(SHORT_TIMEOUT_MS + RETURN_MARGIN_MS);
    });
  });

  describe.runIf(POSIX)("when the browser dies", () => {
    it.each([
      { why: "a listing", request: listOf("top-level-loop.ts") },
      { why: "a case", request: onceOf("endless.ts", "loop") },
    ])("fails $why in phase child", async ({ request }) => {
      const [outcome] = await Promise.all([inPage(request), killBrowserSoon()]);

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

      expect(outcome).toMatchObject(noAnswerSaying(expect.stringContaining(message)));
    });

    it("fails a listing in phase child naming it", async () => {
      const outcome = await inPage(listOf("uncaught-top.ts"));

      expect(outcome).toMatchObject(noAnswerSaying(expect.stringContaining("grape")));
    });

    it.each([
      { why: "the import's", request: listOf("uncaught-load.ts"), phase: "load", message: "pear" },
      { why: "setup's", request: onceOf("uncaught.ts", "setup"), phase: "setup", message: "plum" },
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

    it("keeps the last 16 KiB of what the page logged", async () => {
      const outcome = await inPage(onceOf("loud.ts", "flood"));

      expect(outcome.output).toBe(`${"z".repeat(OUTPUT_TAIL_BYTES - 1)}\n`);
    });

    it("keeps the page's uncaught errors", async () => {
      const outcome = await inPage(onceOf("uncaught.ts", "timer"));

      expect(outcome.output).toContain("melon");
    });

    it("names the source file in the stack of an uncaught error it keeps", async () => {
      const file = pageFixture("uncaught.ts");

      const outcome = await inPage(onceOf("uncaught.ts", "timer"));

      expect({
        source: outcome.output.includes(pathToFileURL(file).href),
        server: outcome.output.includes("127.0.0.1"),
      }).toStrictEqual({ source: true, server: false });
    });
  });

  describe("after the request ends", () => {
    const endings: { why: string; act: () => Promise<unknown>; posix?: boolean }[] = [
      { why: "a lookup", act: async () => findRuntime(TEST_CHROMIUM, LOOKUP) },
      { why: "an answer", act: async () => inPage(onceOf("fruit.ts", "apple")) },
      { why: "a load failure", act: async () => inPage(listOf("node-import.ts")) },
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
        await chromiumFound();

        const left = await leftOpenBy(act);

        expect({ left, shells: await headlessShellsOf(process.pid) }).toStrictEqual({
          left: [],
          shells: [],
        });
      },
    );
  });
});
