import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readReport } from "../../scripts/read-report.js";
import { errorOf } from "../helpers/error-of.js";
import { temporaryProject } from "../helpers/temporary-dir.js";

describe("readReport", () => {
  describe("when the file is not a repset report", () => {
    it("throws an error naming the run and the file", () => {
      const path = join(
        temporaryProject("read-report-", { "banana.json": JSON.stringify({ banana: 1 }) }),
        "banana.json",
      );

      const error = errorOf(() => readReport("kiwi", path));

      expect(error.message).toContain("kiwi");
      expect(error.message).toContain(path);
    });
  });
});
