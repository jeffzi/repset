import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { parsedJson, readReport } from "../../scripts/read-report.js";
import { errorOf } from "../error-of.js";
import { reportOf } from "../report-results.js";
import { temporaryProject } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const PROJECT_PREFIX = "read-report-";

/** The path of a file named `name` holding `text`, in a fresh temporary project. */
function fileHolding(name: string, text: string): string {
  return join(temporaryProject(PROJECT_PREFIX, { [name]: text }), name);
}

describe("readReport", () => {
  describe("when the file is not a repset report", () => {
    it("throws an error naming the run and the file", () => {
      const path = fileHolding("banana.json", JSON.stringify({ banana: 1 }));

      const error = errorOf(() => readReport("kiwi", path));

      expect(error.message).toContain("kiwi");
      expect(error.message).toContain(path);
    });
  });

  describe("when the file is gzip-compressed", () => {
    it("reads the same report as its uncompressed file", () => {
      const text = JSON.stringify(reportOf([]));
      const dir = temporaryProject(PROJECT_PREFIX, { "report.json": text });
      writeFileSync(join(dir, "report.json.gz"), gzipSync(text));

      const report = readReport("kiwi", join(dir, "report.json.gz"));

      expect(report).toStrictEqual(readReport("kiwi", join(dir, "report.json")));
    });
  });

  describe("when a .json.gz file is not gzip-compressed", () => {
    it("throws an error naming the run and the file", () => {
      const path = fileHolding("report.json.gz", JSON.stringify(reportOf([])));

      const error = errorOf(() => readReport("kiwi", path));

      expect(error.message).toContain("kiwi");
      expect(error.message).toContain(path);
    });
  });
});

describe("parsedJson", () => {
  describe("when the text is not JSON", () => {
    it("throws naming the text's source, then the parser's reason", () => {
      const parseError = errorOf(() => JSON.parse("banana"));

      const error = errorOf(() => parsedJson("banana", "kiwi.json"));

      expect(error.message).toMatch(wordsInOrder("kiwi.json", parseError.message));
    });
  });
});
