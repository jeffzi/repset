import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { gateReport, HEAD_CHECKOUT_VAR } from "../../scripts/timing-gate/run.js";
import type { CountMode, RunRepset } from "../../scripts/timing-gate/run.js";
import type { Report, Result } from "../../src/report.js";
import { errorOf } from "../helpers/error-of.js";
import { ROOT } from "../helpers/fixture-path.js";
import { requiresRealBunHere } from "../helpers/real-bun.js";
import { parseReport } from "../helpers/report-file.js";
import { failed, flatStats, measured } from "../helpers/report-results.js";
import { temporaryDir, temporaryProject } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

/** A schema-1 report holding `results` and no contest. */
function reportOf(results: readonly Result[]): Report {
  return {
    schema: 1,
    repset: "0.3.0",
    startedAt: "2026-11-30T09:00:00.000Z",
    interrupted: false,
    options: {
      runtimes: ["node", "bun"],
      measure: ["time"],
      files: null,
      filter: null,
      minTime: 1000,
      minSampleCount: 64,
      contestRepetitionCount: null,
      debug: false,
      seed: null,
      timeout: 600_000,
      nodeImport: null,
      rawSamples: false,
    },
    host: { os: "darwin", arch: "arm64", cpu: "Apple M4", coreCount: 10 },
    results,
    contests: [],
  };
}

const RESULTS: Readonly<Record<CountMode, readonly Result[]>> = {
  calibrated: [
    measured("apple/calibrated", "node", flatStats(1000)),
    measured("apple/calibrated", "bun", flatStats(900)),
  ],
  "one-call": [
    measured("apple/one-call", "node", flatStats(1100)),
    measured("apple/one-call", "bun", flatStats(950)),
  ],
};

/** A repset run that exits 0 printing its count mode's report. */
const REPORTS_ALL: RunRepset = (_benchFile, countMode) => ({
  status: 0,
  stdout: `${JSON.stringify(reportOf(RESULTS[countMode]))}\n`,
});

/** A head checkout holding the gate's bench file and the bodies it imports, each one comment line. */
function headCheckout(): string {
  return temporaryProject("timing-gate-head-", {
    "scripts/timing-gate/gate.bench.ts": "// banana gate\n",
    "scripts/check-timing-accuracy/bodies.ts": "// banana bodies\n",
  });
}

describe("gateReport", () => {
  describe("when both count modes' runs pass", () => {
    it("returns the calibrated run's report holding both runs' results, calibrated first", () => {
      const report = gateReport({
        headCheckout: headCheckout(),
        cwd: temporaryDir("timing-gate-base-"),
        runRepset: REPORTS_ALL,
      });

      expect(report).toStrictEqual(reportOf([...RESULTS.calibrated, ...RESULTS["one-call"]]));
    });
  });

  describe("when the working directory has no scripts/timing-gate/", () => {
    it("runs each count mode on a copy of the head's bench file and bodies inside the working directory", () => {
      const cwd = temporaryDir("timing-gate-base-");
      const seen: unknown[] = [];
      const recording: RunRepset = (benchFile, countMode) => {
        const placed = relative(cwd, benchFile);
        seen.push({
          countMode,
          inside: !isAbsolute(placed) && !placed.startsWith(".."),
          bench: readFileSync(benchFile, "utf8"),
          bodies: readFileSync(
            join(dirname(benchFile), "../check-timing-accuracy/bodies.ts"),
            "utf8",
          ),
        });
        return REPORTS_ALL(benchFile, countMode);
      };

      gateReport({ headCheckout: headCheckout(), cwd, runRepset: recording });

      expect(seen).toStrictEqual(
        (["calibrated", "one-call"] as const).map((countMode) => ({
          countMode,
          inside: true,
          bench: "// banana gate\n",
          bodies: "// banana bodies\n",
        })),
      );
    });
  });

  it.each<{ ending: string; runRepset: RunRepset }>([
    { ending: "both runs pass", runRepset: REPORTS_ALL },
    { ending: "a run exits non-zero", runRepset: () => ({ status: 1, stdout: "" }) },
  ])("leaves the working directory as it found it when $ending", ({ runRepset }) => {
    const cwd = temporaryDir("timing-gate-base-");

    try {
      gateReport({ headCheckout: headCheckout(), cwd, runRepset });
    } catch {
      // The run's failure is another test's; this one reads what it left behind.
    }

    expect(readdirSync(cwd)).toStrictEqual([]);
  });

  describe("when repset exits non-zero", () => {
    it.each([
      { status: 3, signal: null, named: "3" },
      { status: null, signal: "SIGKILL" as const, named: "SIGKILL" },
    ])(
      "throws naming the count mode and how the run ended: $named",
      ({ status, signal, named }) => {
        const runRepset: RunRepset = (benchFile, countMode) =>
          countMode === "one-call"
            ? { status, signal, stdout: "" }
            : REPORTS_ALL(benchFile, countMode);

        const error = errorOf(() =>
          gateReport({
            headCheckout: headCheckout(),
            cwd: temporaryDir("timing-gate-base-"),
            runRepset,
          }),
        );

        expect(error.message).toMatch(wordsInOrder("one-call", named));
      },
    );
  });

  describe("when a case fails", () => {
    it("throws naming the case and its runtime", () => {
      const runRepset: RunRepset = (benchFile, countMode) =>
        countMode === "calibrated"
          ? {
              status: 0,
              stdout: JSON.stringify(reportOf([failed("cherry/calibrated", "fn", "kiwi")])),
            }
          : REPORTS_ALL(benchFile, countMode);

      const error = errorOf(() =>
        gateReport({
          headCheckout: headCheckout(),
          cwd: temporaryDir("timing-gate-base-"),
          runRepset,
        }),
      );

      expect(error.message).toMatch(wordsInOrder("node", "cherry/calibrated"));
    });
  });
});

/** The bench command, as the gate runs it inside a revision's checkout. */
const RUN_SCRIPT = join(ROOT, "scripts/timing-gate/run.ts");

/** Each metric the gate compares, with the calls per sample its run fixed, or `calibrated`. */
const METRICS = [
  "bun/each/calibrated calibrated",
  "bun/each/one-call 1",
  "bun/inlined/calibrated calibrated",
  "bun/inlined/one-call 1",
  "bun/inlined8/calibrated calibrated",
  "node/each/calibrated calibrated",
  "node/each/one-call 1",
  "node/inlined/calibrated calibrated",
  "node/inlined/one-call 1",
  "node/inlined8/calibrated calibrated",
];

describe("the bench command", () => {
  it.runIf(requiresRealBunHere())(
    "prints one report on stdout holding every scenario of this checkout's build",
    { timeout: 300_000 },
    () => {
      const run = spawnSync(process.execPath, ["--import", "tsx", RUN_SCRIPT], {
        cwd: ROOT,
        env: { ...process.env, [HEAD_CHECKOUT_VAR]: ROOT },
        encoding: "utf8",
      });

      expect(run.status).toBe(0);
      const report = parseReport(run.stdout, "the bench command's stdout");
      const metrics = report.results.map((result) => {
        const metric = `${result.runtime.name}/${result.id}`;
        if (result.status === "failed") return `${metric} failed`;
        const sampling = result.measurements[0].time?.sampling;
        const count =
          sampling?.callsPerSampleFixed === true ? sampling.callsPerSample : "calibrated";
        return `${metric} ${String(count)}`;
      });
      expect(metrics.toSorted()).toStrictEqual(METRICS);
    },
  );
});
