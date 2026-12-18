import { readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { checkCoverageFresh } from "../../scripts/check-coverage-fresh.js";
import { temporaryProject } from "../temporary-dir.js";

const COVERAGE_MTIME = 1_700_000_000;
const OLDER = COVERAGE_MTIME - 100;

/** An input under each of `src/`, `tests/` and `scripts/`, and the Vitest config, all older than the report. */
const OLDER_INPUTS: Record<string, number> = {
  "src/query.ts": OLDER,
  "tests/query.test.ts": OLDER,
  "scripts/build.ts": OLDER,
  "vitest.config.ts": OLDER,
};

/**
 * A throwaway project holding {@link OLDER_INPUTS} and each of `files` at its mtime, and a coverage
 * report at `coverageMtime`.
 */
function createProject(files: Record<string, number>, coverageMtime: number): string {
  const report = join("coverage", "coverage-final.json");
  const timeOf = { ...OLDER_INPUTS, ...files, [report]: coverageMtime };
  const dir = temporaryProject("coverage-fresh-", {
    ...Object.fromEntries(Object.keys(timeOf).map((path) => [path, ""])),
    [report]: "{}",
  });
  for (const [path, mtime] of Object.entries(timeOf)) utimesSync(join(dir, path), mtime, mtime);
  // Last, because writing a child bumps its directory's mtime.
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) utimesSync(join(entry.parentPath, entry.name), OLDER, OLDER);
  }
  return dir;
}

describe("checkCoverageFresh", () => {
  describe("when no input is newer than the coverage report", () => {
    it("returns without throwing", () => {
      const dir = createProject({ "src/query.ts": COVERAGE_MTIME }, COVERAGE_MTIME);

      const check = (): void => {
        checkCoverageFresh(dir);
      };

      expect(check).not.toThrow();
    });
  });

  describe("when there is no coverage report", () => {
    it("returns without throwing", () => {
      const dir = temporaryProject("coverage-fresh-", { "src/query.ts": "" });

      const check = (): void => {
        checkCoverageFresh(dir);
      };

      expect(check).not.toThrow();
    });
  });

  describe("when only Python bytecode under tests/ is newer than the coverage report", () => {
    it("returns without throwing", () => {
      const dir = createProject(
        {
          "tests/scripts/test_stats.py": OLDER,
          "tests/scripts/__pycache__/test_stats.pyc": COVERAGE_MTIME + 100,
        },
        COVERAGE_MTIME,
      );

      const check = (): void => {
        checkCoverageFresh(dir);
      };

      expect(check).not.toThrow();
    });
  });

  describe("when the only newer input is not a source file", () => {
    it.each([
      { input: "src", why: "src/ itself, as when a file in it was deleted" },
      { input: "src/measure", why: "a directory below src/" },
      { input: "vitest.config.ts", why: "the Vitest config" },
    ])("throws naming $input, $why", ({ input }) => {
      const dir = createProject({ "src/measure/clock.ts": OLDER }, COVERAGE_MTIME);
      const later = COVERAGE_MTIME + 100;
      utimesSync(join(dir, input), later, later);

      const check = (): void => {
        checkCoverageFresh(dir);
      };

      expect(check).toThrow(` ${input} `);
    });
  });

  describe("when a script source is newer than the coverage report", () => {
    it("throws naming the source by its path from the project root", () => {
      const source = "scripts/design/contests/count.ts";
      const dir = createProject({ [source]: COVERAGE_MTIME + 100 }, COVERAGE_MTIME);

      const check = (): void => {
        checkCoverageFresh(dir);
      };

      expect(check).toThrow(` ${source}`);
    });
  });

  describe.each(["scripts/design/tables", "scripts/design/reports/floor-m2"])(
    "when only the data directory %s is newer than the coverage report",
    (directory) => {
      it("returns without throwing", () => {
        const dir = createProject({ [`${directory}/data.txt`]: OLDER }, COVERAGE_MTIME);
        const later = COVERAGE_MTIME + 100;
        utimesSync(join(dir, directory), later, later);

        const check = (): void => {
          checkCoverageFresh(dir);
        };

        expect(check).not.toThrow();
      });
    },
  );

  describe("when a Python test source is newer than the coverage report", () => {
    it("throws naming the source", () => {
      const source = "tests/scripts/test_stats.py";
      const dir = createProject(
        {
          [source]: COVERAGE_MTIME + 100,
          "tests/scripts/__pycache__/test_stats.pyc": OLDER,
        },
        COVERAGE_MTIME,
      );

      const check = (): void => {
        checkCoverageFresh(dir);
      };

      expect(check).toThrow(source);
    });
  });
});
