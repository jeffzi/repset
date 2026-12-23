import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { RunEnd } from "../../scripts/command-run.js";
import { readRepsetRun, repsetEnv, repsetReading } from "../../scripts/timing-checks/repset-run.js";
import { errorOf } from "../error-of.js";
import { ROOT } from "../fixture-path.js";
import { reportFile } from "../report-file.js";
import { failed, flatStats, measured, reportOf } from "../report-results.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

describe("repsetEnv", () => {
  describe("when no count is given", () => {
    it("copies the inherited environment without REPSET_CALLS_PER_SAMPLE", () => {
      vi.stubEnv("REPSET_CALLS_PER_SAMPLE", "1");
      vi.stubEnv("REPSET_ENV_FRUIT", "kiwi");

      const env = repsetEnv();

      expect(env).not.toHaveProperty("REPSET_CALLS_PER_SAMPLE");
      expect(env["REPSET_ENV_FRUIT"]).toBe("kiwi");
    });
  });

  describe("when a count is given", () => {
    it("sets REPSET_CALLS_PER_SAMPLE to the count over the inherited value", () => {
      vi.stubEnv("REPSET_CALLS_PER_SAMPLE", "1");
      vi.stubEnv("REPSET_ENV_FRUIT", "kiwi");

      const env = repsetEnv(4);

      expect(env["REPSET_CALLS_PER_SAMPLE"]).toBe("4");
      expect(env["REPSET_ENV_FRUIT"]).toBe("kiwi");
    });
  });
});

/** A repset check that accepts every result. */
function acceptAll(): void {
  // Every result passes.
}

const EXITED_0: RunEnd = { status: 0, signal: null };

const EXITED_1: RunEnd = { status: 1, signal: null };

describe("repsetReading", () => {
  describe("when the run exited 0 with one timed result", () => {
    it("returns the result's median and sampling, with the report's minTime", () => {
      const result = measured("kiwi", "node", flatStats(1234.5));
      const sampling = result.measurements[0].time?.sampling;
      const path = reportFile({
        ...reportOf([result]),
        options: { ...reportOf([]).options, minTime: 250 },
      });

      const reading = repsetReading("kiwi", EXITED_0, path, acceptAll);

      expect(reading).toStrictEqual({
        median: 1234.5,
        callsPerSample: sampling?.callsPerSample,
        sampleCount: 64,
        timerResolutionNs: sampling?.timerResolutionNs,
        timingMs: sampling?.timingMs,
        minTime: 250,
      });
    });
  });

  describe("when the run exited 1", () => {
    describe("when the report holds a failed result", () => {
      it("names the case's phase and message", () => {
        const path = reportFile(reportOf([failed("kiwi", "setup", "banana split")]));

        const error = errorOf(() => repsetReading("kiwi", EXITED_1, path, acceptAll));

        expect(error.message).toMatch(wordsInOrder("kiwi", "setup", "banana split"));
      });
    });

    describe("when the command left no report", () => {
      it("says how the command ended", () => {
        const path = join(temporaryDir("repset-run-"), "missing.json");

        const error = errorOf(() => repsetReading("kiwi", EXITED_1, path, acceptAll));

        expect(error.message).toMatch(wordsInOrder("kiwi", 1));
      });
    });
  });

  describe("when a signal killed the run", () => {
    it("names the signal even when the report holds a failed result", () => {
      const path = reportFile(reportOf([failed("kiwi", "setup", "banana split")]));

      const error = errorOf(() =>
        repsetReading("kiwi", { status: null, signal: "SIGKILL" }, path, acceptAll),
      );

      expect(error.message).toMatch(wordsInOrder("kiwi", "SIGKILL"));
    });
  });

  describe("when the run exited 0", () => {
    describe.each([
      { holding: "no result", results: [] },
      {
        holding: "two results",
        results: [measured("kiwi", "node", flatStats(1)), measured("fig", "node", flatStats(1))],
      },
    ])("when the report holds $holding", ({ results }) => {
      it("throws naming the count", () => {
        const path = reportFile(reportOf(results));

        const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

        expect(error.message).toMatch(wordsInOrder("kiwi", String(results.length)));
      });
    });

    describe("when its one result failed", () => {
      it("names the case's phase and message", () => {
        const path = reportFile(reportOf([failed("kiwi", "fn", "banana split")]));

        const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

        expect(error.message).toMatch(wordsInOrder("kiwi", "fn", "banana split"));
      });
    });

    describe("when its one result holds no time", () => {
      it("throws naming the case", () => {
        const path = reportFile(reportOf([measured("kiwi", "node", null)]));

        const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

        expect(error.message).toMatch(/\bkiwi\b/u);
      });
    });
  });
});

describe("readRepsetRun", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it("reads the built command's one result at the fixed count", () => {
    const file = join(temporaryDir("repset-run-"), "fruit.bench.ts");
    writeFileSync(
      file,
      [
        `import { bench } from ${JSON.stringify(join(ROOT, "dist", "index.js"))};`,
        "const values = Array.from({ length: 200 }, (_, index) => (index * 7919) % 101);",
        "bench('kiwi', () => values.toSorted((left, right) => left - right));",
      ].join("\n"),
    );

    const reading = readRepsetRun(
      "kiwi",
      [file, "--filter", "^kiwi$", "--min-time", "1", "--min-sample-count", "1"],
      acceptAll,
      3,
    );

    expect(reading.callsPerSample).toBe(3);
  });
});
