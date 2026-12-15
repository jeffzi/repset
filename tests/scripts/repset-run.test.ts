import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  readRepsetRun,
  repsetEnv,
  repsetReading,
  type RunEnd,
  throwSpawnError,
} from "../../scripts/timing-checks/repset-run.js";
import { errorOf } from "../error-of.js";
import { ROOT } from "../fixture-path.js";
import { reportFile } from "../report-file.js";
import { failed, flatStats, measured, reportOf } from "../report-results.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

describe("throwSpawnError", () => {
  describe("when the command printed past spawnSync's buffer", () => {
    it("names the subject without saying it could not start", () => {
      const overflow = Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" });

      const error = errorOf(() => {
        throwSpawnError("repset", overflow);
      });

      expect(error.message).toMatch(/^repset /u);
      expect(error.message).not.toMatch(/spawnSync node ENOBUFS/u);
    });
  });

  describe("when the command could not start", () => {
    it("names the subject and the spawn error", () => {
      const missing = Object.assign(new Error("spawnSync banana ENOENT"), { code: "ENOENT" });

      const error = errorOf(() => {
        throwSpawnError("repset", missing);
      });

      expect(error.message).toMatch(wordsInOrder("repset", "spawnSync banana ENOENT"));
    });
  });

  describe("when the spawn reported no error", () => {
    it("returns without throwing", () => {
      expect(() => {
        throwSpawnError("repset", undefined);
      }).not.toThrow();
    });
  });
});

describe("repsetEnv", () => {
  it("copies the inherited environment without REPSET_CALLS_PER_SAMPLE", () => {
    vi.stubEnv("REPSET_CALLS_PER_SAMPLE", "1");
    vi.stubEnv("REPSET_ENV_FRUIT", "kiwi");

    const env = repsetEnv();

    expect(env).not.toHaveProperty("REPSET_CALLS_PER_SAMPLE");
    expect(env["REPSET_ENV_FRUIT"]).toBe("kiwi");
  });

  it("sets REPSET_CALLS_PER_SAMPLE to the fixed count over the inherited value", () => {
    vi.stubEnv("REPSET_CALLS_PER_SAMPLE", "1");
    vi.stubEnv("REPSET_ENV_FRUIT", "kiwi");

    const env = repsetEnv(4);

    expect(env["REPSET_CALLS_PER_SAMPLE"]).toBe("4");
    expect(env["REPSET_ENV_FRUIT"]).toBe("kiwi");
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
    it("names the case's phase and message when the report holds a failed result", () => {
      const path = reportFile(reportOf([failed("kiwi", "setup", "banana split")]));

      const error = errorOf(() => repsetReading("kiwi", EXITED_1, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", "setup", "banana split"));
    });

    it("says how the command ended when it left no report", () => {
      const path = join(temporaryDir("check-timing-accuracy-"), "missing.json");

      const error = errorOf(() => repsetReading("kiwi", EXITED_1, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", 1));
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
    it.each([
      { holding: "no result", results: [] },
      {
        holding: "two results",
        results: [measured("kiwi", "node", flatStats(1)), measured("fig", "node", flatStats(1))],
      },
    ])("throws naming the count when the report holds $holding", ({ results }) => {
      const path = reportFile(reportOf(results));

      const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", String(results.length)));
    });

    it("names the case's phase and message when its one result failed", () => {
      const path = reportFile(reportOf([failed("kiwi", "fn", "banana split")]));

      const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

      expect(error.message).toMatch(wordsInOrder("kiwi", "fn", "banana split"));
    });

    it("throws naming the case when its one result holds no time", () => {
      const path = reportFile(reportOf([measured("kiwi", "node", null)]));

      const error = errorOf(() => repsetReading("kiwi", EXITED_0, path, acceptAll));

      expect(error.message).toMatch(/\bkiwi\b/u);
    });
  });
});

describe("readRepsetRun", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it("reads the built command's one result at the fixed count", () => {
    const file = join(temporaryDir("check-timing-accuracy-"), "fruit.bench.ts");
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
