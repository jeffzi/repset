import { readdirSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { ChildRequest, MeasureRequest } from "../../src/child-protocol.js";
import { findRuntime, type Outcome, type StartOptions } from "../../src/children.js";
import { MAX_TIMEOUT } from "../../src/options.js";
import { property } from "../../src/utils.js";
import {
  browserFound,
  emptyHome,
  LOOKUP,
  NAMES_SHORT_TIMEOUT,
  runOn,
  SHORT_TIMEOUT_MS,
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
import { leftOpenBy } from "../open-resources.js";
import { runCli } from "../run-to-end.js";
import { POSIX, RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryProject } from "../temporary-dir.js";
import {
  brokenBrowsersAt,
  browsersStarted,
  hasExited,
  HUNG_STOP_MS,
  inPageOf,
  jsonAt,
  killUnlessGone,
  listOf,
  measureOf,
  onceOf,
  pinnedBuild,
  placeIn,
  POLL_MS,
  processLines,
  sourceAndServer,
  stillRuns,
} from "./browser-harness.js";

/** The headless shell build the installed `playwright-core` pins, as its `browsers.json` lists it. */
const HEADLESS_SHELL = pinnedBuild("chromium-headless-shell");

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

/** The `timeout` of a launch that hangs with no stop, longer than a stopped call waits for its launch. */
const HUNG_TIMEOUT_MS = 8000;

/** The `--timeout` of a command whose browser hangs, short of the time its test gives the command. */
const HUNG_RUN_TIMEOUT_MS = 25_000;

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

/** Runs `request` in a page of the Chromium build under test. */
async function inPage<R extends ChildRequest>(
  request: R,
  options: Partial<StartOptions> = {},
): Promise<Outcome<R["mode"]>> {
  return inPageOf(TEST_CHROMIUM, request, options);
}

/** The processes `parent` started whose command names the headless shell. */
async function headlessShellsOf(parent: number): Promise<number[]> {
  return (await processLines()).flatMap((line) => {
    const [pid, ppid, ...words] = line.trim().split(/\s+/u);
    return Number(ppid) === parent && words.join(" ").includes("headless") ? [Number(pid)] : [];
  });
}

/**
 * Kills this process's headless shells {@link KILL_BROWSER_AFTER_MS} after the first one starts.
 * The shells are listed again after the wait: a shell still closing from the lookup's own browser
 * when the first listing ran has exited by then, and the run's browser has started.
 */
async function killBrowserSoon(): Promise<void> {
  await browserFound(TEST_CHROMIUM);
  while ((await headlessShellsOf(process.pid)).length === 0) await delay(POLL_MS);
  await delay(KILL_BROWSER_AFTER_MS);
  for (const pid of await headlessShellsOf(process.pid)) killUnlessGone(pid);
}

/** A browsers directory whose headless shell is a script printing `banana` on stderr and exiting 1. */
function brokenBrowsers(): string {
  const [root = ""] = chromium.executablePath().split(/[/\\]chromium-\d+[/\\]/u);
  const shellDir = join(root, `chromium_headless_shell-${HEADLESS_SHELL.revision}`);
  const shell = readdirSync(shellDir, { recursive: true, encoding: "utf8" }).find(
    (entry) => basename(entry) === "chrome-headless-shell",
  );
  if (shell === undefined) throw new Error(`no headless shell under ${shellDir}`);
  return brokenBrowsersAt(relative(root, join(shellDir, shell)));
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
    it("gives a launch that hangs its whole timeout, leaving no browser process", async () => {
      await browserFound(TEST_CHROMIUM);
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

  it("leaves no browser process, server or timer after it returns", async () => {
    await browserFound(TEST_CHROMIUM);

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

      const found = findRuntime(chromiumAt(NEWEST_MILESTONE), LOOKUP);

      await expectConfigError(found, [
        String(PUPPETEER_BROWSERS_VERSION),
        buildOf(NEWEST_MILESTONE),
        `"${directory}"`,
      ]);
    });
  });

  describe("when the milestone has no build for the system", () => {
    it.runIf(NO_LINUX_ARM_BUILD !== undefined)(
      "throws a ConfigError naming the oldest milestone with a build for the system",
      async () => {
        emptyHome();
        runOn("linux", "arm64");

        const found = findRuntime(chromiumAt(NO_LINUX_ARM_BUILD ?? 0), LOOKUP);

        await expectConfigError(found, [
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
        await browserFound(TEST_CHROMIUM);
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
        await browserFound(TEST_CHROMIUM);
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
    it("exits 130 long before the timeout", async () => {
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

      expect(ended.code).toBe(130);
      expect(elapsed).toBeLessThan(HUNG_STOP_MS);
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
});

describe("startChild on Chromium", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the request is answered", () => {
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

  describe("when the benchmark file imports a stylesheet", () => {
    it("gives the file the stylesheet's rules through a dynamic import", async () => {
      const outcome = await inPage(listOf("stylesheet-dynamic.js"));

      expect(outcome).toMatchObject({ status: "ok", result: { cases: [{ id: "banana" }] } });
    });
  });

  describe("when memory is measured", () => {
    it.each([
      { id: "object", bytes: 20 },
      { id: "object-per-call", bytes: 20 },
      { id: "object-500-deep", bytes: 20 },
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

  describe("when time is measured with memory", () => {
    it("exposes the heap profiler to the page only once timing is over", async () => {
      const outcome = await inPage(
        heapOf("profiler-exposed.ts", "apple", { time: true, memory: true, retained: true }),
      );

      expect(outcome).toMatchObject({
        status: "ok",
        output: "setup undefined\nteardown undefined\nsetup function\nteardown function\n",
      });
    });
  });

  describe("when a case fails while its memory is read", () => {
    it("tears down every state it built when a per-call fn throws", async () => {
      const outcome = await inPage(heapOf("teardown.ts", "fn-third", MEMORY_ONLY));

      const built = countLines(outcome.output, "setup");
      expect(built).toBeGreaterThan(0);
      expect({
        phase: outcome.status === "failed" ? outcome.error.phase : outcome.status,
        torn: countLines(outcome.output, "teardown"),
      }).toStrictEqual({ phase: "fn", torn: built });
    });
  });

  describe("when the page asks the heap profiler for an action it does not take", () => {
    it("fails in phase child with an error naming that action", async () => {
      const outcome = await inPage(heapOf("profiler-action.ts", "apple", MEMORY_ONLY));

      expect(outcome).toMatchObject({
        status: "failed",
        error: {
          phase: "child",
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
      await browserFound(TEST_CHROMIUM);

      const [outcome, elapsed] = await timed(async () =>
        inPage(onceOf("endless.ts", "loop"), { timeout: SHORT_TIMEOUT_MS }),
      );

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringMatching(NAMES_SHORT_TIMEOUT), expect.any(String)),
      );
      expect(elapsed).toBeLessThan(SHORT_TIMEOUT_MS + RETURN_MARGIN_MS);
    });

    it("fails a case whose launch hangs in phase child, leaving no browser process", async () => {
      await browserFound(TEST_CHROMIUM);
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
      await browserFound(TEST_CHROMIUM);

      const [outcome, elapsed] = await timed(async () =>
        inPage(onceOf("endless.ts", "loop"), { signal: stopSoon() }),
      );

      expect(outcome).toStrictEqual({ status: "stopped", output: "" });
      expect(elapsed).toBeLessThan(STOP_AFTER_MS + RETURN_MARGIN_MS);
    });
  });

  describe("when the file replaces setTimeout with one that never calls back", () => {
    it("measures a case", async () => {
      const outcome = await inPage(measureOf("replaced-timer.ts", "apple"));

      expect(outcome).toMatchObject({
        status: "ok",
        result: { status: "ok", time: { stats: { sampleCount: expect.any(Number) } } },
      });
    });
  });

  describe("when a handler of the page prevents an event nothing caught", () => {
    it.each([
      { what: "a rejection", id: "rejection" },
      { what: "a timer's error", id: "timer" },
    ])("runs the case that prevented $what", async ({ id }) => {
      const outcome = await inPage(onceOf("prevented.ts", id));

      expect(outcome).toMatchObject({ status: "ok" });
    });

    it("fails a case in phase child naming the error no handler prevented", async () => {
      const outcome = await inPage(onceOf("prevented.ts", "second"));

      expect(outcome).toMatchObject({
        status: "failed",
        error: { phase: "child", message: expect.stringContaining("lime") },
      });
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
    const endings: { why: string; act: () => Promise<unknown> }[] = [
      { why: "an answer", act: async () => inPage(onceOf("fruit.ts", "apple")) },
      {
        why: "a timeout",
        act: async () => inPage(onceOf("endless.ts", "loop"), { timeout: SHORT_TIMEOUT_MS }),
      },
      {
        why: "a stop",
        act: async () => inPage(onceOf("endless.ts", "loop"), { signal: stopSoon() }),
      },
    ];

    it.each(endings)("leaves no browser process, server or timer after $why", async ({ act }) => {
      await browserFound(TEST_CHROMIUM);

      const left = await leftOpenBy(act);

      expect({ left, shells: await headlessShellsOf(process.pid) }).toStrictEqual({
        left: [],
        shells: [],
      });
    });
  });
});
