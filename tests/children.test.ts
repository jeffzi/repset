import { chmodSync, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ChildRequest } from "../src/child-protocol.js";
import {
  findRuntime,
  startChild,
  type FoundRuntime,
  type Outcome,
  type StartOptions,
} from "../src/children.js";
import type { ReturnedValueRequest } from "../src/returned-value.js";
import { SUPPORTED_VERSIONS } from "../src/supported-versions.js";
import {
  isLargeReturned,
  listReturned,
  LOOKUP,
  NAMES_SHORT_TIMEOUT,
  MEGABYTE_END,
  MEGABYTE_ENDINGS,
  NODE,
  onBuiltNode,
  onBuiltNodeCheck,
  OUTPUT_TAIL_BYTES,
  returnedInstead,
  runOn,
  SHORT_TIMEOUT_MS,
  startCheck,
  startFrom,
  STOP_AFTER_MS,
  stopSoon,
  STREAM_ENDINGS,
  timed,
} from "./child-start.js";
import { expectConfigError } from "./config-error.js";
import { errorOf } from "./error-of.js";
import { failedMatching, failureLine, FN_KIWI, measureRequest } from "./fake-children.js";
import { childFixture, childrenFixture, fixturePath } from "./fixture-path.js";
import { requiresRealBunHere } from "./real-bun.js";
import { runToEnd } from "./run-to-end.js";
import { KILL_AFTER_MS, POSIX, RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { suiteTemporaryDir, temporaryDir, temporaryProject } from "./temporary-dir.js";

const FIXTURES = fixturePath("children");

/** A list request on the three-cases benchmark file. */
const LIST = { mode: "list", file: childFixture("three-cases.ts") } as const;

/** What a list request on `three-cases.ts` returns, by id. */
const THREE_CASES_LISTED = {
  status: "ok",
  result: { cases: [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }] },
} as const;

/**
 * The `timeout` of a child that must write before it is killed, long enough for Node to start on a
 * slow machine. The fixtures it kills hang for longer than this plus `RETURN_MARGIN_MS`.
 */
const AFTER_WRITE_TIMEOUT_MS = 5000;

/** The UTF-8 bytes of "€". */
const EURO_BYTES = 3;

/** A request the fixtures ignore. */
const ONCE: ChildRequest = { mode: "once", file: FIXTURES, id: "apple" };

/** Starts the fixture `name` in place of the child entry, on Node, with no import. */
async function startFixture(
  name: string,
  request: ChildRequest = ONCE,
  options: Partial<StartOptions> = {},
): Promise<Outcome> {
  return startFrom(NODE, childrenFixture(name), request, options);
}

const ALLOW_NEWER_MAJOR = "REPSET_ALLOW_NEWER_MAJOR";

const [BUN_MAJOR, BUN_MINOR, BUN_PATCH] = SUPPORTED_VERSIONS.bun.oldest;

/** The oldest Bun repset supports. */
const OLDEST_BUN = `${BUN_MAJOR}.${BUN_MINOR}.${BUN_PATCH}`;

/** The first release of the Bun major after the newest repset supports. */
const NEXT_BUN_MAJOR = `${SUPPORTED_VERSIONS.bun.newestMajor + 1}.0.0`;

/** Puts alone on `PATH` an executable `bun` file holding `content`, and returns its path. */
function executableBun(content: string): string {
  const dir = temporaryProject("repset-bun-", { bun: content });
  const bun = join(dir, "bun");
  chmodSync(bun, 0o755);
  vi.stubEnv("PATH", dir);
  return bun;
}

/** Puts alone on `PATH` a `bun` shell script that prints `printed`, and returns its path. */
function printingBun(printed: string): string {
  return executableBun(`#!/bin/sh\necho '${printed}'\n`);
}

/** Puts alone on `PATH` a `bun` script that is its own interpreter, and returns its path. */
function brokenBun(): string {
  const bun = executableBun("");
  // An empty file would not do: Linux starts it as a shell script.
  writeFileSync(bun, `#!${bun}\n`);
  return bun;
}

