import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import type { CountMode } from "../../scripts/check-timing-accuracy/bodies.js";
import { documentSaver, gateCommand, runGate } from "../../scripts/timing-gate/gate.js";
import type { RunGymrat } from "../../scripts/timing-gate/gate.js";
import { gateReport, HEAD_CHECKOUT_VAR, spawnChild } from "../../scripts/timing-gate/run.js";
import type { ChildRun, RunRepset } from "../../scripts/timing-gate/run.js";
import type { Report, Result } from "../../src/report.js";
import { errorOf } from "../helpers/error-of.js";
import { ROOT } from "../helpers/fixture-path.js";
import { requiresRealBunHere } from "../helpers/real-bun.js";
import { parseReport } from "../helpers/report-file.js";
import { failed, flatStats, measured, reportOf } from "../helpers/report-results.js";
import { temporaryDir, temporaryProject } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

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

/** When each count mode's run started, so a report says which run it came from. */
const STARTED_AT: Readonly<Record<CountMode, string>> = {
  calibrated: "2026-11-30T09:00:00.000Z",
  "one-call": "2026-11-30T09:05:00.000Z",
};

/** A repset run that exits 0 printing its count mode's report. */
const REPORTS_ALL: RunRepset = (_benchFile, countMode) => ({
  status: 0,
  stdout: `${JSON.stringify(
    reportOf(RESULTS[countMode], { runtimes: RUNTIMES, startedAt: STARTED_AT[countMode] }),
  )}\n`,
});

/** A repset run that gives `run` in `countMode` and reports normally in the other. */
function reportsAllBut(countMode: CountMode, run: ChildRun): RunRepset {
  return (benchFile, mode) => (mode === countMode ? run : REPORTS_ALL(benchFile, mode));
}

/** A head checkout holding the gate's bench file and the bodies it imports, each one comment line. */
function headCheckout(): string {
  return temporaryProject("timing-gate-head-", {
    "scripts/timing-gate/gate.bench.ts": "// banana gate\n",
    "scripts/check-timing-accuracy/bodies.ts": "// banana bodies\n",
  });
}

/** The gate's report from a fresh head checkout, run in `cwd` or a fresh directory. */
function gateReportIn(runRepset: RunRepset, cwd?: string): Report {
  return gateReport({
    headCheckout: headCheckout(),
    cwd: cwd ?? temporaryDir("timing-gate-base-"),
    runRepset,
  });
}

describe("gateReport", () => {
  describe("when both count modes' runs pass", () => {
    it("returns the calibrated run's report holding both runs' results, calibrated first", () => {
      const report = gateReportIn(REPORTS_ALL);

      expect(report).toStrictEqual(
        reportOf([...RESULTS.calibrated, ...RESULTS["one-call"]], {
          runtimes: RUNTIMES,
          startedAt: STARTED_AT.calibrated,
        }),
      );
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

      gateReportIn(recording, cwd);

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
      gateReportIn(runRepset, cwd);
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
        const runRepset = reportsAllBut("one-call", { status, signal, stdout: "" });

        const error = errorOf(() => gateReportIn(runRepset));

        expect(error.message).toMatch(wordsInOrder("one-call", named));
      },
    );
  });

  describe("when a run prints no JSON", () => {
    it("throws naming the count mode", () => {
      const runRepset = reportsAllBut("one-call", { status: 0, stdout: "Traceback" });

      const error = errorOf(() => gateReportIn(runRepset));

      expect(error.message).toMatch(wordsInOrder("one-call", "Traceback"));
    });
  });

  describe("when a run prints JSON that is not a report", () => {
    it("throws naming the count mode", () => {
      const runRepset = reportsAllBut("calibrated", { status: 0, stdout: "{}" });

      const error = errorOf(() => gateReportIn(runRepset));

      expect(error.message).toMatch(wordsInOrder("calibrated", "no report"));
    });
  });

  describe("when a case fails", () => {
    it("throws naming the case and its runtime", () => {
      const runRepset = reportsAllBut("calibrated", {
        status: 0,
        stdout: JSON.stringify(
          reportOf([failed("cherry/calibrated", "fn", "kiwi")], { runtimes: RUNTIMES }),
        ),
      });

      const error = errorOf(() => gateReportIn(runRepset));

      expect(error.message).toMatch(wordsInOrder("node", "cherry/calibrated"));
    });
  });
});

