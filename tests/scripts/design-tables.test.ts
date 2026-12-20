import { describe, expect, it } from "vitest";

import type { RunEnd } from "../../scripts/command-run.js";
import { generateTables, runCommand } from "../../scripts/design-tables.js";
import type { DesignTable, RunCommand } from "../../scripts/design-tables.js";
import { temporaryProject, textAt } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

/** The prefix of each test project directory. */
const PREFIX = "design-tables-";

const REPORTS = "scripts/design/reports";

const TABLES = "scripts/design/tables";

/** A table of `analyze-aa.ts` reading the reports of the set `aa-runner`. */
const WINDOWS: DesignTable = {
  script: "scripts/design/contests/analyze-aa.ts",
  args: [{ reportsOf: "aa-runner" }],
  name: "aa-runner",
  table: "windows",
};

/** Where {@link WINDOWS} is written, from the root. */
const WINDOWS_OUTPUT = `${TABLES}/analyze-aa-aa-runner-windows.txt`;

const EXITED_0: RunEnd = { status: 0, signal: null };

const EXITED_2: RunEnd = { status: 2, signal: null };

/** One command the fake runner was asked to run. */
interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

/** A runner that records each command and answers it with `stdout`, ended as `end` says. */
function fakeRunner(end: RunEnd, stdout: string): { run: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunCommand = (command, args, cwd) => {
    calls.push({ command, args, cwd });
    return { ...end, stdout, stderr: "banana failed" };
  };
  return { run, calls };
}

/** Generates `tables` under `root` with `run`, returning the status and every printed line. */
function generate(
  root: string,
  tables: readonly DesignTable[],
  run: RunCommand,
): { status: number; printed: string[] } {
  const printed: string[] = [];
  const status = generateTables({
    root,
    tables,
    run,
    print: (line) => printed.push(line),
    printError: (line) => printed.push(line),
  });
  return { status, printed };
}

