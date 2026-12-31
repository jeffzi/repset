import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { type Browser, type Page, webkit } from "playwright-core";
import { describe, expect, it, type MockInstance, onTestFinished, vi } from "vitest";

import type { ChildRequest } from "../../src/child-protocol.js";
import { findRuntime, type Outcome, type StartOptions } from "../../src/children.js";
import {
  browserFound,
  LOOKUP,
  NAMES_SHORT_TIMEOUT,
  SHORT_TIMEOUT_MS,
  STOP_AFTER_MS,
  stopSoon,
  timed,
} from "../child-start.js";
import { expectConfigError } from "../config-error.js";
import { failedMatching, type MeasureKinds, measureRequest } from "../fake-children.js";
import { pageFixture } from "../fixture-path.js";
import { interceptBrowsers } from "../hung-browser.js";
import { leftOpenBy } from "../open-resources.js";
import { parseReport } from "../report-file.js";
import { runCli } from "../run-to-end.js";
import { POSIX, RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir, temporaryProject } from "../temporary-dir.js";
import {
  browsersStarted,
  GONE_WITHIN_MS,
  hasExited,
  HUNG_STOP_MS,
  inPageOf,
  isRunning,
  killUnlessGone,
  listOf,
  measureOf,
  onceOf,
  pinnedBuild,
  placeIn,
  PLAYWRIGHT_VERSION,
  POLL_MS,
  processLines,
  sourceAndServer,
} from "./browser-harness.js";

/** The version of the WebKit build the installed `playwright-core` pins. */
const WEBKIT_VERSION = pinnedBuild("webkit").browserVersion;

/** The environment variable that marks the processes of one test's browsers. */
const MARK = "REPSET_TEST_MARK";

const ALL_KINDS: MeasureKinds = { time: true, memory: true, retained: true };

/** A fixed count of calls per sample: a calibrated one may discard a timing attempt and collect again. */
const FIXED_CALLS = 5000;

/** What {@link leftBehindBy} returns for a call that cleaned up. */
const NOTHING_LEFT = { resources: [], processes: [] };

/** Runs `request` in a WebKit page. */
async function inWebkit<R extends ChildRequest>(
  request: R,
  options: Partial<StartOptions> = {},
): Promise<Outcome<R["mode"]>> {
  return inPageOf("webkit", request, options);
}

/**
 * The running processes that `browsers` started and that hold `mark` in their environment. The mark
 * finds the ones another process started: on macOS launchd starts most of WebKit's, and on Linux
 * init adopts them once the browser exits. Windows lists no environment, but keeps the parent.
 *
 * @param browsers - The browsers this process started.
 * @param mark - The value of {@link MARK} in their environment.
 * @returns The process IDs.
 * @throws If the process listing fails.
 */
async function processesOf(browsers: readonly ChildProcess[], mark: string): Promise<number[]> {
  const started = new Set(browsers.map(({ pid }) => pid));
  return (await processLines({ withEnvironment: true })).flatMap((line) => {
    const [pid = Number.NaN, parent] = line.trim().split(/\s+/u, 2).map(Number);
    const isOurs = POSIX
      ? line.includes(`${MARK}=${mark}`)
      : started.has(pid) || started.has(parent);
    return isOurs ? [pid] : [];
  });
}

/** Runs `act`, whose browsers carry `mark` in their environment; returns those browsers with what it left open. */
async function markedRun(
  act: () => Promise<unknown>,
  mark: string,
): Promise<{ resources: string[]; browsers: readonly ChildProcess[] }> {
  const browsers: ChildProcess[] = [];
  const restore = interceptBrowsers((browser) => browsers.push(browser), { hang: false });
  // macOS hands a service it starts for the browser only the variables with this prefix, without it.
  const names = [MARK, `__XPC_${MARK}`];
  for (const name of names) process.env[name] = mark;
  try {
    return { resources: await leftOpenBy(act), browsers };
  } finally {
    for (const name of names) Reflect.deleteProperty(process.env, name);
    restore();
  }
}

/**
 * Runs `act`, looking for a process that holds `mark` while it runs. It does not look on Windows,
 * which lists no environment.
 *
 * @param act - The call whose processes carry `mark`.
 * @param mark - The value of {@link MARK} in their environment.
 * @throws If no process held `mark` while `act` ran, if the process listing fails, or what `act`
 *   throws.
 */
