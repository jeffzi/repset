import { chmodSync, copyFileSync, existsSync } from "node:fs";
import { extname, join } from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { startChild as startBuiltChild } from "../dist/children.js";
import type { ChildRequest } from "../src/child-protocol.js";
import {
  findRuntime,
  startChild,
  type FoundRuntime,
  type Outcome,
  type StartOptions,
} from "../src/children.js";
import { expectConfigError } from "./config-error.js";
import { errorOf } from "./error-of.js";
import { failureLine, FN_KIWI, MELON, measureRequest } from "./fake-children.js";
import { fixturePath } from "./fixture-path.js";
import { requiresRealBunHere } from "./real-bun.js";
import { KILL_AFTER_MS, POSIX, RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { suiteTemporaryDir, temporaryDir, temporaryProject } from "./temporary-dir.js";

const FIXTURES = fixturePath("children");

/** The absolute path of the children fixture `name`. */
function fixture(name: string): string {
  return join(FIXTURES, name);
}

/** The absolute path of the benchmark file `name` the child tests use. */
function benchFile(name: string): string {
  return fixturePath("child", name);
}

/** A list request on the three-cases benchmark file. */
const LIST = { mode: "list", file: benchFile("three-cases.ts") } as const;

/** What a list request on `three-cases.ts` returns, by id. */
const THREE_CASES_LISTED = {
  status: "ok",
  result: { cases: [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }] },
} as const;

/** How long after a lookup or a child starts its stop signal fires. */
const STOP_AFTER_MS = 300;

/** The `timeout` of a child that must be killed; the hanging fixtures end by themselves after 5 s. */
const SHORT_TIMEOUT_MS = 1000;

/** Matches `SHORT_TIMEOUT_MS` as a whole number. */
const NAMES_SHORT_TIMEOUT = new RegExp(`\\b${String(SHORT_TIMEOUT_MS)}\\b`, "u");

/** The bytes of output the parent keeps. */
const OUTPUT_TAIL_BYTES = 16 * 1024;

/** The UTF-8 bytes of "€". */
const EURO_BYTES = 3;

/** A signal that aborts `STOP_AFTER_MS` from now. */
function stopSoon(): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => {
    controller.abort();
  }, STOP_AFTER_MS);
  return controller.signal;
}

/** How a runtime lookup is bounded when its probe must not be killed. */
const LOOKUP = { timeout: KILL_AFTER_MS } as const;

const NODE: FoundRuntime = {
  runtime: "node",
  executable: process.execPath,
  version: process.versions.node,
};

/** A request the fixtures ignore. */
const ONCE: ChildRequest = { mode: "once", file: FIXTURES, id: "apple" };

/** Starts the fixture `name` in place of the child entry, on Node, with no import. */
async function startFixture(
  name: string,
  request: ChildRequest = ONCE,
  options: Partial<StartOptions> = {},
): Promise<Outcome> {
  return startChild(NODE, request, {
    timeout: KILL_AFTER_MS,
    nodeImport: undefined,
    entry: fixture(name),
    ...options,
  });
}

/** A once request whose `file` is the text the `echo.ts` fixture writes back as the child's result. */
function echoing(written: string): ChildRequest {
  return { mode: "once", file: written, id: "apple" };
}

/** Runs `start` and returns what it resolved to with the milliseconds it took. */
async function timed<T>(start: () => Promise<T>): Promise<[T, number]> {
  const started = performance.now();
  const outcome = await start();
  return [outcome, performance.now() - started];
}

const ALLOW_NEWER_MAJOR = "REPSET_ALLOW_NEWER_MAJOR";

/** Puts alone on `PATH` a `bun` shell script that prints `printed`, and returns its path. */
function printingBun(printed: string): string {
  const dir = temporaryProject("repset-bun-", { bun: `#!/bin/sh\necho '${printed}'\n` });
  const bun = join(dir, "bun");
  chmodSync(bun, 0o755);
  vi.stubEnv("PATH", dir);
  return bun;
}

/** The failure of a child that left no usable result line. */
const NO_RESULT = { status: "failed", error: { phase: "child", stack: null } };

/** The no-result failure whose error message matches `message`. */
function noResultSaying(message: unknown): object {
  return { ...NO_RESULT, error: { ...NO_RESULT.error, message } };
}

