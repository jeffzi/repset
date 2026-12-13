import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { fixturePath, ROOT } from "./fixture-path.js";
import { runToEnd } from "./run-to-end.js";
import { SPAWN_TIMEOUT_MS } from "./spawn-limits.js";
import { escapedPattern } from "./words-in-order.js";

const ENTRY = join(ROOT, "dist", "cli.js");

const LIST = ["--list", "--node-import", "tsx", fixturePath("child", "three-cases.ts")];

/** The flags that import the cli fixture `name` before the entry. */
function importing(name: string): string[] {
  return ["--import", pathToFileURL(fixturePath("cli", name)).href];
}

interface Ended {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the built entry with `args` in a process that reports `versions`, with `flags` for Node. */
function cli(
  versions: Readonly<Record<string, string>>,
  args: readonly string[],
  flags: readonly string[] = [],
): Ended {
  vi.stubEnv("PRETEND_VERSIONS", JSON.stringify(versions));
  const { status, stdout, stderr } = runToEnd(
    process.execPath,
    [...importing("pretend-version.ts"), ...flags, ENTRY, ...args],
    { cwd: ROOT },
  );
  return { code: status, stdout, stderr };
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
  beforeEach(() => {
    vi.stubEnv("REPSET_ALLOW_NEWER_MAJOR", undefined);
  });

  describe("when the runtime that starts it is older than its minimum", () => {
    it.each([
      {
        why: "a Node, whatever the command asks for",
        versions: { node: "25.9.1" },
        args: ["--version"],
        named: ["node 25.9.1", process.execPath],
      },
      {
        why: "a Bun, whatever Node version it reports",
        versions: { node: "26.0.0", bun: "1.3.14" },
        args: ["--version"],
        named: ["bun 1.3.14", process.execPath],
      },
    ])("refuses $why, before any other import", ({ versions, args, named }) => {
      const ended = cli(versions, args, importing("refuse-imports.ts"));

      expect(ended).toStrictEqual(refusal(...named));
    });
  });

  describe("when the runtime that starts it is a newer major", () => {
    it("runs a command that measures nothing", () => {
      const ended = cli({ node: "27.0.0" }, ["--version"]);

      expect(ended).toStrictEqual({
        code: 0,
        stdout: expect.stringMatching(/^\d+\.\d+\.\d+/u),
        stderr: "",
      });
    });

    it("refuses a run that selects it, before any case is listed", () => {
      const ended = cli({ node: "27.0.0-alpha.1" }, LIST);

      expect(ended).toStrictEqual(refusal("node 27.0.0-alpha.1", process.execPath));
    });
  });
});
