import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { prepareDesignReports } from "../../scripts/prepare-design-reports.js";
import type { RunOxfmt } from "../../scripts/prepare-design-reports.js";
import { temporaryProject, textsIn } from "../temporary-dir.js";

const SET = "kiwi-set";

const REPORT = join("m2-light", "report.json");

/** A report as the measuring script writes it: compact, one line. */
const COMPACT = '{"schema":1,"results":[{"id":"concat/join","median":4656}],"contests":[]}';

/** A measuring script's marker of an accepted round, a kept file that is not a report. */
const MARKER = '{"round":1,"processes":4}\n';

/** Formats JSON with two-space indents. */
const fakeOxfmt: RunOxfmt = (text) => ({
  status: 0,
  signal: null,
  stdout: `${JSON.stringify(JSON.parse(text), null, 2)}\n`,
  stderr: "",
});

/** A reports directory holding the set {@link SET} with each of `files` at its path inside the set. */
function reportsWith(files: Readonly<Record<string, string>>): string {
  return temporaryProject(
    "prepare-design-reports-",
    Object.fromEntries(Object.entries(files).map(([path, text]) => [join(SET, path), text])),
  );
}

/** Prepares `args` against the reports in `reportsDir`, returning the status and every error printed. */
function prepare(
  reportsDir: string,
  args: readonly string[] = [SET],
  runOxfmt: RunOxfmt = fakeOxfmt,
): { status: 0 | 2; errors: string } {
  const errors: string[] = [];
  const status = prepareDesignReports(args, {
    reportsDir,
    runOxfmt,
    output: { line: () => {}, error: (text) => errors.push(text) },
  });
  return { status, errors: errors.join("\n") };
}

/** A text whose third line holds `held`. */
function onLineThree(held: string): string {
  return `{\n  "id": "concat/join",\n  "stack": ${JSON.stringify(held)}\n}\n`;
}

/** An oxfmt that rejects REPORT and formats every other file. */
const REJECTS_REPORT: RunOxfmt = (text, path) =>
  path.endsWith(REPORT)
    ? { status: 2, signal: null, stdout: "", stderr: "x banana" }
    : fakeOxfmt(text, path);

