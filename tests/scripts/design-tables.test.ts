import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { generateTables } from "../../scripts/design-tables.js";
import type { DesignTable, RunCommand } from "../../scripts/design-tables.js";
import { temporaryProject } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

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

/** One command the fake runner was asked to run. */
interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

/** A runner that records each command and answers it with `status` and `stdout`. */
function fakeRunner(status: number | null, stdout: string): { run: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunCommand = (command, args, cwd) => {
    calls.push({ command, args, cwd });
    return { status, stdout, stderr: "banana failed" };
  };
  return { run, calls };
}

/** A fresh directory holding each of `files`, removed when the test ends. */
function createProject(files: Readonly<Record<string, string>>): string {
  return temporaryProject("design-tables-", files);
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

/** The UTF-8 text of `path` under `root`. */
function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

describe("generateTables", () => {
  describe("when every set a table reads exists", () => {
    it("writes the command's output to <script>-<set>-<table>.txt and returns 0", () => {
      const root = createProject({ [`${REPORTS}/aa-runner/a.json.gz`]: "" });
      const { run } = fakeRunner(0, "the windows table\n");

      const { status } = generate(root, [WINDOWS], run);

      expect({ status, output: read(root, WINDOWS_OUTPUT) }).toStrictEqual({
        status: 0,
        output: "the windows table\n",
      });
    });

    it("runs a TypeScript script under node with tsx from the root, on the set's reports in order, asking for the table", () => {
      const root = createProject({
        [`${REPORTS}/aa-runner/b.json.gz`]: "",
        [`${REPORTS}/aa-runner/a.json.gz`]: "",
        [`${REPORTS}/aa-runner/a.header.txt`]: "",
        [`${REPORTS}/aa-runner/rejected/c.json.gz`]: "",
      });
      const { run, calls } = fakeRunner(0, "");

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
      const root = createProject({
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
      const { run, calls } = fakeRunner(0, "");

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

  describe("when a table reads no set", () => {
    it("writes the command's output", () => {
      const root = createProject({});
      const table: DesignTable = {
        script: "scripts/design/contests/simulate.py",
        args: ["--seed", "7"],
        name: "seed-7",
        table: "correction",
      };
      const { run } = fakeRunner(0, "the correction table\n");

      const { status } = generate(root, [table], run);

      expect({
        status,
        output: read(root, `${TABLES}/simulate-seed-7-correction.txt`),
      }).toStrictEqual({ status: 0, output: "the correction table\n" });
    });
  });

  describe("when none of a table's sets exists and it has no output file", () => {
    it("returns 0 without running it or writing its file", () => {
      const root = createProject({});
      const { run, calls } = fakeRunner(0, "the windows table\n");

      const { status } = generate(root, [WINDOWS], run);

      expect({ status, calls, written: existsSync(join(root, WINDOWS_OUTPUT)) }).toStrictEqual({
        status: 0,
        calls: [],
        written: false,
      });
    });

    it("names the table as not yet measured", () => {
      const root = createProject({});
      const { run } = fakeRunner(0, "");

      const { printed } = generate(root, [WINDOWS], run);

      expect(printed).toStrictEqual([
        expect.stringMatching(wordsInOrder("analyze-aa-aa-runner-windows.txt", "not yet measured")),
      ]);
    });
  });

  describe("when a table's output file exists and a set it reads is missing", () => {
    it("returns 2 naming the set, without running it", () => {
      const table: DesignTable = { ...WINDOWS, name: "kiwi" };
      const root = createProject({ [`${TABLES}/analyze-aa-kiwi-windows.txt`]: "kept\n" });
      const { run, calls } = fakeRunner(0, "");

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
      const root = createProject({ [`${REPORTS}/aa-m2-light-1/a.json.gz`]: "" });
      const table: DesignTable = {
        script: "scripts/design/contests/analyze-aa.ts",
        args: [{ reportsOf: "aa-m2-light-1" }, { reportsOf: "aa-m2-light-2" }],
        name: "aa-m2-light",
        table: "windows",
      };
      const { run, calls } = fakeRunner(0, "");

      const { status, printed } = generate(root, [table], run);

      expect({ status, calls, printed }).toStrictEqual({
        status: 0,
        calls: [],
        printed: [
          expect.stringMatching(
            wordsInOrder("analyze-aa-aa-m2-light-windows.txt", "not yet measured"),
          ),
        ],
      });
    });
  });

  describe("when a table's command exits non-zero", () => {
    it("returns 2 naming the script, the set and the table, and leaves the table's file as it was", () => {
      const root = createProject({
        [`${REPORTS}/aa-runner/a.json.gz`]: "",
        [WINDOWS_OUTPUT]: "kept\n",
      });
      const { run } = fakeRunner(2, "half a table\n");

      const { status, printed } = generate(root, [WINDOWS], run);

      expect({ status, printed, output: read(root, WINDOWS_OUTPUT) }).toStrictEqual({
        status: 2,
        printed: [expect.stringMatching(wordsInOrder("analyze-aa.ts", "aa-runner", "windows"))],
        output: "kept\n",
      });
    });
  });

  describe("when a signal ends a table's command", () => {
    it("returns 2 saying a signal ended it, and leaves the table's file as it was", () => {
      const root = createProject({
        [`${REPORTS}/aa-runner/a.json.gz`]: "",
        [WINDOWS_OUTPUT]: "kept\n",
      });
      const { run } = fakeRunner(null, "half a table\n");

      const { status, printed } = generate(root, [WINDOWS], run);

      expect({ status, printed, output: read(root, WINDOWS_OUTPUT) }).toStrictEqual({
        status: 2,
        printed: [expect.stringMatching(wordsInOrder("analyze-aa.ts", "signal"))],
        output: "kept\n",
      });
    });
  });
});