async function expectMarked(act: () => Promise<unknown>, mark: string): Promise<void> {
  if (!POSIX) {
    await act();
    return;
  }
  const acted = act();
  // Only says that `act` is over: `Promise.all` below is what throws its error.
  const settled = acted.then(
    () => true,
    () => true,
  );
  const look = async (): Promise<boolean> => {
    for (;;) {
      const listed = await processesOf([], mark);
      // The listing inherits the mark and so lists itself, but has exited by the time it returns.
      if (listed.some((pid) => isRunning(pid))) return true;
      if (await Promise.race([settled, delay(POLL_MS, false)])) return false;
    }
  };
  const [, matched] = await Promise.all([acted, look()]);
  if (!matched) throw new Error(`no process held ${MARK}=${mark} while the call ran`);
}

/**
 * Runs `act` and finds what it left, killing the processes that stay.
 *
 * @param act - A call that starts at least one browser process.
 * @returns This process's resources by type, and its browsers' processes not gone within
 *   {@link GONE_WITHIN_MS}.
 * @throws If no process held the mark while `act` ran, if the process listing fails, or what `act`
 *   throws.
 */
async function leftBehindBy(
  act: () => Promise<unknown>,
): Promise<{ resources: string[]; processes: number[] }> {
  const mark = randomUUID();
  const { resources, browsers } = await markedRun(async () => expectMarked(act, mark), mark);
  let processes: number[] = [];
  for (let waited = 0; waited < GONE_WITHIN_MS; waited += POLL_MS) {
    processes = await processesOf(browsers, mark);
    if (processes.length === 0) break;
    await delay(POLL_MS);
  }
  for (const pid of processes) killUnlessGone(pid);
  return { resources, processes };
}

/** Watches the collections asked of every page until the test ends. */
async function watchCollections(): Promise<MockInstance<Page["requestGC"]>> {
  const browser = await webkit.launch();
  // Playwright exports no class: a page's prototype is the only way to reach the method.
  const prototype: Page = Object.getPrototypeOf(await browser.newPage());
  await browser.close();
  const collections = vi.spyOn(prototype, "requestGC");
  onTestFinished(() => {
    collections.mockRestore();
  });
  return collections;
}

/** The flag Playwright starts each browser with, by the browser's name. */
const PIPE_FLAGS = new Map([
  ["chromium", "--remote-debugging-pipe"],
  ["webkit", "--inspector-pipe"],
]);

/**
 * Freezes each browser when it is asked to close, until the test ends, so that only a kill ends it.
 *
 * @returns The live list of the names of the browsers it froze.
 * @throws If the WebKit browser that gives the prototype fails to launch or close.
 */
async function freezeOnClose(): Promise<readonly string[]> {
  const browser = await webkit.launch();
  // Playwright exports no class: a browser's prototype is the only way to reach the method.
  const prototype: Browser = Object.getPrototypeOf(browser);
  await browser.close();
  const browsers = browsersStarted({ hang: false });
  const frozen: string[] = [];
  const close: () => Promise<void> = Reflect.get(prototype, "close");
  const closes = vi.spyOn(prototype, "close").mockImplementation(async function (this: Browser) {
    const name = this.browserType().name();
    const flag = PIPE_FLAGS.get(name) ?? "";
    const pid = browsers.find(({ spawnargs }) => spawnargs.includes(flag))?.pid;
    // `ChildProcess.kill` would mark the browser as killed, and Playwright would then not kill it.
    if (pid !== undefined) {
      process.kill(pid, "SIGSTOP");
      frozen.push(name);
    }
    await close.call(this);
  });
  onTestFinished(() => {
    closes.mockRestore();
  });
  return frozen;
}

/** The stack of `outcome`'s failure, or `null` when it holds none. */
function stackOf(outcome: Outcome): string | null {
  return outcome.status === "failed" ? outcome.error.stack : null;
}

describe("findRuntime for WebKit", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the launch runs past the timeout", () => {
    it("throws a ConfigError naming WebKit and the timeout", async () => {
      await browserFound("webkit");
      browsersStarted({ hang: true });

      await expectConfigError(findRuntime("webkit", { timeout: SHORT_TIMEOUT_MS }), [
        "WebKit",
        NAMES_SHORT_TIMEOUT,
      ]);
    });
  });
});