describe("prepareDesignReports", () => {
  describe("when every file of the set is free of absolute paths", () => {
    it("replaces each plain report with its formatted text gzip-compressed", () => {
      const reportsDir = reportsWith({ [REPORT]: COMPACT });

      const { status } = prepare(reportsDir);

      expect({ status, files: textsIn(join(reportsDir, SET)) }).toStrictEqual({
        status: 0,
        files: { [`${REPORT}.gz`]: fakeOxfmt(COMPACT, REPORT).stdout },
      });
    });

    it("leaves a kept file that is not a report, a README or a round's marker, as it was", () => {
      const readme = "# kiwi-set\n\nMeasured on scripts/design/timing/measure.ts.\n";
      const reportsDir = reportsWith({ "README.md": readme, "round-01.json": MARKER });

      const { status } = prepare(reportsDir);

      expect({ status, files: textsIn(join(reportsDir, SET)) }).toStrictEqual({
        status: 0,
        files: { "README.md": readme, "round-01.json": MARKER },
      });
    });

    it.each([
      { kind: "a relative path in an error stack", held: "at f (dist/child.js:3:9)" },
      { kind: "a path starting with ./", held: "./scripts/x.ts" },
      { kind: "a unit with a slash", held: "ns/op" },
      { kind: "a web address", held: "https://example.com/kiwi/apple" },
    ])("accepts $kind", ({ held }) => {
      const reportsDir = reportsWith({ [REPORT]: onLineThree(held) });

      const { status } = prepare(reportsDir);

      expect(status).toBe(0);
    });
  });

  describe("when a JSON file of the set does not parse", () => {
    it("returns 2 naming it, changing nothing", () => {
      const reportsDir = reportsWith({ "apple.json": COMPACT, [REPORT]: '{"results":' });
      const before = textsIn(reportsDir);

      const { status, errors } = prepare(reportsDir);

      expect({
        status,
        named: errors.includes(REPORT),
        unchanged: textsIn(reportsDir),
      }).toStrictEqual({ status: 2, named: true, unchanged: before });
    });
  });

  describe("when a file of the set holds an absolute path", () => {
    it.each([
      {
        kind: "a POSIX path in an error stack",
        held: "at f (/home/kiwi/repset/dist/child.js:3:9)",
      },
      { kind: "a file URL", held: "at f (file:///Users/kiwi/repset/dist/child.js:3:9)" },
      { kind: "a Windows path", held: "at f (C:\\Users\\kiwi\\repset\\dist\\child.js:3:9)" },
      { kind: "a Windows path with forward slashes", held: "D:/repset" },
      { kind: "a POSIX path after a line break", held: "Error: kiwi\n/home/kiwi/repset" },
      {
        kind: "a POSIX path after a word and a color code",
        held: "kiwi\u001B[31;1m/home/kiwi/repset\u001B[0m",
      },
    ])("returns 2 naming the file and the line, changing nothing, for $kind", ({ held }) => {
      const reportsDir = reportsWith({ [REPORT]: onLineThree(held), "apple.json": COMPACT });
      const before = textsIn(reportsDir);

      const { status, errors } = prepare(reportsDir);

      expect({
        status,
        named: errors.includes(`${REPORT}:3`),
        unchanged: textsIn(reportsDir),
      }).toStrictEqual({ status: 2, named: true, unchanged: before });
    });

    it("finds a Windows path whose folder name starts like an escape, in a file that is not JSON", () => {
      const reportsDir = reportsWith({
        [REPORT]: COMPACT,
        "README.md": "# kiwi-set\n\nRun from C:\\new.\n",
      });

      const { status, errors } = prepare(reportsDir);

      expect({ status, named: errors.includes("README.md:3") }).toStrictEqual({
        status: 2,
        named: true,
      });
    });

    it("finds it inside a report already compressed", () => {
      const reportsDir = reportsWith({ [REPORT]: COMPACT });
      writeFileSync(
        join(reportsDir, SET, "apple.json.gz"),
        gzipSync(onLineThree("at f (/home/kiwi/repset/dist/child.js:3:9)")),
      );
      const before = textsIn(reportsDir);

      const { status, errors } = prepare(reportsDir);

      expect({
        status,
        named: errors.includes("apple.json.gz:3"),
        unchanged: textsIn(reportsDir),
      }).toStrictEqual({ status: 2, named: true, unchanged: before });
    });
  });

  describe("when oxfmt rejects a report", () => {
    it("leaves the set as it was", () => {
      const reportsDir = reportsWith({ "apple.json": COMPACT, [REPORT]: COMPACT });
      const before = textsIn(reportsDir);

      prepare(reportsDir, [SET], REJECTS_REPORT);

      expect(textsIn(reportsDir)).toStrictEqual(before);
    });
  });

  describe("when a signal ends oxfmt", () => {
    it("returns 2 naming the report", () => {
      const reportsDir = reportsWith({ [REPORT]: COMPACT });
      const killedOxfmt: RunOxfmt = () => ({
        status: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "",
      });

      const { status, errors } = prepare(reportsDir, [SET], killedOxfmt);

      expect({ status, errors }).toStrictEqual({
        status: 2,
        errors: expect.stringContaining("report.json"),
      });
    });
  });

  describe("when the arguments are not one existing set", () => {
    it.each([
      { when: "two sets", args: [SET, "apple"] },
      { when: "a directory inside a set", args: [`${SET}/m2-light`] },
    ])("returns 2, leaving every file as it was, given $when", ({ args }) => {
      const reportsDir = reportsWith({ [REPORT]: COMPACT });
      const before = textsIn(reportsDir);

      const { status } = prepare(reportsDir, args);

      expect({ status, unchanged: textsIn(reportsDir) }).toStrictEqual({
        status: 2,
        unchanged: before,
      });
    });

    it("returns 2 naming a set that does not exist", () => {
      const reportsDir = reportsWith({ [REPORT]: COMPACT });

      const { status, errors } = prepare(reportsDir, ["banana-set"]);

      expect({ status, named: errors.includes("banana-set") }).toStrictEqual({
        status: 2,
        named: true,
      });
    });
  });
});