describe("spawnChild", () => {
  it("returns how the command ended and what it printed on stdout", () => {
    const run = spawnChild("node", process.execPath, ["-e", "process.stdout.write('apple')"], {
      cwd: ROOT,
      env: process.env,
    });

    expect({ status: run.status, stdout: run.stdout }).toStrictEqual({
      status: 0,
      stdout: "apple",
    });
  });

  describe("when the command cannot start", () => {
    it("throws naming the subject", () => {
      const error = errorOf(() =>
        spawnChild("the banana run", join(ROOT, "banana"), [], { cwd: ROOT, env: process.env }),
      );

      expect(error.message).toMatch(wordsInOrder("the banana run"));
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

interface MetricVerdict {
  readonly verdict: "improved" | "regressed" | "unstable" | "no-signal";
  readonly change: number | null;
  readonly gating?: boolean;
}

/** A `gymrat compare --format json` document judging one candidate, `head`, on each of `metrics`. */
function compareJson(metrics: Readonly<Record<string, MetricVerdict>>): string {
  return JSON.stringify({
    schema_version: 1,
    metrics: Object.fromEntries(
      Object.entries(metrics).map(([name, { verdict, change, gating = true }]) => [
        name,
        { gating, candidates: [{ label: "head", verdict, delta_pct: change }] },
      ]),
    ),
  });
}

/** A compare that printed its JSON document and exited as `--fail-on regressed` decides from `metrics`. */
function compared(metrics: Readonly<Record<string, MetricVerdict>>): ChildRun {
  const fired = Object.values(metrics).some(
    ({ verdict, gating = true }) => verdict === "regressed" && gating,
  );
  return { status: fired ? 1 : 0, stdout: compareJson(metrics) };
}

interface GymratCall {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** A gymrat runner that hands back `runs` in turn, recording each call's arguments and environment. */
function gymratRuns(...runs: readonly ChildRun[]): {
  runGymrat: RunGymrat;
  calls: GymratCall[];
} {
  const calls: GymratCall[] = [];
  const runGymrat: RunGymrat = (args, env) => {
    const run = runs[calls.length];
    calls.push({ args, env });
    if (run === undefined) throw new Error(`gymrat ran more than ${String(runs.length)} times`);
    return run;
  };
  return { runGymrat, calls };
}

/** The head checkout every gate input names. */
const HEAD_CHECKOUT = "/banana/checkout";

/** Runs the gate on `main` against `feature` with `runGymrat` and `save`, returning its status and what it printed. */
function runGateWith(
  runGymrat: RunGymrat,
  save: (file: string, content: string) => void,
): { status: 0 | 1 | 2; printed: string[] } {
  const printed: string[] = [];
  const status = runGate({
    base: "main",
    head: "feature",
    headCheckout: HEAD_CHECKOUT,
    runGymrat,
    print: (text) => {
      printed.push(text);
    },
    save,
  });
  return { status, printed };
}

/** Runs the gate on `main` against `feature`, returning its status, what it printed and saved, and gymrat's calls. */
function gateWith(...runs: readonly ChildRun[]): {
  status: 0 | 1 | 2;
  printed: string;
  saved: (readonly [string, string])[];
  calls: GymratCall[];
} {
  const { runGymrat, calls } = gymratRuns(...runs);
  const saved: (readonly [string, string])[] = [];
  const { status, printed } = runGateWith(runGymrat, (file, content) => {
    saved.push([file, content]);
  });
  return { status, printed: printed.join("\n"), saved, calls };
}

const STEADY = compared({
  "apple#time": { verdict: "no-signal", change: 0.2 },
  "kiwi#time": { verdict: "improved", change: -3.1 },
});

describe("runGate", () => {
  const regressed = compared({ "apple#time": { verdict: "regressed", change: 12.5 } });

  it("passes the head checkout to gymrat in the bench command's variable", () => {
    const { calls } = gateWith(STEADY);

    expect(calls[0]?.env).toStrictEqual({ [HEAD_CHECKOUT_VAR]: "/banana/checkout" });
  });

  describe("when no metric regressed", () => {
    it("returns 0 after one compare", () => {
      const { status } = gateWith(STEADY);

      expect(status).toBe(0);
    });
  });

  describe("when the first compare has a regressed metric", () => {
    it("returns 1 after a second compare when the same metric regressed in both", () => {
      const { status, calls } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change: 12.5 } }),
        compared({ "apple#time": { verdict: "regressed", change: 8.4 } }),
      );

      expect({ status, compares: calls.length }).toStrictEqual({ status: 1, compares: 2 });
    });

    it("names each metric regressed in both with both runs' changes", () => {
      const { printed } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#time": { verdict: "regressed", change: 6.1 },
          "plum#time": { verdict: "regressed", change: 4.2 },
        }),
        compared({
          "apple#time": { verdict: "regressed", change: 8.4 },
          "kiwi#time": { verdict: "regressed", change: 5.7 },
          "plum#time": { verdict: "no-signal", change: 0.3 },
        }),
      );

      expect({
        apple: wordsInOrder("apple#time", "12.5", "8.4").test(printed),
        kiwi: wordsInOrder("kiwi#time", "6.1", "5.7").test(printed),
        plum: printed.includes("plum#time"),
      }).toStrictEqual({ apple: true, kiwi: true, plum: false });
    });

    it("names a change with no finite percentage as such", () => {
      const { printed } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change: null } }),
        compared({ "apple#time": { verdict: "regressed", change: 8.4 } }),
      );

      expect(printed).toMatch(wordsInOrder("apple#time", "no finite percentage", "8.4"));
    });

    it.each([
      { change: 12.5, named: "+12.5%" },
      { change: -4.2, named: "-4.2%" },
    ])("names a change of $change as $named", ({ change, named }) => {
      const { printed } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change } }),
        compared({ "apple#time": { verdict: "regressed", change } }),
      );

      const tokens = printed.split(/\s+/u);

      expect(tokens.filter((token) => token === named)).toHaveLength(2);
    });

    it.each<{ when: string; second: ChildRun }>([
      {
        when: "the second compare regressed nothing",
        second: compared({ "apple#time": { verdict: "no-signal", change: 0.4 } }),
      },
      {
        when: "the second compare regressed only another metric",
        second: compared({
          "apple#time": { verdict: "no-signal", change: 0.4 },
          "kiwi#time": { verdict: "regressed", change: 7.2 },
        }),
      },
    ])("returns 0 when $when", ({ second }) => {
      const { status } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#time": { verdict: "no-signal", change: 0.1 },
        }),
        second,
      );

      expect(status).toBe(0);
    });

    it("returns 0 when the only metric regressed in both does not gate", () => {
      const { status } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#memory": { verdict: "regressed", change: 9.9, gating: false },
        }),
        compared({
          "plum#time": { verdict: "regressed", change: 4.2 },
          "kiwi#memory": { verdict: "regressed", change: 9.8, gating: false },
        }),
      );

      expect(status).toBe(0);
    });
  });

  describe("when gymrat itself fails", () => {
    it.each<{ when: string; runs: readonly ChildRun[]; named: readonly string[] }>([
      {
        when: "the first compare exits 2",
        runs: [{ status: 2, stdout: "" }],
        named: ["first", "2"],
      },
      {
        when: "the first compare exits 1 without a JSON document",
        runs: [{ status: 1, stdout: "" }],
        named: ["first", "1"],
      },
      {
        when: "the second compare exits 2",
        runs: [regressed, { status: 2, stdout: "" }],
        named: ["second", "2"],
      },
      {
        when: "the first compare exits 1 printing JSON with no metrics",
        runs: [{ status: 1, stdout: "{}" }],
        named: ["first", "1"],
      },
      {
        when: "the first compare exits 1 with a metric whose candidate has no change",
        runs: [
          {
            status: 1,
            stdout: JSON.stringify({
              metrics: {
                "apple#time": {
                  gating: true,
                  candidates: [{ label: "head", verdict: "regressed" }],
                },
              },
            }),
          },
        ],
        named: ["first", "1"],
      },
      {
        when: "a compare is killed by a signal",
        runs: [{ status: null, signal: "SIGKILL", stdout: "" }],
        named: ["first", "SIGKILL"],
      },
    ])("returns 2 naming the compare and how it ended when $when", ({ runs, named }) => {
      const { status, printed } = gateWith(...runs);

      expect({ status, named: wordsInOrder(...named).test(printed) }).toStrictEqual({
        status: 2,
        named: true,
      });
    });

    it("returns 2 naming the compare and the error when gymrat cannot start", () => {
      const { status, printed } = runGateWith(
        () => {
          throw new Error("gymrat cannot start: spawn gymrat ENOENT");
        },
        () => {},
      );

      expect({
        status,
        named: wordsInOrder("first", "spawn gymrat ENOENT").test(printed.join("\n")),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("returns 2 naming the parse error when a compare exits 1 printing no JSON", () => {
      const parseError = errorOf(() => JSON.parse("Traceback"));

      const { status, printed } = gateWith({ status: 1, stdout: "Traceback" });

      expect({
        status,
        named: wordsInOrder("first", parseError.message).test(printed),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("returns 2 naming the compare when gymrat throws a value with no string form", () => {
      const { status, printed } = runGateWith(
        () => {
          throw Object.create(null);
        },
        () => {},
      );

      expect({ status, named: printed.join("\n").includes("first") }).toStrictEqual({
        status: 2,
        named: true,
      });
    });

    it("returns 2 when saving throws a value with no string form", () => {
      const { status } = runGateWith(gymratRuns(STEADY).runGymrat, () => {
        throw Object.create(null);
      });

      expect(status).toBe(2);
    });

    it("saves nothing from a compare that exits 1 without a JSON document", () => {
      const { saved } = gateWith({ status: 1, stdout: "Traceback" });

      expect(saved).toStrictEqual([]);
    });

    it("saves no document from the compare gymrat failed", () => {
      const { saved } = gateWith(regressed, { status: 2, stdout: "" });

      expect(saved).toStrictEqual([["first-compare.json", regressed.stdout]]);
    });
  });

  describe("when saving documents", () => {
    it("saves each compare's document under the compare's name, then the verdict", () => {
      const first = compared({ "apple#time": { verdict: "regressed", change: 12.5 } });
      const second = compared({ "apple#time": { verdict: "no-signal", change: 0.4 } });

      const { saved } = gateWith(first, second);

      expect(saved).toStrictEqual([
        ["first-compare.json", first.stdout],
        ["second-compare.json", second.stdout],
        ["verdict.txt", "pass\n"],
      ]);
    });

    it("saves the one document of a compare with no regression, then the verdict", () => {
      const { saved } = gateWith(STEADY);

      expect(saved).toStrictEqual([
        ["first-compare.json", STEADY.stdout],
        ["verdict.txt", "pass\n"],
      ]);
    });

    it("saves the verdict regressed once a regression is confirmed", () => {
      const { saved } = gateWith(regressed, regressed);

      expect(saved.at(-1)).toStrictEqual(["verdict.txt", "regressed\n"]);
    });

    it("returns 2 naming the error when saving a document fails", () => {
      const { status, printed } = runGateWith(gymratRuns(STEADY).runGymrat, () => {
        throw new Error("EACCES: permission denied, open 'first-compare.json'");
      });

      expect({ status, named: printed.join("\n").includes("EACCES") }).toStrictEqual({
        status: 2,
        named: true,
      });
    });
  });
});

describe("documentSaver", () => {
  it("writes each file under its name in the directory, creating it", () => {
    const outputDir = join(temporaryDir("timing-gate-output-"), "documents");
    const save = documentSaver(outputDir);

    save?.("first-compare.json", '{"apple": 1}');
    save?.("second-compare.json", '{"kiwi": 2}');

    expect({
      first: readFileSync(join(outputDir, "first-compare.json"), "utf8"),
      second: readFileSync(join(outputDir, "second-compare.json"), "utf8"),
    }).toStrictEqual({ first: '{"apple": 1}', second: '{"kiwi": 2}' });
  });

  it.each([
    { when: "unset", outputDir: undefined },
    { when: "empty", outputDir: "" },
  ])("saves nowhere when the directory is $when", ({ outputDir }) => {
    expect(documentSaver(outputDir)).toBeUndefined();
  });
});

describe("gateCommand", () => {
  /** Runs the command with `args` against `runs`, returning its status, what it printed and gymrat's calls. */
  function commandWith(
    args: readonly string[],
    ...runs: readonly ChildRun[]
  ): { status: 0 | 1 | 2; printed: string; calls: GymratCall[] } {
    const { runGymrat, calls } = gymratRuns(...runs);
    const printed: string[] = [];
    const status = gateCommand(args, {
      headCheckout: HEAD_CHECKOUT,
      runGymrat,
      print: (text) => {
        printed.push(text);
      },
      save: () => {},
    });
    return { status, printed: printed.join("\n"), calls };
  }

  it("compares the base and head it is given", () => {
    const { status, calls } = commandWith(["main", "feature"], STEADY);

    expect({ status, compared: calls[0]?.args.slice(0, 3) }).toStrictEqual({
      status: 0,
      compared: ["compare", "main", "feature"],
    });
  });

  it.each([
    { when: "no revision", args: [] },
    { when: "one revision", args: ["main"] },
    { when: "three revisions", args: ["main", "feature", "kiwi"] },
  ])("returns 2 with the usage and runs no compare when given $when", ({ args }) => {
    const { status, printed, calls } = commandWith(args);

    expect({ status, printed: printed !== "", compares: calls.length }).toStrictEqual({
      status: 2,
      printed: true,
      compares: 0,
    });
  });
});