describe("two lookups at once", { timeout: SPAWN_TIMEOUT_MS }, () => {
  // Windows cannot freeze a process.
  it.runIf(POSIX)(
    "leave nothing of either browser behind when neither closes by itself",
    async () => {
      await browserFound("chromium");
      await browserFound("webkit");
      const frozen = await freezeOnClose();
      // Playwright creates a browser's profile and artifacts directories here.
      const directory = temporaryDir("repset-browsers-");
      vi.stubEnv("TMPDIR", directory);

      const [found, elapsed] = await timed(async () =>
        Promise.all([findRuntime("chromium", LOOKUP), findRuntime("webkit", LOOKUP)]),
      );

      expect(frozen.toSorted()).toStrictEqual(["chromium", "webkit"]);
      expect(found).toMatchObject([{ runtime: "chromium" }, { runtime: "webkit" }]);
      expect(readdirSync(directory)).toStrictEqual([]);
      expect(elapsed).toBeLessThan(HUNG_STOP_MS);
    },
  );
});

describe("a stop while WebKit launches", { timeout: SPAWN_TIMEOUT_MS }, () => {
  const launches: { call: string; launch: (signal: AbortSignal) => Promise<unknown> }[] = [
    {
      call: "findRuntime",
      launch: async (signal) => findRuntime("webkit", { ...LOOKUP, signal }),
    },
    {
      call: "startChild",
      launch: async (signal) => inWebkit(onceOf("fruit.ts", "apple"), { signal }),
    },
  ];

  it.each(launches)(
    "closes the browser before $call returns, leaving no process, server or timer",
    async ({ launch }) => {
      await browserFound("webkit");
      const controller = new AbortController();
      const browsers = browsersStarted({
        hang: false,
        onStart: () => {
          controller.abort();
        },
      });
      let exited: boolean[] = [];

      const left = await leftBehindBy(async () => {
        await launch(controller.signal);
        exited = browsers.map((browser) => hasExited(browser));
      });

      expect({ exited, left }).toStrictEqual({ exited: [true], left: NOTHING_LEFT });
    },
  );
});

describe("a run on WebKit", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it("reports the runtime as webkit with the browser's version", () => {
    const ended = runCli([
      pageFixture("replaced-timer.ts"),
      "--runtime",
      "webkit",
      "--min-time",
      "20",
      "-o",
      "-",
    ]);

    expect(ended).toMatchObject({ code: 0 });
    expect(parseReport(ended.stdout, "stdout").results).toMatchObject([
      { id: "apple", status: "ok", runtime: { name: "webkit", version: WEBKIT_VERSION } },
    ]);
  });

  describe("when the browser build is missing", () => {
    it("exits 2 before any case runs, naming the Playwright version and the command that installs webkit", () => {
      const empty = temporaryDir("repset-browsers-");

      const ended = runCli([pageFixture("fruit.ts"), "--runtime", "webkit"], {
        env: { PLAYWRIGHT_BROWSERS_PATH: empty },
      });

      expect(ended).toStrictEqual({
        code: 2,
        stdout: "",
        stderr: expect.stringContaining(
          `playwright-core@${String(PLAYWRIGHT_VERSION)} install webkit`,
        ),
      });
    });
  });
});