describe("generateTables", () => {
  describe("when every set a table reads exists", () => {
    it("writes the command's output to <script>-<set>-<table>.txt", () => {
      const root = temporaryProject(PREFIX, { [`${REPORTS}/aa-runner/a.json.gz`]: "" });
      const { run } = fakeRunner(EXITED_0, "the windows table\n");

      const { status } = generate(root, [WINDOWS], run);

      expect({ status, output: textAt(root, WINDOWS_OUTPUT) }).toStrictEqual({
        status: 0,
        output: "the windows table\n",
      });
    });

    it("runs a TypeScript script under node with tsx from the root, on the set's reports in order, asking for the table", () => {
      const root = temporaryProject(PREFIX, {
        [`${REPORTS}/aa-runner/b.json.gz`]: "",
        [`${REPORTS}/aa-runner/a.json.gz`]: "",
        [`${REPORTS}/aa-runner/a.header.txt`]: "",
        [`${REPORTS}/aa-runner/rejected/c.json.gz`]: "",
      });
      const { run, calls } = fakeRunner(EXITED_0, "");

      generate(root, [WINDOWS], run);

      expect(calls).toStrictEqual([
        {
          command: process.execPath,
          args: [
            "--import",
            "tsx",
            WINDOWS.script,
            `${REPORTS}/aa-runner/a.json.gz`,
            `${REPORTS}/aa-runner/b.json.gz`,
            "--table",
            "windows",
          ],
          cwd: root,
        },
      ]);
    });

    it("runs a Python script with uv on the locked environment, passing a set's directory or a path inside it", () => {
      const root = temporaryProject(PREFIX, {
        [`${REPORTS}/empty-body-ratio-decision/m2-light/node-sorting.jsonl`]: "",
      });
      const table: DesignTable = {
        script: "scripts/design/timing/empty_body_ratio.py",
        args: [
          "--decision",
          { set: "empty-body-ratio-decision" },
          { set: "empty-body-ratio-decision", path: "m2-light" },
        ],
        name: "empty-body-ratio-decision",
        table: "placement",
      };
      const { run, calls } = fakeRunner(EXITED_0, "");

      generate(root, [table], run);

      expect(calls).toStrictEqual([
        {
          command: "uv",
          args: [
            "run",
            "--locked",
            table.script,
            "--decision",
            `${REPORTS}/empty-body-ratio-decision`,
            `${REPORTS}/empty-body-ratio-decision/m2-light`,
            "--table",
            "placement",
          ],
          cwd: root,
        },
      ]);
    });
  });

  describe("when a table's output file exists and a set it reads is missing", () => {
    it("returns 2 naming the set, without running it", () => {
      const table: DesignTable = { ...WINDOWS, name: "kiwi" };
      const root = temporaryProject(PREFIX, {
        [`${TABLES}/analyze-aa-kiwi-windows.txt`]: "kept\n",
      });
      const { run, calls } = fakeRunner(EXITED_0, "");

      const { status, printed } = generate(root, [table], run);

      expect({ status, calls, printed }).toStrictEqual({
        status: 2,
        calls: [],
        printed: [expect.stringMatching(wordsInOrder("aa-runner"))],
      });
    });
  });

  describe("when one set a table reads exists, another is missing and it has no output file", () => {
    it("returns 0 naming the table as not yet measured, without running it", () => {
      const root = temporaryProject(PREFIX, { [`${REPORTS}/aa-m2-light-1/a.json.gz`]: "" });
      const table: DesignTable = {
        script: "scripts/design/contests/analyze-aa.ts",
        args: [{ reportsOf: "aa-m2-light-1" }, { reportsOf: "aa-m2-light-2" }],
        name: "aa-m2-light",
        table: "windows",
      };
      const { run, calls } = fakeRunner(EXITED_0, "");

      const { status, printed } = generate(root, [table], run);

      expect({ status, calls, printed }).toStrictEqual({
        status: 0,
        calls: [],
        printed: [expect.stringMatching(wordsInOrder("analyze-aa-aa-m2-light-windows.txt"))],
      });
    });
  });

  describe("when a table's command exits non-zero", () => {
    it("returns 2 naming the script, the set and the table", () => {
      const root = temporaryProject(PREFIX, { [`${REPORTS}/aa-runner/a.json.gz`]: "" });
      const { run } = fakeRunner(EXITED_2, "half a table\n");

      const { status, printed } = generate(root, [WINDOWS], run);

      expect({ status, printed }).toStrictEqual({
        status: 2,
        printed: [expect.stringMatching(wordsInOrder("analyze-aa.ts", "aa-runner", "windows"))],
      });
    });

    it("leaves the table's file as it was", () => {
      const root = temporaryProject(PREFIX, {
        [`${REPORTS}/aa-runner/a.json.gz`]: "",
        [WINDOWS_OUTPUT]: "kept\n",
      });
      const { run } = fakeRunner(EXITED_2, "half a table\n");

      generate(root, [WINDOWS], run);

      expect(textAt(root, WINDOWS_OUTPUT)).toBe("kept\n");
    });
  });

  describe("when a table fails before a later one", () => {
    /** Generates a failing cells table, then the windows table, in a fresh project. */
    function failingThenWindows(): { root: string; status: number } {
      const root = temporaryProject(PREFIX, { [`${REPORTS}/aa-runner/a.json.gz`]: "" });
      const failing: DesignTable = { ...WINDOWS, table: "cells" };
      const run: RunCommand = (_command, args) => ({
        ...(args.includes("cells") ? EXITED_2 : EXITED_0),
        stdout: "the windows table\n",
        stderr: "",
      });
      return { root, status: generate(root, [failing, WINDOWS], run).status };
    }

    it("returns 2", () => {
      const { status } = failingThenWindows();

      expect(status).toBe(2);
    });

    it("still writes the later one", () => {
      const { root } = failingThenWindows();

      expect(textAt(root, WINDOWS_OUTPUT)).toBe("the windows table\n");
    });
  });

  describe("when a signal ends a table's command", () => {
    it("returns 2 naming the table's script and the signal", () => {
      const root = temporaryProject(PREFIX, { [`${REPORTS}/aa-runner/a.json.gz`]: "" });
      const { run } = fakeRunner({ status: null, signal: "SIGKILL" }, "half a table\n");

      const { status, printed } = generate(root, [WINDOWS], run);

      expect({ status, printed }).toStrictEqual({
        status: 2,
        printed: [expect.stringMatching(wordsInOrder("analyze-aa.ts", "SIGKILL"))],
      });
    });
  });

  describe("when a table's command printed past its buffer and was then killed", () => {
    it("returns 2 naming the table's script and the buffer error rather than the signal", () => {
      const root = temporaryProject(PREFIX, { [`${REPORTS}/aa-runner/a.json.gz`]: "" });
      const error = Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" });
      const run: RunCommand = () => ({
        status: null,
        signal: "SIGTERM",
        error,
        stdout: "",
        stderr: "",
      });

      const { status, printed } = generate(root, [WINDOWS], run);

      expect({ status, printed }).toStrictEqual({
        status: 2,
        printed: [expect.stringMatching(wordsInOrder("analyze-aa.ts", "spawnSync node ENOBUFS"))],
      });
      expect(printed.join("\n")).not.toMatch(/SIGTERM/u);
    });
  });
});

describe("runCommand", () => {
  describe("when the command cannot start", () => {
    it("reports the spawn error with an empty stderr", () => {
      const root = temporaryProject(PREFIX, {});

      const { error, stderr } = runCommand("banana", [], root);

      expect({
        code: error === undefined ? undefined : Reflect.get(error, "code"),
        stderr,
      }).toStrictEqual({
        code: "ENOENT",
        stderr: "",
      });
    });
  });

  describe("when the command starts", () => {
    it("passes its stderr through", () => {
      const root = temporaryProject(PREFIX, {});

      const { error, stderr } = runCommand(
        process.execPath,
        ["--eval", 'process.stderr.write("apple")'],
        root,
      );

      expect({ error, stderr }).toStrictEqual({ error: undefined, stderr: "apple" });
    });
  });
});
