import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";

import { prepareDesignReports, realOxfmt } from "../../scripts/prepare-design-reports.js";
import type { RunOxfmt } from "../../scripts/prepare-design-reports.js";
import { temporaryProject } from "../helpers/temporary-dir.js";

const SET = "kiwi-set";

const REPORT = join("m2-light", "report.json");

/** A report as the measuring script writes it: compact, one line. */
const COMPACT = '{"schema":1,"results":[{"id":"concat/join","median":4656}],"contests":[]}';

/** A measuring script's marker of an accepted round, a kept file that is not a report. */
const MARKER = '{"round":1,"processes":4}\n';

/** Formats JSON with two-space indents, rejecting anything else as oxfmt does. */
const fakeOxfmt: RunOxfmt = (text) => {
  try {
    return { status: 0, stdout: `${JSON.stringify(JSON.parse(text), null, 2)}\n`, stderr: "" };
  } catch {
    return { status: 2, stdout: "", stderr: "x Unexpected token" };
  }
};

/** A reports directory holding the set {@link SET} with each of `files` at its path inside the set. */
function reportsWith(files: Readonly<Record<string, string>>): string {
  return temporaryProject(
    "prepare-design-reports-",
    Object.fromEntries(Object.entries(files).map(([path, text]) => [join(SET, path), text])),
  );
}

/** Every file under `dir` by its path inside it, a gzip file read decompressed. */
function textsIn(dir: string): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const bytes = readFileSync(path);
    texts[relative(dir, path)] = (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString(
      "utf8",
    );
  }
  return texts;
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

afterEach(() => {
  vi.useRealTimers();
});

describe("prepareDesignReports", () => {
  describe("when every file of the set is free of absolute paths", () => {
    it("replaces each plain report with its formatted text gzip-compressed, leaving other files as they were", () => {
      const reportsDir = reportsWith({
        [REPORT]: COMPACT,
        "README.md": "# kiwi-set\n\nMeasured on scripts/design/timing/measure.ts.\n",
      });

      const { status } = prepare(reportsDir);

      expect({ status, files: textsIn(join(reportsDir, SET)) }).toStrictEqual({
        status: 0,
        files: {
          [`${REPORT}.gz`]: fakeOxfmt(COMPACT, REPORT).stdout,
          "README.md": "# kiwi-set\n\nMeasured on scripts/design/timing/measure.ts.\n",
        },
      });
    });

    it("leaves a kept JSON file that is not a report, a round's marker, as it was", () => {
      const reportsDir = reportsWith({ [REPORT]: COMPACT, "round-01.json": MARKER });

      const { status } = prepare(reportsDir);

      expect({ status, files: textsIn(join(reportsDir, SET)) }).toStrictEqual({
        status: 0,
        files: { [`${REPORT}.gz`]: fakeOxfmt(COMPACT, REPORT).stdout, "round-01.json": MARKER },
      });
    });

    it("returns 2 naming a JSON file that does not parse, changing nothing", () => {
      const reportsDir = reportsWith({ "apple.json": COMPACT, [REPORT]: '{"results":' });
      const before = textsIn(reportsDir);

      const { status, errors } = prepare(reportsDir);

      expect({
        status,
        named: errors.includes(REPORT),
        unchanged: textsIn(reportsDir),
      }).toStrictEqual({ status: 2, named: true, unchanged: before });
    });

    it("compresses the same report to the same bytes whatever its name and the time it runs", () => {
      const first = reportsWith({ "apple.json": COMPACT });
      const second = reportsWith({ "banana.json": COMPACT });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      prepare(first);
      vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));

      prepare(second);

      expect(readFileSync(join(second, SET, "banana.json.gz"))).toStrictEqual(
        readFileSync(join(first, SET, "apple.json.gz")),
      );
    });

    it("accepts relative paths, case ids and web addresses", () => {
      const reportsDir = reportsWith({
        [REPORT]: onLineThree(
          "at f (dist/child.js:3:9) ./scripts/x.ts ns/op https://example.com/kiwi/apple",
        ),
      });

      const { status, errors } = prepare(reportsDir);

      expect({ status, errors }).toStrictEqual({ status: 0, errors: "" });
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
      { kind: "a Windows path with forward slashes", held: "D:/kiwi/repset/dist/child.js" },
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

    it("finds it on its line in a file that is not a report", () => {
      const reportsDir = reportsWith({
        [REPORT]: COMPACT,
        "README.md": "# kiwi-set\n\nRun from /Users/kiwi/repset.\n",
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
    it("returns 2 naming the report and leaves the set as it was", () => {
      const reportsDir = reportsWith({ "apple.json": COMPACT, [REPORT]: COMPACT });
      const before = textsIn(reportsDir);
      const rejectsReport: RunOxfmt = (text, path) =>
        path.endsWith(REPORT)
          ? { status: 2, stdout: "", stderr: "x banana" }
          : fakeOxfmt(text, path);

      const { status, errors } = prepare(reportsDir, [SET], rejectsReport);

      expect({
        status,
        named: errors.includes(REPORT),
        unchanged: textsIn(reportsDir),
      }).toStrictEqual({ status: 2, named: true, unchanged: before });
    });
  });

  describe("when the arguments are not one existing set", () => {
    it.each([
      { when: "no set", args: [] },
      { when: "two sets", args: [SET, "apple"] },
    ])("returns 2 and changes nothing given $when", ({ args }) => {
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

describe("realOxfmt", () => {
  it("returns the project's oxfmt output for the text, parsed by the path's file type", () => {
    const run = realOxfmt(COMPACT, REPORT);

    expect({ status: run.status, parsed: JSON.parse(run.stdout) }).toStrictEqual({
      status: 0,
      parsed: JSON.parse(COMPACT),
    });
  });
});