/** The code of the error that starting {@link brokenBun} throws. */
const BROKEN_CODE = process.platform === "linux" ? "ELOOP" : "ENOEXEC";

/** How a child ended that the out-of-descriptors fixture started, run on Node with few descriptors. */
function outOfDescriptors(): unknown {
  const script = childrenFixture("out-of-descriptors.ts");
  const run = runToEnd(
    "/bin/sh",
    ["-c", 'ulimit -n 128 && exec "$0" "$@"', process.execPath, script],
    { cwd: FIXTURES },
  );
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout);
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

      describe("when newer majors are not allowed", () => {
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

      describe("when its version is a newer major", () => {
        describe("when newer majors are allowed", () => {
          it("returns its executable and version, without a leading v", async () => {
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
        });

        describe("when newer majors are not allowed", () => {
          it("throws a ConfigError naming the runtime, its version, its executable and the supported versions", async () => {
            vi.stubEnv("PATH", dir.path);
            vi.stubEnv(ALLOW_NEWER_MAJOR, undefined);

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [
              `bun ${process.versions.node}`,
              bun,
              OLDEST_BUN,
              NEXT_BUN_MAJOR,
            ]);
          });
        });
      });

      describe.runIf(POSIX)("when its version is not supported", () => {
        // An oldest release at minor 0 has no older minor in its major to refuse.
        it.runIf(BUN_MINOR > 0)(
          "throws a ConfigError for an older minor with newer majors allowed",
          async () => {
            vi.stubEnv(ALLOW_NEWER_MAJOR, "1");
            const executable = printingBun(`${BUN_MAJOR}.${BUN_MINOR - 1}.${BUN_PATCH + 14}`);

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [executable, OLDEST_BUN]);
          },
        );
      });

      describe.runIf(POSIX)("when what it prints does not start with three numbers", () => {
        it("throws a ConfigError naming the executable and quoting what it printed", async () => {
          const executable = printingBun("v1.4");

          const found = findRuntime("bun", LOOKUP);

          await expectConfigError(found, [executable, '"v1.4"']);
        });
      });

      describe("when its probe fails", () => {
        describe("when it exits non-zero", () => {
          it("throws a ConfigError naming the executable's exit status", async () => {
            vi.stubEnv("PATH", dir.path);
            // Node refuses an unknown option in NODE_OPTIONS with exit status 9, before `--version`.
            vi.stubEnv("NODE_OPTIONS", "--banana");

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [bun, /\b9\b/]);
          });
        });

        describe("when it dies on a signal", () => {
          it.runIf(POSIX)("throws a ConfigError naming the executable's signal", async () => {
            vi.stubEnv("PATH", childrenFixture("bin/killed"));

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [childrenFixture("bin/killed/bun"), /SIGKILL/]);
          });
        });

        describe("when it prints nothing", () => {
          it.runIf(POSIX)("throws a ConfigError naming the probe's command", async () => {
            vi.stubEnv("PATH", childrenFixture("bin/silent"));

            const found = findRuntime("bun", LOOKUP);

            await expectConfigError(found, [`${childrenFixture("bin/silent/bun")} --version`]);
          });
        });

        describe("when it runs past the timeout", () => {
          it.runIf(POSIX)(
            "throws a ConfigError naming the executable and the timeout",
            async () => {
              vi.stubEnv("PATH", childrenFixture("bin/hang"));

              const found = findRuntime("bun", { timeout: SHORT_TIMEOUT_MS });

              await expectConfigError(found, [
                childrenFixture("bin/hang/bun"),
                NAMES_SHORT_TIMEOUT,
              ]);
            },
          );
        });

        describe("when it cannot be started", () => {
          it.runIf(POSIX)(
            "throws a ConfigError naming the executable and the spawn error",
            async () => {
              vi.stubEnv("PATH", childrenFixture("bin/no-interpreter"));

              const found = findRuntime("bun", LOOKUP);

              await expectConfigError(found, [childrenFixture("bin/no-interpreter/bun"), "ENOENT"]);
            },
          );
        });
      });
    });

    describe("when PATH holds it on Windows", () => {
      it.each([
        {
          why: "a quoted entry whose directory name holds a semicolon",
          name: "lime;plum",
          pathTo: (dir: string) => `${FIXTURES};;"${dir}"`,
        },
        {
          why: "an unquoted entry after an empty one",
          name: "lime",
          pathTo: (dir: string) => `${FIXTURES};;${dir}`,
        },
      ])("returns its executable from $why", async ({ name, pathTo }) => {
        const dir = join(temporaryProject("repset-bun-", { [`${name}/apple`]: "" }), name);
        const executable = join(dir, "bun.exe");
        copyFileSync(process.execPath, executable);
        vi.stubEnv("PATH", pathTo(dir));
        // The copy reports Node's version, a newer major than any supported Bun.
        vi.stubEnv(ALLOW_NEWER_MAJOR, "1");
        runOn("win32", process.arch);

        const found = await findRuntime("bun", LOOKUP);

        expect(found).toMatchObject({ runtime: "bun", executable });
      });
    });

    describe.runIf(POSIX)("when a PATH entry holds quotes outside Windows", () => {
      it("returns the executable of the directory whose name holds them", async () => {
        const dir = join(
          temporaryProject("repset-bun-", { '"lime"/bun': `#!/bin/sh\necho ${OLDEST_BUN}\n` }),
          '"lime"',
        );
        const executable = join(dir, "bun");
        chmodSync(executable, 0o755);
        vi.stubEnv("PATH", dir);

        const found = await findRuntime("bun", LOOKUP);

        expect(found).toStrictEqual({ runtime: "bun", executable, version: OLDEST_BUN });
      });
    });

    describe("when the stop signal fires while its probe runs", () => {
      it.runIf(POSIX)("returns undefined", async () => {
        vi.stubEnv("PATH", childrenFixture("bin/hang"));

        const found = await findRuntime("bun", { timeout: KILL_AFTER_MS, signal: stopSoon() });

        expect(found).toBeUndefined();
      });
    });

    describe("when PATH is unset", () => {
      const startDir = process.cwd();

      afterEach(() => {
        process.chdir(startDir);
      });

      it("throws a ConfigError naming the runtime instead of searching the working directory", async () => {
        const dir = temporaryDir("repset-cwd-");
        copyFileSync(process.execPath, join(dir, `bun${extname(process.execPath)}`));
        process.chdir(dir);
        vi.stubEnv("PATH", undefined);
        // A copy found in the working directory would then fail its probe instead of resolving.
        vi.stubEnv("NODE_OPTIONS", "--banana");

        const found = findRuntime("bun", LOOKUP);

        await expectConfigError(found, [/\bbun\b/]);
        // Every error of a probe that ran names its `--version`; one found on no PATH entry does not.
        await expect(found).rejects.not.toThrow(/--version/);
      });
    });
  });
});

