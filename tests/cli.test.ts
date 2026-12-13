import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { fixturePath, ROOT } from "./fixture-path.js";
import { runToEnd } from "./run-to-end.js";
import { KILL_AFTER_MS, SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { escapedPattern } from "./words-in-order.js";

const ENTRY = join(ROOT, "dist", "cli.js");

/** The flags that import the cli fixture `name` before the entry. */
function importing(name: string): string[] {
  return ["--import", pathToFileURL(fixturePath("cli", name)).href];
}

interface Ended {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Makes the processes the test starts report `versions`, and returns the flags that do it. */
function pretending(versions: Readonly<Record<string, string>>): string[] {
  vi.stubEnv("PRETEND_VERSIONS", JSON.stringify(versions));
  return importing("pretend-version.ts");
}

/** Runs the built entry with `--version` in a process that reports `versions`, with `flags` for Node. */
function cli(versions: Readonly<Record<string, string>>, flags: readonly string[] = []): Ended {
  const { status, stdout, stderr } = runToEnd(
    process.execPath,
    [...pretending(versions), ...flags, ENTRY, "--version"],
    { cwd: ROOT },
  );
  return { code: status, stdout, stderr };
}

/** Runs the built entry with `args` where the config file leaves a timer open. */
function cliWithOpenTimer(...args: readonly string[]): Ended {
  const { status, stdout, stderr } = runToEnd(process.execPath, [ENTRY, ...args], {
    cwd: fixturePath("cli", "open-timer"),
  });
  return { code: status, stdout, stderr };
}

/** The exit code of the built entry, started with `flags` for Node, when no write to stderr can succeed. */
function codeWithReadOnlyStderr(flags: readonly string[]): number | null {
  const readOnly = openSync(ENTRY, "r");
  onTestFinished(() => {
    closeSync(readOnly);
  });
  return runToEnd(process.execPath, [...flags, ENTRY, "--version"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", readOnly],
  }).status;
}

/** The exit code of the built entry, started with `flags` for Node once stderr's reader is gone. */
async function codeWithClosedStderr(flags: readonly string[]): Promise<unknown> {
  const child = spawn(
    process.execPath,
    [...importing("wait-for-stdin.ts"), ...flags, ENTRY, "--version"],
    {
      cwd: ROOT,
      stdio: ["pipe", "ignore", "pipe"],
      timeout: KILL_AFTER_MS,
      killSignal: "SIGKILL",
    },
  );
  const exited = once(child, "exit");
  const closed = once(child.stderr, "close");
  child.stderr.destroy();
  await closed;
  child.stdin.end();
  const [code] = await exited;
  return code;
}

/** What a refused run leaves: exit code 2, nothing on stdout and `named` on stderr, in order. */
function refusal(...named: readonly string[]): object {
  const escaped = named.map((text) => escapedPattern(text));
  return {
    code: 2,
    stdout: "",
    stderr: expect.stringMatching(new RegExp(escaped.join("[^]*"), "u")),
  };
}

describe("the repset command", { timeout: SPAWN_TIMEOUT_MS }, () => {
  describe("when the runtime that starts it is older than its minimum", () => {
    it.each([
      {
        why: "a Node",
        versions: { node: "25.9.1" },
        named: ["node 25.9.1", process.execPath],
      },
      {
        why: "a Bun, whatever Node version it reports",
        versions: { node: "26.0.0", bun: "1.3.14" },
        named: ["bun 1.3.14", process.execPath],
      },
    ])("refuses $why, before any other import", ({ versions, named }) => {
      const ended = cli(versions, importing("refuse-imports.ts"));

      expect(ended).toStrictEqual(refusal(...named));
    });

    it("exits 141 when stderr's reader is gone", async () => {
      const code = await codeWithClosedStderr(pretending({ node: "25.9.1" }));

      expect(code).toBe(141);
    });

    it("exits 141 when the write fails as Windows reports a reader that is gone", () => {
      const ended = cli({ node: "25.9.1" }, importing("stderr-ends.ts"));

      expect(ended.code).toBe(141);
    });

    it("exits 1 when the refusal cannot be written for another reason", () => {
      const code = codeWithReadOnlyStderr(pretending({ node: "25.9.1" }));

      expect(code).toBe(1);
    });
  });

  describe("when the runtime that starts it is a newer major", () => {
    it("runs a command that measures nothing", () => {
      const ended = cli({ node: "27.0.0" });

      expect(ended).toStrictEqual({
        code: 0,
        stdout: expect.stringMatching(/^\d+\.\d+\.\d+/u),
        stderr: "",
      });
    });
  });

  describe("when the config file leaves a timer open", () => {
    it("exits with the code of a command that failed", () => {
      const ended = cliWithOpenTimer("--list", "--filter", "banana");

      expect(ended).toStrictEqual({
        code: 2,
        stdout: "",
        stderr: expect.stringContaining("banana"),
      });
    });

    it("writes an output larger than a pipe holds whole, then exits", () => {
      const { code, stdout } = cliWithOpenTimer("--list");

      const ids = Array.from({ length: 1000 }, (_, index) => `${index}-${"kiwi".repeat(50)}\n`);
      expect({ code, stdout }).toStrictEqual({ code: 0, stdout: ids.join("") });
    });
  });

  describe("when the command crashes with a timer left open", () => {
    it("writes the whole crash report on stderr, then exits 1", () => {
      const { status, stderr } = runToEnd(
        process.execPath,
        [...importing("crash.ts"), ENTRY, "--version"],
        { cwd: ROOT },
      );

      const lastLine = stderr.trimEnd().split("\n").at(-1);
      expect({
        status,
        messageLength: /(?:banana)+/u.exec(stderr)?.[0].length,
        lastLine,
      }).toStrictEqual({
        status: 1,
        messageLength: 300_000,
        lastLine: expect.stringContaining("/issues/new?"),
      });
    });

    it("exits 1 when the crash report cannot be written", () => {
      const code = codeWithReadOnlyStderr(importing("crash.ts"));

      expect(code).toBe(1);
    });
  });
});
