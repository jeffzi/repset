import { chmodSync, readdirSync, readFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";

import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";

import type { ChildRun } from "../../scripts/command-run.js";
import type { CountMode } from "../../scripts/timing-checks/accuracy-bodies.js";
import {
  CHROMIUM_VAR,
  gateReport,
  HEAD_CHECKOUT_VAR,
  WEBKIT_VAR,
} from "../../scripts/timing-gate-run.js";
import type { GateRun, RunRepset } from "../../scripts/timing-gate-run.js";
import type { Report, Result } from "../../src/report.js";
import { errorOf } from "../error-of.js";
import { ROOT } from "../fixture-path.js";
import { requiresRealBunHere } from "../real-bun.js";
import { parseReport } from "../report-file.js";
import { contest, flatStats, measured, reportOf } from "../report-results.js";
import { runToEnd } from "../run-to-end.js";
import { POSIX, RETURN_MARGIN_MS } from "../spawn-limits.js";
import { temporaryDir, temporaryProject, textAt } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const RUNTIMES = ["node", "bun"] as const;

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

/** When the first run, the calibrated one on Node, started. */
const FIRST_STARTED_AT = "2026-11-30T09:00:00.000Z";

/** When a run started, distinct for each of the gate's three runs, so a report says which run it came from. */
function startedAtOf({ countMode, runtimes }: GateRun): string {
  if (countMode === "one-call") return "2026-11-30T09:05:00.000Z";
  return runtimes.includes("bun") ? "2026-11-30T09:02:00.000Z" : FIRST_STARTED_AT;
}

/** The contest the one-call run reports, after the first run. */
const LATER_CONTEST = contest("apple", 12, [], []);

/** A repset run that exits 0 printing its count mode's report, holding the results of the runtimes it runs on and, in the one-call run, {@link LATER_CONTEST}. */
const REPORTS_ALL: RunRepset = (_benchFile, run) => ({
  status: 0,
  stdout: `${JSON.stringify(
    reportOf(
      RESULTS[run.countMode].filter((result) => run.runtimes.includes(result.runtime.name)),
      {
        runtimes: RUNTIMES,
        startedAt: startedAtOf(run),
        contests: run.countMode === "one-call" ? [LATER_CONTEST] : [],
      },
    ),
  )}\n`,
});

/** Every case id the gate's bench file registers. */
const GATE_CASES = [
  "each/calibrated",
  "inlined/calibrated",
  "inlined8/calibrated",
  "each/one-call",
  "inlined/one-call",
] as const;

/** The cases the gate times on Bun: every one but inlined8. */
const BUN_CASES = ["each/calibrated", "inlined/calibrated", "each/one-call", "inlined/one-call"];

/** The cases the gate times in a browser: the calibrated ones. */
const BROWSER_CASES = ["each/calibrated", "inlined/calibrated", "inlined8/calibrated"];

/** A repset run that gives `run` in `countMode` and reports normally in the other. */
function reportsAllBut(countMode: CountMode, run: ChildRun): RunRepset {
  return (benchFile, gateRun) =>
    gateRun.countMode === countMode ? run : REPORTS_ALL(benchFile, gateRun);
}

/** A head checkout holding the gate's bench file and the bodies it imports, each one comment line. */
function headCheckout(): string {
  return temporaryProject("timing-gate-head-", {
    "scripts/timing-gate.bench.ts": "// banana gate\n",
    "scripts/timing-checks/accuracy-bodies.ts": "// banana bodies\n",
  });
}

/** The browser entries the gate hands its bench command. */
type Browsers = { readonly chromium?: string; readonly webkit?: string };

/** The gate's report from a fresh head checkout, run in `cwd` or a fresh directory, timing the browsers given. */
function gateReportIn(
  runRepset: RunRepset,
  { cwd, ...browsers }: Browsers & { readonly cwd?: string } = {},
): Report {
  return gateReport({
    headCheckout: headCheckout(),
    cwd: cwd ?? temporaryDir("timing-gate-base-"),
    runRepset,
    ...browsers,
  });
}

/** The case ids each runtime times across the gate's repset runs, when the gate times `browsers`. */
function casesTimed(browsers: Browsers): Record<string, string[]> {
  const timed: Record<string, string[]> = {};
  const recording: RunRepset = (benchFile, run) => {
    const pattern = new RegExp(run.filter, "u");
    for (const runtime of run.runtimes) {
      (timed[runtime] ??= []).push(...GATE_CASES.filter((id) => pattern.test(id)));
    }
    return REPORTS_ALL(benchFile, run);
  };

  gateReportIn(recording, browsers);

  return timed;
}

describe("gateReport", () => {
  describe("when given browser runtimes", () => {
    it.each<{ given: string; browsers: Browsers; timedOn: readonly string[] }>([
      { given: "Chromium", browsers: { chromium: "chromium@152" }, timedOn: ["chromium@152"] },
      {
        given: "WebKit, with Chromium left out",
        browsers: { chromium: "", webkit: "webkit" },
        timedOn: ["webkit"],
      },
      {
        given: "both",
        browsers: { chromium: "chromium@152", webkit: "webkit" },
        timedOn: ["chromium@152", "webkit"],
      },
    ])(
      "times every case on Node, all but inlined8 on Bun and the calibrated cases on each browser, given $given",
      ({ browsers, timedOn }) => {
        const timed = casesTimed(browsers);

        expect(timed).toStrictEqual({
          node: [...GATE_CASES],
          bun: BUN_CASES,
          ...Object.fromEntries(timedOn.map((runtime) => [runtime, BROWSER_CASES])),
        });
      },
    );
  });

  describe("when given no browser runtime", () => {
    it.each<{ given: string; browsers: Browsers }>([
      { given: "none", browsers: {} },
      {
        given: "empty ones, as the gate hands a run that leaves both browsers out",
        browsers: { chromium: "", webkit: "" },
      },
    ])("times every case on Node and all but inlined8 on Bun, given $given", ({ browsers }) => {
      const timed = casesTimed(browsers);

      expect(timed).toStrictEqual({
        node: [...GATE_CASES],
        bun: BUN_CASES,
      });
    });
  });

  describe("when all three runs pass", () => {
    it("returns the first run's report holding all three runs' results and contests, calibrated first", () => {
      const report = gateReportIn(REPORTS_ALL);

      expect(report).toStrictEqual(
        reportOf([...RESULTS.calibrated, ...RESULTS["one-call"]], {
          runtimes: RUNTIMES,
          startedAt: FIRST_STARTED_AT,
          contests: [LATER_CONTEST],
        }),
      );
    });

    it("leaves the working directory as it found it", () => {
      const cwd = temporaryDir("timing-gate-base-");

      gateReportIn(REPORTS_ALL, { cwd });

      expect(readdirSync(cwd)).toStrictEqual([]);
    });
  });

  describe("when the working directory has no scripts/timing-gate.bench.ts", () => {
    it("runs each count mode on a copy of the head's bench file and bodies inside the working directory", () => {
      const cwd = temporaryDir("timing-gate-base-");
      const seen: unknown[] = [];
      const recording: RunRepset = (benchFile, run) => {
        const placed = relative(cwd, benchFile);
        seen.push({
          inside: !isAbsolute(placed) && !placed.startsWith(".."),
          bench: readFileSync(benchFile, "utf8"),
          bodies: readFileSync(
            join(dirname(benchFile), "timing-checks/accuracy-bodies.ts"),
            "utf8",
          ),
        });
        return REPORTS_ALL(benchFile, run);
      };

      gateReportIn(recording, { cwd });

      const copy = { inside: true, bench: "// banana gate\n", bodies: "// banana bodies\n" };
      expect(seen).toStrictEqual([copy, copy, copy]);
    });
  });

  describe("when a run exits non-zero", () => {
    it("leaves the working directory as it found it", () => {
      const cwd = temporaryDir("timing-gate-base-");
      const runRepset = reportsAllBut("calibrated", { status: 1, stdout: "" });

      errorOf(() => gateReportIn(runRepset, { cwd }));

      expect(readdirSync(cwd)).toStrictEqual([]);
    });
  });

  describe("when a signal kills a run", () => {
    it("throws naming the count mode and the signal", () => {
      const runRepset = reportsAllBut("one-call", { status: null, signal: "SIGKILL", stdout: "" });

      const error = errorOf(() => gateReportIn(runRepset));

      expect(error.message).toMatch(wordsInOrder("one-call", "SIGKILL"));
    });
  });

  describe("when a run prints no JSON", () => {
    it("throws naming the count mode", () => {
      const runRepset = reportsAllBut("one-call", { status: 0, stdout: "Traceback" });

      const error = errorOf(() => gateReportIn(runRepset));

      expect(error.message).toContain("one-call");
    });
  });

  describe("when a run prints JSON that is not a report", () => {
    it("throws naming the count mode", () => {
      const runRepset = reportsAllBut("calibrated", { status: 0, stdout: "{}" });

      const error = errorOf(() => gateReportIn(runRepset));

      expect(error.message).toMatch(/\bcalibrated\b/u);
    });
  });
});

/** The bench command, as the gate runs it inside a revision's checkout. */
const RUN_SCRIPT = join(ROOT, "scripts/timing-gate-run.ts");

/** How long the bench command may time every scenario on every runtime. */
const BENCH_TIMEOUT_MS = 300_000;

describe("the bench command", () => {
  it.runIf(requiresRealBunHere())(
    "prints one report on stdout holding results on Node, Bun and the browsers it is given, only the one-call cases at one call per sample",
    { timeout: BENCH_TIMEOUT_MS },
    () => {
      const run = runToEnd(process.execPath, ["--import", "tsx", RUN_SCRIPT], {
        cwd: ROOT,
        env: {
          ...process.env,
          [HEAD_CHECKOUT_VAR]: ROOT,
          [CHROMIUM_VAR]: "chromium",
          [WEBKIT_VAR]: "webkit",
        },
        timeout: BENCH_TIMEOUT_MS - RETURN_MARGIN_MS,
      });

      expect(run.status).toBe(0);
      const { results } = parseReport(run.stdout, "the bench command's stdout");
      const metric = (result: Result): string => `${result.runtime.name}/${result.id}`;
      expect(
        results
          .filter((result) => {
            const sampling =
              result.status === "ok" ? result.measurements[0].time?.sampling : undefined;
            const atOneCall =
              sampling?.callsPerSampleFixed === true && sampling.callsPerSample === 1;
            return atOneCall !== result.id.endsWith("/one-call");
          })
          .map(metric),
      ).toStrictEqual([]);
      expect(new Set(results.map((result) => result.runtime.name))).toStrictEqual(
        new Set([...RUNTIMES, "chromium", "webkit"]),
      );
    },
  );
});

describe("gymrat.toml's prepare command", () => {
  /** The arguments of each `task browser` call the prepare command makes with `env` set, every `mise` call being a fake that only records. */
  function browserInstalls(env: Readonly<Record<string, string>>): string[] {
    const { prepare } = parse(textAt(ROOT, "gymrat.toml"));
    if (typeof prepare !== "string") throw new Error("gymrat.toml holds no prepare command");
    const dir = temporaryProject("timing-gate-prepare-", {
      mise: '#!/bin/sh\necho "$*" >> "$MISE_CALLS"\n',
    });
    chmodSync(join(dir, "mise"), 0o755);

    runToEnd("sh", ["-c", prepare], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env["PATH"] ?? ""}`,
        MISE_CALLS: join(dir, "calls.txt"),
        ...env,
      },
    });

    const browserCall = "exec -- task browser";
    return textAt(dir, "calls.txt")
      .split("\n")
      .filter((call) => call.startsWith(browserCall))
      .map((call) => call.slice(browserCall.length).trim());
  }

  it.runIf(POSIX).each([
    { taking: "neither browser", chromium: "", webkit: "", installs: [] },
    { taking: "Chromium alone", chromium: "chromium@152", webkit: "", installs: ["-- 152"] },
    { taking: "WebKit alone", chromium: "", webkit: "webkit", installs: [""] },
    { taking: "both", chromium: "chromium@152", webkit: "webkit", installs: ["-- 152", ""] },
  ])("installs each browser that takes part, with $taking", ({ chromium, webkit, installs }) => {
    const installed = browserInstalls({ [CHROMIUM_VAR]: chromium, [WEBKIT_VAR]: webkit });

    expect(installed).toStrictEqual(installs);
  });
});
