import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import type { CountMode } from "../../scripts/timing-checks/accuracy-bodies.js";
import { documentRemover, documentSaver, runGate } from "../../scripts/timing-gate/gate.js";
import type { RunGymrat } from "../../scripts/timing-gate/gate.js";
import { gateReport, HEAD_CHECKOUT_VAR, spawnChild } from "../../scripts/timing-gate/run.js";
import type { ChildRun, RunRepset } from "../../scripts/timing-gate/run.js";
import type { Report, Result } from "../../src/report.js";
import { errorOf } from "../error-of.js";
import { ROOT } from "../fixture-path.js";
import { requiresRealBunHere } from "../real-bun.js";
import { parseReport } from "../report-file.js";
import { flatStats, measured, reportOf } from "../report-results.js";
import { runToEnd } from "../run-to-end.js";
import { RETURN_MARGIN_MS, SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir, temporaryProject } from "../temporary-dir.js";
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
    "scripts/timing-checks/accuracy-bodies.ts": "// banana bodies\n",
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
          inside: !isAbsolute(placed) && !placed.startsWith(".."),
          bench: readFileSync(benchFile, "utf8"),
          bodies: readFileSync(
            join(dirname(benchFile), "../timing-checks/accuracy-bodies.ts"),
            "utf8",
          ),
        });
        return REPORTS_ALL(benchFile, countMode);
      };

      gateReportIn(recording, cwd);

      const copy = { inside: true, bench: "// banana gate\n", bodies: "// banana bodies\n" };
      expect(seen).toStrictEqual([copy, copy]);
    });
  });

  it("leaves the working directory as it found it when both runs pass", () => {
    const cwd = temporaryDir("timing-gate-base-");

    gateReportIn(REPORTS_ALL, cwd);

    expect(readdirSync(cwd)).toStrictEqual([]);
  });

  it("leaves the working directory as it found it when a run exits non-zero", () => {
    const cwd = temporaryDir("timing-gate-base-");
    const runRepset = reportsAllBut("calibrated", { status: 1, stdout: "" });

    const error = errorOf(() => gateReportIn(runRepset, cwd));

    expect(error.message).toMatch(wordsInOrder("calibrated", 1));
    expect(readdirSync(cwd)).toStrictEqual([]);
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

describe("spawnChild", { timeout: SPAWN_TIMEOUT_MS }, () => {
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

/** How long the bench command may time every scenario on both runtimes. */
const BENCH_TIMEOUT_MS = 300_000;

describe("the bench command", () => {
  it.runIf(requiresRealBunHere())(
    "prints one report on stdout holding results on both runtimes, only the one-call cases at one call per sample",
    { timeout: BENCH_TIMEOUT_MS },
    () => {
      const run = runToEnd(process.execPath, ["--import", "tsx", RUN_SCRIPT], {
        cwd: ROOT,
        env: { ...process.env, [HEAD_CHECKOUT_VAR]: ROOT },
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
        new Set(RUNTIMES),
      );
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

/** A gymrat runner that hands back `runs` in turn, recording each call's arguments. */
function gymratRuns(...runs: readonly ChildRun[]): {
  runGymrat: RunGymrat;
  calls: (readonly string[])[];
} {
  const calls: (readonly string[])[] = [];
  const runGymrat: RunGymrat = (args) => {
    const run = runs[calls.length];
    calls.push(args);
    if (run === undefined) throw new Error(`gymrat ran more than ${String(runs.length)} times`);
    return run;
  };
  return { runGymrat, calls };
}

/** Runs the gate on `args` with `runGymrat`, `save` and `remove`, returning its status and what it printed. */
function runGateWith(
  runGymrat: RunGymrat,
  save: (file: string, content: string) => void,
  args: readonly string[] = ["main", "feature"],
  remove: (file: string) => void = () => {},
): { status: 0 | 1 | 2; printed: string[] } {
  const printed: string[] = [];
  const status = runGate(args, {
    runGymrat,
    print: (text) => {
      printed.push(text);
    },
    save,
    remove,
  });
  return { status, printed };
}

/** Runs the gate on `args` with its files kept in `outputDir`, returning its status and what it printed. */
function runGateIn(
  outputDir: string,
  args: readonly string[],
  ...runs: readonly ChildRun[]
): { status: 0 | 1 | 2; printed: string[] } {
  return runGateWith(
    gymratRuns(...runs).runGymrat,
    documentSaver(outputDir),
    args,
    documentRemover(outputDir),
  );
}

/** The content of each file directly inside `dir`, by name. */
function filesIn(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]),
  );
}

/** Runs the gate on `main` against `feature`, returning its status, what it printed and saved, and gymrat's calls. */
function gateWith(...runs: readonly ChildRun[]): {
  status: 0 | 1 | 2;
  printed: string;
  saved: (readonly [string, string])[];
  calls: (readonly string[])[];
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

  it("compares the base and head it is given", () => {
    const { calls } = gateWith(STEADY);

    expect(calls[0]?.slice(0, 3)).toStrictEqual(["compare", "main", "feature"]);
  });

  it.each([
    { when: "one revision", args: ["main"] },
    { when: "three revisions", args: ["main", "feature", "kiwi"] },
  ])("returns 2, printing why and running no compare, when given $when", ({ args }) => {
    const { runGymrat, calls } = gymratRuns();

    const { status, printed } = runGateWith(runGymrat, () => {}, args);

    expect({ status, printed: printed.length, compares: calls.length }).toStrictEqual({
      status: 2,
      printed: 1,
      compares: 0,
    });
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

    it("names a metric regressed in both whose first change has no finite percentage", () => {
      const { printed } = gateWith(
        compared({ "apple#time": { verdict: "regressed", change: null } }),
        compared({ "apple#time": { verdict: "regressed", change: 8.4 } }),
      );

      expect(printed).toMatch(wordsInOrder("apple#time", "8.4"));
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

    it("returns 0 when the second compare regressed only another metric", () => {
      const { status } = gateWith(
        compared({
          "apple#time": { verdict: "regressed", change: 12.5 },
          "kiwi#time": { verdict: "no-signal", change: 0.1 },
        }),
        compared({
          "apple#time": { verdict: "no-signal", change: 0.4 },
          "kiwi#time": { verdict: "regressed", change: 7.2 },
        }),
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

    it("returns 2 naming the compare, its status and the parse error when it exits 1 printing no JSON", () => {
      const parseError = errorOf(() => JSON.parse("Traceback"));

      const { status, printed } = gateWith({ status: 1, stdout: "Traceback" });

      expect({
        status,
        named: wordsInOrder("first", "1", parseError.message).test(printed),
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

    it("saves the verdict regressed once a regression is confirmed", () => {
      const { saved } = gateWith(regressed, regressed);

      expect(saved.at(-1)).toStrictEqual(["verdict.txt", "regressed\n"]);
    });

    it("returns 2 when saving throws a value with no string form", () => {
      const { status } = runGateWith(gymratRuns(STEADY).runGymrat, () => {
        throw Object.create(null);
      });

      expect(status).toBe(2);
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

  describe("when the output directory holds an earlier run's files", () => {
    it.each<{
      when: string;
      args: readonly string[];
      runs: readonly ChildRun[];
      status: 0 | 1 | 2;
      kept: Readonly<Record<string, string>>;
    }>([
      { when: "the arguments are wrong", args: ["main"], runs: [], status: 2, kept: {} },
      {
        when: "the second compare fails",
        args: ["main", "feature"],
        runs: [regressed, { status: 2, stdout: "" }],
        status: 2,
        kept: { "first-compare.json": regressed.stdout },
      },
      {
        when: "one compare settles the verdict",
        args: ["main", "feature"],
        runs: [STEADY],
        status: 0,
        kept: { "first-compare.json": STEADY.stdout, "verdict.txt": "pass\n" },
      },
    ])(
      "leaves only this run's files beside the directory's other files when $when",
      ({ args, runs, status, kept }) => {
        const outputDir = temporaryProject("timing-gate-output-", {
          "first-compare.json": "earlier first",
          "second-compare.json": "earlier second",
          "verdict.txt": "regressed\n",
          "notes.txt": "banana",
        });

        const run = runGateIn(outputDir, args, ...runs);

        expect({ status: run.status, files: filesIn(outputDir) }).toStrictEqual({
          status,
          files: { ...kept, "notes.txt": "banana" },
        });
      },
    );
  });

  describe("when the output directory does not exist yet", () => {
    it("creates it and saves the verdict", () => {
      const outputDir = join(temporaryDir("timing-gate-output-"), "documents");

      const { status } = runGateIn(outputDir, ["main", "feature"], STEADY);

      expect({ status, verdict: filesIn(outputDir)["verdict.txt"] }).toStrictEqual({
        status: 0,
        verdict: "pass\n",
      });
    });
  });

  describe("when the output directory's path is a regular file", () => {
    it("returns 2 naming the path", () => {
      const outputDir = join(temporaryDir("timing-gate-output-"), "banana.txt");
      writeFileSync(outputDir, "banana");

      const { status, printed } = runGateIn(outputDir, ["main", "feature"], STEADY);

      expect({ status, named: printed.join("\n").includes(outputDir) }).toStrictEqual({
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

    save("first-compare.json", '{"apple": 1}');
    save("second-compare.json", '{"kiwi": 2}');

    expect({
      first: readFileSync(join(outputDir, "first-compare.json"), "utf8"),
      second: readFileSync(join(outputDir, "second-compare.json"), "utf8"),
    }).toStrictEqual({ first: '{"apple": 1}', second: '{"kiwi": 2}' });
  });

  it.each([
    { when: "unset", outputDir: undefined },
    { when: "empty", outputDir: "" },
  ])("saves nowhere when the directory is $when", ({ outputDir }) => {
    const file = join(temporaryDir("timing-gate-output-"), "banana.json");
    const save = documentSaver(outputDir);

    save(file, '{"apple": 1}');

    expect(existsSync(file)).toBe(false);
  });
});

describe("documentRemover", () => {
  it.each([
    { when: "unset", outputDir: undefined },
    { when: "empty", outputDir: "" },
  ])("removes nothing when the directory is $when", ({ outputDir }) => {
    const file = join(
      temporaryProject("timing-gate-output-", { "banana.json": "{}" }),
      "banana.json",
    );
    const remove = documentRemover(outputDir);

    remove(file);

    expect(existsSync(file)).toBe(true);
  });
});