describe("startChild", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the child wrote one line that answers its request", () => {
    it("returns the child's own failure", async () => {
      const error = { ...FN_KIWI, teardownError: null };

      const outcome = await startFixture("echo.ts", {
        mode: "once",
        file: failureLine(error),
        id: "apple",
      });

      expect(outcome).toStrictEqual({ status: "failed", error, output: "" });
    });

    describe("when the child then exited non-zero", () => {
      it("keeps the result", async () => {
        const outcome = await startFixture("line-then-exit.ts");

        expect(outcome).toStrictEqual({ status: "ok", result: { status: "ok" }, output: "" });
      });
    });

    describe("when the child then passed its timeout", () => {
      it("keeps the result", async () => {
        const outcome = await startFixture("line-then-hang.ts", ONCE, {
          timeout: AFTER_WRITE_TIMEOUT_MS,
        });

        expect(outcome).toStrictEqual({ status: "ok", result: { status: "ok" }, output: "" });
      });
    });
  });

  describe("when the child left no usable result line", () => {
    it("carries the parse error of a line that is not JSON", async () => {
      const parseError = errorOf(() => JSON.parse("banana"));

      const outcome = await startFixture("echo.ts", { mode: "list", file: "banana\n" });

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringContaining(parseError.message)),
      );
    });

    it("names the spawn error of a child that could not be started", async () => {
      const missing: FoundRuntime = { ...NODE, executable: childrenFixture("banana") };

      const outcome = await startChild(missing, ONCE, {
        timeout: KILL_AFTER_MS,
        nodeImport: undefined,
      });

      expect(outcome).toStrictEqual(failedMatching("child", expect.stringContaining("ENOENT")));
    });

    it.runIf(POSIX)("names the spawn error of a child whose executable cannot run", async () => {
      const broken: FoundRuntime = { ...NODE, executable: brokenBun() };

      const outcome = await startChild(broken, ONCE, {
        timeout: KILL_AFTER_MS,
        nodeImport: undefined,
      });

      expect(outcome).toStrictEqual(failedMatching("child", expect.stringContaining(BROKEN_CODE)));
    });

    it("throws the error of an executable name that no process can have", async () => {
      const started = startChild({ ...NODE, executable: "kiwi\0" }, ONCE, {
        timeout: KILL_AFTER_MS,
        nodeImport: undefined,
      });

      await expect(started).rejects.toMatchObject({ code: "ERR_INVALID_ARG_VALUE" });
    });

    describe("when no file descriptor is left", () => {
      it.runIf(POSIX)("names the spawn error", () => {
        const outcome = outOfDescriptors();

        expect(outcome).toStrictEqual(failedMatching("child", expect.stringContaining("EMFILE")));
      });
    });
  });

  describe("when the child runs past its timeout", () => {
    it("fails in phase child naming the timeout", async () => {
      const outcome = await startFixture("hang.ts", ONCE, { timeout: SHORT_TIMEOUT_MS });

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringMatching(NAMES_SHORT_TIMEOUT)),
      );
    });

    describe("when a process the child started holds its pipes open", () => {
      it("returns in time", async () => {
        const [outcome, elapsed] = await timed(async () =>
          startFixture("hold-pipes.ts", ONCE, { timeout: AFTER_WRITE_TIMEOUT_MS }),
        );

        expect(outcome.output).toContain("plum\n");
        expect(elapsed).toBeLessThan(AFTER_WRITE_TIMEOUT_MS + RETURN_MARGIN_MS);
      });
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
  });

  describe("when the caller's stop signal fired before the start", () => {
    it("ends as stopped before its timeout", async () => {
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
      const outcome = await startChild(
        NODE,
        measureRequest(childFixture("lifecycle.ts"), "steady"),
        {
          timeout: KILL_AFTER_MS,
          nodeImport: "tsx",
        },
      );

      expect(outcome).toMatchObject({
        status: "ok",
        result: { status: "ok", time: { stats: { sampleCount: expect.any(Number) } } },
      });
    });
  });

  describe("from the built dist/children.js", () => {
    it("starts the built child entry beside it", async () => {
      const outcome = await onBuiltNode(LIST, "tsx");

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

/** A request for what the case `id` of the child fixture `name` returns. */
function returnedOf(id: string, name = "returned.ts"): ReturnedValueRequest {
  return { file: childFixture(name), id };
}

describe("startReturnedValue", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the case runs", () => {
    it("returns the encoding of what it returned", async () => {
      const outcome = await startCheck(NODE, returnedOf("list"));

      expect(outcome).toStrictEqual(listReturned());
    });

    it.each([
      { why: "null for undefined", id: "nothing", returned: null },
      { why: "the reason for a value with no encoding", id: "function", returned: "function" },
    ])("returns $why", async ({ id, returned }) => {
      const outcome = await startCheck(NODE, returnedOf(id));

      expect(outcome).toStrictEqual(returnedInstead(returned));
    });

    it("returns the whole encoding of a value of 12 MB", async () => {
      const outcome = await startCheck(NODE, returnedOf("large"));

      expect(isLargeReturned(outcome)).toBe(true);
    });

    it("keeps what the case printed out of the result", async () => {
      const outcome = await startCheck(NODE, returnedOf("loud"));

      expect(outcome).toStrictEqual(listReturned(expect.stringContaining("plum\n")));
      expect(outcome.output).toContain('{"status":"ok","returned":null}\n');
    });
  });

  describe("when the case gives no value", () => {
    it.each([
      { why: "a body that throws", request: returnedOf("kiwi"), phase: "fn", message: "kiwi" },
      {
        why: "a file that does not load",
        request: returnedOf("apple", "top-level-throw.ts"),
        phase: "load",
        message: "banana",
      },
      {
        why: "an id the file does not register",
        request: returnedOf("banana"),
        phase: "load",
        message: expect.stringContaining("banana"),
      },
      {
        why: "an id the file registers twice",
        request: returnedOf("apple/green", "duplicate.ts"),
        phase: "load",
        message: expect.stringContaining("apple/green"),
      },
      {
        why: "a process that exits first",
        request: returnedOf("exit"),
        phase: "child",
        message: expect.stringMatching(/\b3\b/u),
      },
    ])("fails in phase $phase for $why", async ({ request, phase, message }) => {
      const outcome = await startCheck(NODE, request);

      expect(outcome).toMatchObject({ status: "failed", error: { phase, message } });
    });

    it("fails in phase child for an error thrown two timer turns after the body returned", async () => {
      const outcome = await startCheck(NODE, returnedOf("late"));

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.any(String), expect.stringContaining("melon")),
      );
    });

    it("fails in phase child naming the timeout it ran past", async () => {
      const outcome = await startCheck(NODE, returnedOf("loop"), { timeout: SHORT_TIMEOUT_MS });

      expect(outcome).toStrictEqual(
        failedMatching("child", expect.stringMatching(NAMES_SHORT_TIMEOUT)),
      );
    });

    it("ends as stopped when the stop signal fires", async () => {
      const outcome = await startCheck(NODE, returnedOf("loop"), { signal: stopSoon() });

      expect(outcome).toStrictEqual({ status: "stopped", output: "" });
    });
  });

  describe("when the process answers with neither an encoding nor a reason", () => {
    it("fails in phase child quoting the answer", async () => {
      const answer = '{"status":"ok","returned":"banana"}';

      const outcome = await startCheck(
        NODE,
        { file: `${answer}\n`, id: "apple" },
        { entry: childrenFixture("echo.ts") },
      );

      expect(outcome).toStrictEqual(failedMatching("child", expect.stringContaining(answer)));
    });
  });

  describe("when the file leaves a timer open", () => {
    it.each(STREAM_ENDINGS)("exits after its result when the case $act", async ({ id }) => {
      const [outcome, elapsed] = await timed(async () =>
        startCheck(NODE, returnedOf(id, "streams.ts")),
      );

      expect(outcome).toMatchObject({ status: "ok" });
      expect(elapsed).toBeLessThan(KILL_AFTER_MS);
    });

    it.each(MEGABYTE_ENDINGS)("keeps the end of the output when the case $act", async ({ id }) => {
      const outcome = await startCheck(NODE, returnedOf(id, "streams.ts"));

      expect(outcome).toMatchObject({
        status: "ok",
        output: expect.stringContaining(MEGABYTE_END),
      });
    });
  });

  describe("from the built dist/children.js", () => {
    it("starts the built entry beside it", async () => {
      const outcome = await onBuiltNodeCheck(returnedOf("list"), "tsx");

      expect(outcome).toStrictEqual(listReturned());
    });
  });
});