describe("findRuntime", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the runtime is the one the parent runs on", () => {
    it("returns the parent's own executable and version, whatever PATH holds", async () => {
      vi.stubEnv("PATH", FIXTURES);

      const found = await findRuntime("node", LOOKUP);

      expect(found).toStrictEqual(NODE);
    });

    describe("when its version is a newer major", () => {
      const original = Object.getOwnPropertyDescriptor(process, "versions");

      afterEach(() => {
        if (original !== undefined) Object.defineProperty(process, "versions", original);
      });

      it("throws a ConfigError naming the runtime, its version and the parent's executable", async () => {
        Object.defineProperty(process, "versions", {
          value: { ...process.versions, node: "99.0.0" },
        });
        vi.stubEnv(ALLOW_NEWER_MAJOR, undefined);

        const found = findRuntime("node", LOOKUP);

        await expectConfigError(found, ["node 99.0.0", process.execPath]);
      });
    });
  });

  describe("when the runtime is the other one", () => {
    describe("when PATH holds an executable for it", () => {
      /** A directory holding a copy of this Node executable named `bun`, which Windows can run. */
      const dir = suiteTemporaryDir("repset-bun-");
      let bun: string;

      beforeAll(() => {
        bun = join(dir.path, `bun${extname(process.execPath)}`);
        copyFileSync(process.execPath, bun);
      });

      it("returns that executable and its version without a leading v", async () => {
        vi.stubEnv("PATH", dir.path);
        // The copy reports Node's version, a newer major than any supported Bun.
        vi.stubEnv(ALLOW_NEWER_MAJOR, "1");

        const found = await findRuntime("bun", LOOKUP);

        expect(found).toStrictEqual({
          runtime: "bun",
          executable: bun,
          version: process.versions.node,
        });
      });

      it("throws a ConfigError naming the runtime, its version, its executable and the supported versions when it is a newer major", async () => {
        vi.stubEnv("PATH", dir.path);
        vi.stubEnv(ALLOW_NEWER_MAJOR, undefined);

        const found = findRuntime("bun", LOOKUP);

        await expectConfigError(found, [`bun ${process.versions.node}`, bun, "1.4.0", "2.0.0"]);
      });

      describe.runIf(POSIX)("when its version is supported", () => {
        it.each([
          { why: "the minimum", version: "1.4.0" },
          { why: "a two-digit minor above the minimum's", version: "1.10.0" },
          { why: "a prerelease of the minimum", version: "1.4.0-canary.1" },
        ])("returns it for $why, $version", async ({ version }) => {
          vi.stubEnv(ALLOW_NEWER_MAJOR, undefined);
          const executable = printingBun(version);

          const found = await findRuntime("bun", LOOKUP);

          expect(found).toStrictEqual({ runtime: "bun", executable, version });
        });
      });

      describe.runIf(POSIX)("when its version is not supported", () => {
        it.each([
          { why: "an older minor", version: "1.3.14", allow: undefined },
          { why: "an older major with a higher minor", version: "0.10.0", allow: undefined },
          { why: "a prerelease of the next major", version: "2.0.0-canary.1", allow: undefined },
          { why: "an older minor with newer majors allowed", version: "1.3.14", allow: "1" },
        ])("throws a ConfigError for $why, $version", async ({ version, allow }) => {
          vi.stubEnv(ALLOW_NEWER_MAJOR, allow);
          const executable = printingBun(version);

          const found = findRuntime("bun", LOOKUP);

          await expectConfigError(found, [executable, "1.4.0"]);
        });
      });

      describe.runIf(POSIX)("when what it prints does not start with three numbers", () => {
        it.each(["banana 1.4.5", "1.4", "v1.4"])(
          "throws a ConfigError naming the executable and quoting %s",
          async (printed) => {
            const executable = printingBun(printed);

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [executable, `"${printed}"`]);
          },
        );
      });

      describe("when its probe fails", () => {
        it("throws a ConfigError naming the executable's exit status when its probe exits non-zero", async () => {
          vi.stubEnv("PATH", dir.path);
          // Node refuses an unknown option in NODE_OPTIONS with exit status 9, before `--version`.
          vi.stubEnv("NODE_OPTIONS", "--banana");

          const found = findRuntime("bun", LOOKUP);

          await expectConfigError(found, [bun, /\b9\b/]);
        });

        it.runIf(POSIX)(
          "throws a ConfigError naming the executable's signal when its probe dies on one",
          async () => {
            vi.stubEnv("PATH", fixture("bin/killed"));

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [fixture("bin/killed/bun"), /SIGKILL/]);
          },
        );

        it.runIf(POSIX)(
          "throws a ConfigError naming the executable when its probe prints nothing",
          async () => {
            vi.stubEnv("PATH", fixture("bin/silent"));

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [fixture("bin/silent/bun")]);
          },
        );

        it.runIf(POSIX)(
          "throws a ConfigError naming the executable and the timeout when its probe runs past it",
          async () => {
            vi.stubEnv("PATH", fixture("bin/hang"));

            const found = findRuntime("bun", { timeout: SHORT_TIMEOUT_MS });

            await expectConfigError(found, [fixture("bin/hang/bun"), NAMES_SHORT_TIMEOUT]);
          },
        );

        it.runIf(POSIX)(
          "throws a ConfigError naming the executable when its probe cannot be started",
          async () => {
            vi.stubEnv("PATH", fixture("bin/no-interpreter"));

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [fixture("bin/no-interpreter/bun")]);
          },
        );
      });
    });

    describe("when the stop signal fires while its probe runs", () => {
      it.runIf(POSIX)("returns undefined in time, killing the probe", async () => {
        vi.stubEnv("PATH", fixture("bin/hang"));

        const [found, elapsed] = await timed(async () =>
          findRuntime("bun", { timeout: KILL_AFTER_MS, signal: stopSoon() }),
        );

        expect(found).toBeUndefined();
        expect(elapsed).toBeLessThan(STOP_AFTER_MS + RETURN_MARGIN_MS);
      });
    });

    describe("when PATH holds no executable for it", () => {
      it("throws a ConfigError naming the runtime", async () => {
        vi.stubEnv("PATH", FIXTURES);

        const found = findRuntime("bun", LOOKUP);

        await expectConfigError(found, [/\bbun\b/]);
        await expect(found).rejects.not.toThrow(/--version/);
      });
    });

    describe("when PATH names no directory", () => {
      const startDir = process.cwd();

      afterEach(() => {
        process.chdir(startDir);
      });

      it.each([
        { why: "empty", path: "" },
        { why: "unset", path: undefined },
      ])(
        "throws a ConfigError naming the runtime instead of searching the working directory when PATH is $why",
        async ({ path }) => {
          const dir = temporaryDir("repset-cwd-");
          copyFileSync(process.execPath, join(dir, `bun${extname(process.execPath)}`));
          process.chdir(dir);
          vi.stubEnv("PATH", path);
          // A copy found in the working directory would then fail its probe instead of resolving.
          vi.stubEnv("NODE_OPTIONS", "--banana");

          const found = findRuntime("bun", LOOKUP);

          await expectConfigError(found, [/\bbun\b/]);
          // Every error of a probe that ran names its `--version`; one found on no PATH entry does not.
          await expect(found).rejects.not.toThrow(/--version/);
        },
      );
    });
  });
});