describe("startChild on WebKit", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the request is answered", () => {
    it("measures a case's time, with gc, memory and retained null", async () => {
      const outcome = await inWebkit({
        ...measureRequest(pageFixture("fruit.ts"), "apple", ALL_KINDS),
        minTime: 20,
      });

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
  });

  describe("when a collection is forced", () => {
    it("takes unreachable objects in a request that measures nothing", async () => {
      const outcome = await inWebkit(listOf("collected-at-load.ts"));

      expect(outcome).toMatchObject({ status: "ok", result: { cases: [{ id: "alive-0" }] } });
    });

    it("asks the browser once for the body's timing attempt and once for the empty body's", async () => {
      const collections = await watchCollections();

      await inWebkit({ ...measureOf("collected-state.ts", "apple"), callsPerSample: FIXED_CALLS });

      expect(collections).toHaveBeenCalledTimes(2);
    });

    it("fails the case in phase child with the browser's reason when the collection fails", async () => {
      const collections = await watchCollections();
      collections.mockRejectedValue(new Error("banana"));

      const outcome = await inWebkit(measureOf("fruit.ts", "apple"));

      expect(outcome).toMatchObject({
        status: "failed",
        error: { phase: "child", message: expect.stringContaining("banana") },
      });
    });
  });

  describe("when an error carries a stack", () => {
    it("names the source file's file: URL, line and column", async () => {
      // WebKit places an Error at the parenthesis that opens its arguments.
      const place = placeIn(pageFixture("throws.ts"), '("kiwi")');

      const outcome = await inWebkit(onceOf("throws.ts", "kiwi"));

      expect(sourceAndServer(stackOf(outcome), place)).toStrictEqual({
        source: true,
        server: false,
      });
    });

    it("names the source file in the output of an error nothing caught", async () => {
      const file = pageFixture("uncaught.ts");

      const outcome = await inWebkit(onceOf("uncaught.ts", "timer"));

      expect(outcome).toMatchObject({ status: "failed", error: { phase: "child" } });
      expect(sourceAndServer(outcome.output, pathToFileURL(file).href)).toStrictEqual({
        source: true,
        server: false,
      });
    });
  });

  describe("when the page cannot load a module", () => {
    it("fails in load with the server's reason", async () => {
      const outcome = await inWebkit(listOf("node-import.ts"));

      expect(outcome).toMatchObject({
        status: "failed",
        error: { phase: "load", message: expect.stringContaining("node:path") },
      });
    });

    it("names banana and its importer when a dynamic import of it fails", async () => {
      const dir = realpathSync(
        temporaryProject("repset-page-", { "entry.js": 'await import("banana");\n' }),
      );
      const file = join(dir, "entry.js");

      const outcome = await inWebkit({ mode: "list", file });

      expect(outcome).toMatchObject({
        status: "failed",
        error: {
          phase: "load",
          message: expect.stringContaining(`cannot load banana, imported from ${file}: `),
        },
      });
    });
  });

  describe("when a module imports JSON dynamically", () => {
    it("loads it", async () => {
      const dir = temporaryProject("repset-page-", {
        "entry.js":
          'const { default: data } = await import("./data.json", { with: { type: "json" } });\nconsole.log(data.fruit);\n',
        "data.json": '{ "fruit": "plum" }\n',
      });

      const outcome = await inWebkit({ mode: "list", file: join(dir, "entry.js") });

      expect(outcome).toMatchObject({ status: "ok", output: "plum\n" });
    });
  });

  describe("when a module imports a stylesheet", () => {
    it.each([
      {
        form: "a dynamic import",
        code: 'await import("./style.css", { with: { type: "css" } });\n',
      },
      {
        form: "a dynamic import whose path and options are variables",
        code: 'const path = "./style.css";\nconst options = { with: { type: "css" } };\nawait import(path, options);\n',
      },
    ])("fails $form in load, naming the stylesheet, its importer and WebKit", async ({ code }) => {
      const dir = realpathSync(
        temporaryProject("repset-page-", {
          "entry.js": 'import "./theme.js";\n',
          "theme.js": code,
          "style.css": "body { color: red; }\n",
        }),
      );

      const outcome = await inWebkit({ mode: "list", file: join(dir, "entry.js") });

      const message = outcome.status === "failed" ? outcome.error.message : null;
      expect(outcome).toMatchObject({ status: "failed", error: { phase: "load" } });
      expect(message).toContain(join(dir, "style.css"));
      expect(message).toContain(join(dir, "theme.js"));
      expect(message).toContain("WebKit");
    });
  });

  describe("after the request ends", () => {
    const endings: {
      why: string;
      act: () => Promise<Outcome>;
      ended: object;
      withinMs: number;
    }[] = [
      {
        why: "an answer",
        act: async () => inWebkit(onceOf("fruit.ts", "apple")),
        ended: { status: "ok" },
        withinMs: LOOKUP.timeout,
      },
      {
        why: "a timeout",
        act: async () => inWebkit(onceOf("endless.ts", "loop"), { timeout: SHORT_TIMEOUT_MS }),
        ended: failedMatching("child", expect.stringMatching(NAMES_SHORT_TIMEOUT)),
        withinMs: SHORT_TIMEOUT_MS + RETURN_MARGIN_MS,
      },
      {
        why: "a stop",
        act: async () => inWebkit(onceOf("endless.ts", "loop"), { signal: stopSoon() }),
        ended: { status: "stopped" },
        withinMs: STOP_AFTER_MS + RETURN_MARGIN_MS,
      },
    ];

    it.each(endings)(
      "ends $why on time with its outcome, leaving no browser process, server or timer",
      async ({ act, ended, withinMs }) => {
        await browserFound("webkit");
        let call: [Outcome | undefined, number] = [undefined, Number.NaN];

        const left = await leftBehindBy(async () => {
          call = await timed(act);
        });

        const [outcome, elapsed] = call;
        expect(left).toStrictEqual(NOTHING_LEFT);
        expect(outcome).toMatchObject(ended);
        expect(elapsed).toBeLessThan(withinMs);
      },
    );
  });
});
