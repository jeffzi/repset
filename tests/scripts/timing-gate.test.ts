import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import type { CountMode } from "../../scripts/timing-checks/accuracy-bodies.js";
import {
  documentRemover,
  documentSaver,
  revisionFileReader,
  runGate,
} from "../../scripts/timing-gate/gate.js";
import type { ReadRevisionFile, RunGymrat } from "../../scripts/timing-gate/gate.js";
import {
  CHROMIUM_VAR,
  gateReport,
  HEAD_CHECKOUT_VAR,
  spawnChild,
} from "../../scripts/timing-gate/run.js";
import type { ChildRun, RunRepset } from "../../scripts/timing-gate/run.js";
import type { Report, Result } from "../../src/report.js";
import { chromiumListJson } from "../chromium-versions.js";
import { git } from "../design-series.js";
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

/** A repset run that exits 0 printing its count mode's report, holding the results of the runtimes it runs on. */
const REPORTS_ALL: RunRepset = (_benchFile, countMode, runtimes) => ({
  status: 0,
  stdout: `${JSON.stringify(
    reportOf(
      RESULTS[countMode].filter((result) => runtimes.includes(result.runtime.name)),
      { runtimes: RUNTIMES, startedAt: STARTED_AT[countMode] },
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

/** A repset run that gives `run` in `countMode` and reports normally in the other. */
function reportsAllBut(countMode: CountMode, run: ChildRun): RunRepset {
  return (benchFile, mode, runtimes, filter) =>
    mode === countMode ? run : REPORTS_ALL(benchFile, mode, runtimes, filter);
}

/** A head checkout holding the gate's bench file and the bodies it imports, each one comment line. */
function headCheckout(): string {
  return temporaryProject("timing-gate-head-", {
    "scripts/timing-gate/gate.bench.ts": "// banana gate\n",
    "scripts/timing-checks/accuracy-bodies.ts": "// banana bodies\n",
  });
}

type GateReportOptions = { readonly cwd?: string; readonly chromium?: string | undefined };

/** The gate's report from a fresh head checkout, run in `cwd` or a fresh directory, timing Chromium on `chromium` when given. */
function gateReportIn(runRepset: RunRepset, { cwd, chromium }: GateReportOptions = {}): Report {
  return gateReport({
    headCheckout: headCheckout(),
    cwd: cwd ?? temporaryDir("timing-gate-base-"),
    runRepset,
    ...(chromium === undefined ? {} : { chromium }),
  });
}

/** The case ids each runtime times across the gate's repset runs, when the gate times Chromium on `chromium` if given. */
function casesTimed(chromium?: string): Record<string, string[]> {
  const timed: Record<string, string[]> = {};
  const recording: RunRepset = (benchFile, countMode, runtimes, filter) => {
    const pattern = new RegExp(filter, "u");
    for (const runtime of runtimes) {
      (timed[runtime] ??= []).push(...GATE_CASES.filter((id) => pattern.test(id)));
    }
    return REPORTS_ALL(benchFile, countMode, runtimes, filter);
  };

  gateReportIn(recording, { chromium });

  return timed;
}

describe("gateReport", () => {
  describe("when given a Chromium runtime", () => {
    it("times every case on Node, all but inlined8 on Bun and the calibrated cases on that Chromium", () => {
      const timed = casesTimed("chromium@152");

      expect(timed).toStrictEqual({
        node: [...GATE_CASES],
        bun: BUN_CASES,
        "chromium@152": ["each/calibrated", "inlined/calibrated", "inlined8/calibrated"],
      });
    });
  });

  describe("when given no Chromium runtime", () => {
    it.each([
      { given: "none", chromium: undefined },
      { given: "an empty one, as the gate hands a run that leaves Chromium out", chromium: "" },
    ])("times every case on Node and all but inlined8 on Bun, given $given", ({ chromium }) => {
      const timed = casesTimed(chromium);

      expect(timed).toStrictEqual({
        node: [...GATE_CASES],
        bun: BUN_CASES,
      });
    });
  });

  describe("when all three runs pass", () => {
    it("returns the calibrated run's report holding all three runs' results, calibrated first", () => {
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
      const recording: RunRepset = (benchFile, countMode, runtimes, filter) => {
        const placed = relative(cwd, benchFile);
        seen.push({
          inside: !isAbsolute(placed) && !placed.startsWith(".."),
          bench: readFileSync(benchFile, "utf8"),
          bodies: readFileSync(
            join(dirname(benchFile), "../timing-checks/accuracy-bodies.ts"),
            "utf8",
          ),
        });
        return REPORTS_ALL(benchFile, countMode, runtimes, filter);
      };

      gateReportIn(recording, { cwd });

      const copy = { inside: true, bench: "// banana gate\n", bodies: "// banana bodies\n" };
      expect(seen).toStrictEqual([copy, copy, copy]);
    });
  });

  it("leaves the working directory as it found it when all three runs pass", () => {
    const cwd = temporaryDir("timing-gate-base-");

    gateReportIn(REPORTS_ALL, { cwd });

    expect(readdirSync(cwd)).toStrictEqual([]);
  });

  it("leaves the working directory as it found it when a run exits non-zero", () => {
    const cwd = temporaryDir("timing-gate-base-");
    const runRepset = reportsAllBut("calibrated", { status: 1, stdout: "" });

    errorOf(() => gateReportIn(runRepset, { cwd }));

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
    "prints one report on stdout holding results on Node, Bun and the Chromium it names, only the one-call cases at one call per sample",
    { timeout: BENCH_TIMEOUT_MS },
    () => {
      const run = runToEnd(process.execPath, ["--import", "tsx", RUN_SCRIPT], {
        cwd: ROOT,
        env: { ...process.env, [HEAD_CHECKOUT_VAR]: ROOT, [CHROMIUM_VAR]: "chromium" },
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
        new Set([...RUNTIMES, "chromium"]),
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

/** A gymrat runner that hands back `runs` in turn, recording each call's arguments and the variables it adds. */
function gymratRuns(...runs: readonly ChildRun[]): {
  runGymrat: RunGymrat;
  calls: (readonly string[])[];
  envs: Readonly<Record<string, string>>[];
} {
  const calls: (readonly string[])[] = [];
  const envs: Readonly<Record<string, string>>[] = [];
  const runGymrat: RunGymrat = (args, env) => {
    const run = runs[calls.length];
    calls.push(args);
    envs.push(env);
    if (run === undefined) throw new Error(`gymrat ran more than ${String(runs.length)} times`);
    return run;
  };
  return { runGymrat, calls, envs };
}

const CHROMIUM_LIST = "src/chromium-versions.json";

/** The default reader for gate tests that do not exercise the Chromium choice. */
const NO_CHROMIUM: ReadRevisionFile = () => undefined;

/** Runs the gate with `runGymrat`, `save` and what `options` gives, returning its status and what it printed. */
function runGateWith(
  runGymrat: RunGymrat,
  save: (file: string, content: string) => void,
  {
    args = ["main", "feature"],
    remove = () => {},
    readRevisionFile = NO_CHROMIUM,
  }: {
    readonly args?: readonly string[];
    readonly remove?: (file: string) => void;
    readonly readRevisionFile?: ReadRevisionFile;
  } = {},
): { status: 0 | 1 | 2; printed: string[] } {
  const printed: string[] = [];
  const status = runGate(args, {
    runGymrat,
    print: (text) => {
      printed.push(text);
    },
    save,
    remove,
    readRevisionFile,
  });
  return { status, printed };
}

/** Runs the gate on `args` with its files kept in `outputDir`, returning its status and what it printed. */
function runGateIn(
  outputDir: string,
  args: readonly string[],
  ...runs: readonly ChildRun[]
): { status: 0 | 1 | 2; printed: string[] } {
  return runGateWith(gymratRuns(...runs).runGymrat, documentSaver(outputDir), {
    args,
    remove: documentRemover(outputDir),
  });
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

/** A revision-file reader serving each revision's Chromium list from `lists`, `undefined` for one it lacks; throws for another file or revision. */
function listsAt(lists: Readonly<Record<string, string | undefined>>): ReadRevisionFile {
  return (revision, file) => {
    if (file !== CHROMIUM_LIST || !Object.hasOwn(lists, revision)) {
      throw new Error(`no ${file} at ${revision} in this fake`);
    }
    return lists[revision];
  };
}

/** Runs the gate on `base=main` against `head=HEAD` with one steady compare, reading revisions with `readRevisionFile`. */
function gateReading(readRevisionFile: ReadRevisionFile): {
  status: 0 | 1 | 2;
  printed: string;
  chromium: (string | undefined)[];
  compares: number;
} {
  const { runGymrat, calls, envs } = gymratRuns(STEADY);
  const { status, printed } = runGateWith(runGymrat, () => {}, {
    args: ["base=main", "head=HEAD"],
    readRevisionFile,
  });
  return {
    status,
    printed: printed.join("\n"),
    chromium: envs.map((env) => env[CHROMIUM_VAR]),
    compares: calls.length,
  };
}

/** The text of a Chromium list holding each of `builds`, whose milestone leads its build. */
function listing(...builds: string[]): string {
  const entries = builds.map((build): [number, string] => [Number.parseInt(build, 10), build]);
  return chromiumListJson(entries);
}

/** Runs the gate on `base=main` against `head=HEAD`, whose Chromium lists `lists` holds. */
function gateOnLists(
  lists: Readonly<Record<string, string | undefined>>,
): ReturnType<typeof gateReading> {
  return gateReading(listsAt(lists));
}

describe("runGate", () => {
  const regressed = compared({ "apple#time": { verdict: "regressed", change: 12.5 } });

  it("compares the base and head it is given", () => {
    const { calls } = gateWith(STEADY);

    expect(calls[0]?.slice(0, 3)).toStrictEqual(["compare", "main", "feature"]);
  });

  describe("when given other than two revisions", () => {
    /** Runs the gate with `args`, recording the compares it runs and the files it removes. */
    function gateGiven(args: readonly string[]) {
      const { runGymrat, calls } = gymratRuns();
      const removed: string[] = [];
      const { status, printed } = runGateWith(runGymrat, () => {}, {
        args,
        remove: (file) => removed.push(file),
      });
      return { status, printed, compares: calls.length, removed };
    }

    it.each([
      { when: "one revision", args: ["main"] },
      { when: "three revisions", args: ["main", "feature", "kiwi"] },
    ])("returns 2, printing why, given $when", ({ args }) => {
      const { status, printed } = gateGiven(args);

      expect({ status, printed: printed.length }).toStrictEqual({ status: 2, printed: 1 });
    });

    it("runs no compare", () => {
      const { compares } = gateGiven(["main"]);

      expect(compares).toBe(0);
    });

    it("still removes an earlier run's files", () => {
      const { removed } = gateGiven(["main"]);

      expect(removed).toContain("verdict.txt");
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
  });

  describe("when the output directory holds an earlier run's files", () => {
    it.each<{
      when: string;
      args: readonly string[];
      runs: readonly ChildRun[];
      status: 0 | 1 | 2;
      kept: Readonly<Record<string, string>>;
    }>([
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
    it("returns 2", () => {
      const outputDir = join(temporaryDir("timing-gate-output-"), "banana.txt");
      writeFileSync(outputDir, "banana");

      const { status } = runGateIn(outputDir, ["main", "feature"], STEADY);

      expect(status).toBe(2);
    });
  });

  describe("when both revisions' lists overlap with the same build for each shared milestone", () => {
    const lists = {
      main: listing("150.0.1.0", "151.0.1.0", "152.0.1.0"),
      HEAD: listing("151.0.1.0", "152.0.1.0", "153.0.1.0"),
    };

    it("hands every compare the newest build both lists hold", () => {
      const { chromium } = gateOnLists(lists);

      expect(chromium).toStrictEqual(["chromium@152"]);
    });

    it("prints the build it times", () => {
      const { printed } = gateOnLists(lists);

      expect(printed).toMatch(wordsInOrder("152.0.1.0"));
    });
  });

  describe("when the base lists its milestones newest first", () => {
    it("hands every compare the newest build both lists hold", () => {
      const { chromium } = gateOnLists({
        main: listing("152.0.1.0", "151.0.1.0", "150.0.1.0"),
        HEAD: listing("150.0.1.0", "151.0.1.0", "152.0.1.0"),
      });

      expect(chromium).toStrictEqual(["chromium@152"]);
    });
  });

  describe("when the newest milestone both revisions list has a different build in each", () => {
    it("hands every compare the newest milestone whose build is the same in both", () => {
      const { chromium } = gateOnLists({
        main: listing("151.0.1.0", "152.0.1.0"),
        HEAD: listing("151.0.1.0", "152.0.2.0"),
      });

      expect(chromium).toStrictEqual(["chromium@151"]);
    });
  });

  it.each<{
    when: string;
    lists: Readonly<Record<string, string | undefined>>;
    named: readonly string[];
  }>([
    {
      when: "the base lists no Chromium build",
      lists: { main: undefined, HEAD: listing("152.0.1.0") },
      named: ["main"],
    },
    {
      when: "the head lists no Chromium build",
      lists: { main: listing("152.0.1.0"), HEAD: undefined },
      named: ["HEAD"],
    },
    {
      when: "the two lists share no build",
      lists: { main: listing("151.0.1.0"), HEAD: listing("152.0.1.0") },
      named: ["main", "HEAD"],
    },
  ])(
    "compares Node and Bun only, printing so naming the revisions, when $when",
    ({ lists, named }) => {
      const { status, printed, chromium } = gateOnLists(lists);

      expect({ status, chromium, named: wordsInOrder(...named).test(printed) }).toStrictEqual({
        status: 0,
        chromium: [""],
        named: true,
      });
    },
  );

  describe("when a revision's Chromium list cannot be read", () => {
    /** Runs the gate with a reader that throws git's error for a missing revision. */
    const gateUnreadable = () =>
      gateReading(() => {
        throw new Error("fatal: invalid object name 'banana'");
      });

    it("returns 2 printing the error", () => {
      const { status, printed } = gateUnreadable();

      expect([status, printed.includes("invalid object name")]).toStrictEqual([2, true]);
    });

    it("runs no compare", () => {
      const { compares } = gateUnreadable();

      expect(compares).toBe(0);
    });
  });

  describe("when the base's Chromium list is not JSON", () => {
    /** Runs the gate with a base whose Chromium list is not JSON. */
    const gateOnBrokenBase = () => gateOnLists({ main: "banana", HEAD: listing("152.0.1.0") });

    it("returns 2 naming the revision", () => {
      const { status, printed } = gateOnBrokenBase();

      expect([status, wordsInOrder("main").test(printed)]).toStrictEqual([2, true]);
    });

    it("runs no compare", () => {
      const { compares } = gateOnBrokenBase();

      expect(compares).toBe(0);
    });
  });
});

describe("revisionFileReader", () => {
  /** A repository whose one commit holds `banana.txt` reading "apple", which the working tree has since changed. */
  function committedRepository(): string {
    const root = temporaryProject("timing-gate-repository-", { "banana.txt": "apple\n" });
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "banana");
    writeFileSync(join(root, "banana.txt"), "kiwi\n");
    return root;
  }

  it("returns the file's content at the revision", () => {
    const read = revisionFileReader(committedRepository());

    const content = read("HEAD", "banana.txt");

    expect(content).toBe("apple\n");
  });

  describe("when the revision has no such file", () => {
    it("returns undefined", () => {
      const read = revisionFileReader(committedRepository());

      const content = read("HEAD", "src/chromium-versions.json");

      expect(content).toBeUndefined();
    });
  });

  describe("when the revision does not exist", () => {
    it("throws naming the revision", () => {
      const read = revisionFileReader(committedRepository());

      const error = errorOf(() => read("cherry", "banana.txt"));

      expect(error.message).toMatch(wordsInOrder("cherry"));
    });
  });

  describe("when the directory is outside any repository", () => {
    it("throws naming the git command", () => {
      const read = revisionFileReader(temporaryDir("timing-gate-no-repository-"));

      const error = errorOf(() => read("HEAD", "banana.txt"));

      expect(error.message).toMatch(wordsInOrder("git rev-parse"));
    });
  });

  describe("when git cannot list the file at a revision it finds", () => {
    it("throws naming the git command", () => {
      const read = revisionFileReader(committedRepository());

      const error = errorOf(() => read("HEAD", ":(banana)kiwi"));

      expect(error.message).toMatch(wordsInOrder("git ls-tree"));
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