describe("startChild", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the child wrote one line that answers its request", () => {
    it.each([
      {
        why: "a once run",
        request: echoing('{"status":"ok"}\n'),
        expected: { status: "ok", result: { status: "ok" }, output: "" },
      },
      {
        why: "the child's own failure whose cleanup teardown failed too",
        request: echoing(failureLine({ ...FN_KIWI, teardownError: MELON })),
        expected: {
          status: "failed",
          error: { ...FN_KIWI, teardownError: MELON },
          output: "",
        },
      },
    ] as const)("returns $why", async ({ request, expected }) => {
      const outcome = await startFixture("echo.ts", request);

      expect(outcome).toStrictEqual(expected);
    });

    it("keeps the result when the child then exited non-zero", async () => {
      const outcome = await startFixture("line-then-exit.ts");

      expect(outcome).toStrictEqual({ status: "ok", result: { status: "ok" }, output: "" });
    });

    it("keeps the result when the child then passed its timeout", async () => {
      const outcome = await startFixture("line-then-hang.ts", ONCE, { timeout: SHORT_TIMEOUT_MS });

      expect(outcome).toStrictEqual({ status: "ok", result: { status: "ok" }, output: "" });
    });
  });

  describe("when the child left no usable result line", () => {
    it("carries the parse error of a line that is not JSON", async () => {
      const parseError = errorOf(() => JSON.parse("banana"));

      const outcome = await startFixture("echo.ts", { mode: "list", file: "banana\n" });

      expect(outcome).toMatchObject(noResultSaying(expect.stringContaining(parseError.message)));
    });

    it("names the spawn error of a child that could not be started", async () => {
      const missing: FoundRuntime = { ...NODE, executable: fixture("banana") };

      const outcome = await startChild(missing, ONCE, {
        timeout: KILL_AFTER_MS,
        nodeImport: undefined,
      });

      expect(outcome).toMatchObject(noResultSaying(expect.stringContaining("ENOENT")));
    });
  });

  describe("when the child runs past its timeout", () => {
    it("fails in phase child naming the timeout", async () => {
      const outcome = await startFixture("hang.ts", ONCE, { timeout: SHORT_TIMEOUT_MS });

      expect(outcome).toMatchObject(noResultSaying(expect.stringMatching(NAMES_SHORT_TIMEOUT)));
    });

    it("returns in time when a process the child started holds its pipes open", async () => {
      const [outcome, elapsed] = await timed(async () =>
        startFixture("hold-pipes.ts", ONCE, { timeout: SHORT_TIMEOUT_MS }),
      );

      expect(outcome.output).toContain("plum\n");
      expect(elapsed).toBeLessThan(SHORT_TIMEOUT_MS + RETURN_MARGIN_MS);
    });
  });

  describe("when the caller's stop signal fires while the child runs", () => {
    it("ends as stopped, killing the child within the return margin", async () => {
      const [outcome, elapsed] = await timed(async () =>
        startFixture("hang.ts", ONCE, { signal: stopSoon() }),
      );

      expect(outcome).toStrictEqual({ status: "stopped", output: "" });
      expect(elapsed).toBeLessThan(STOP_AFTER_MS + RETURN_MARGIN_MS);
    });

    it("ends as stopped before its timeout when the signal fired before the start", async () => {
      const controller = new AbortController();
      controller.abort();

      const outcome = await startFixture("hang.ts", ONCE, {
        signal: controller.signal,
        timeout: SHORT_TIMEOUT_MS,
      });

      expect(outcome).toStrictEqual({ status: "stopped", output: "" });
    });
  });

  describe("when the caller's stop signal fires after the child wrote its result", () => {
    it("ends as stopped", async () => {
      const dir = temporaryDir("repset-children-");
      const marker = join(dir, "written");
      const controller = new AbortController();
      const abortOnceWritten = setInterval(() => {
        if (existsSync(marker)) controller.abort();
      }, 20);

      const outcome = await startFixture(
        "line-then-mark.ts",
        { mode: "once", file: marker, id: "apple" },
        { signal: controller.signal },
      );
      clearInterval(abortOnceWritten);

      expect(outcome).toStrictEqual({ status: "stopped", output: "" });
    });
  });

  describe("when the child prints", () => {
    it("keeps short output of both streams whole", async () => {
      const outcome = await startFixture("print.ts");

      expect(outcome.output).toHaveLength("plum\npear\n".length);
      expect(outcome.output).toContain("plum\n");
      expect(outcome.output).toContain("pear\n");
    });

    it("keeps the last 16 KiB of output longer than one read", async () => {
      const outcome = await startFixture("megabyte.ts");

      expect(outcome.output).toBe("z".repeat(OUTPUT_TAIL_BYTES));
    });

    it("keeps the last 16 KiB, cut at a character boundary", async () => {
      const outcome = await startFixture("euro.ts");

      expect(outcome.output).toBe("€".repeat(Math.floor(OUTPUT_TAIL_BYTES / EURO_BYTES)));
    });
  });

  describe("from the source child entry", () => {
    it("returns the measurement of one case", async () => {
      const outcome = await startChild(NODE, measureRequest(benchFile("lifecycle.ts"), "steady"), {
        timeout: KILL_AFTER_MS,
        nodeImport: "tsx",
      });

      expect(outcome).toMatchObject({
        status: "ok",
        result: { status: "ok", time: { stats: { sampleCount: expect.any(Number) } } },
      });
    });
  });

  describe("from the built dist/children.js", () => {
    it("starts the built child entry beside it", async () => {
      const outcome = await startBuiltChild(NODE, LIST, {
        timeout: KILL_AFTER_MS,
        nodeImport: "tsx",
      });

      expect(outcome).toMatchObject(THREE_CASES_LISTED);
    });
  });

  describe("with a nodeImport that cannot be resolved", () => {
    it.runIf(requiresRealBunHere())("runs a Bun child as it does without one", async () => {
      const bun = await findRuntime("bun", LOOKUP);

      const outcome = await startChild(bun, LIST, { timeout: KILL_AFTER_MS, nodeImport: "banana" });

      expect(outcome).toMatchObject(THREE_CASES_LISTED);
    });
  });
});
