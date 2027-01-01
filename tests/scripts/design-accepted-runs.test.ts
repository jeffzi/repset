import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import type { CommandRun } from "../../scripts/command-run.js";
import {
  loadText,
  type QuietClock,
  startArgsOf,
} from "../../scripts/design/contests/accepted-runs.js";
import { runSeries } from "../../scripts/design/contests/run.js";
import {
  builtProject,
  changeTrackedFile,
  DISCARD_OUTPUT,
  fakeClock,
  git,
  idleWorkers,
  makeDistStale,
  recordingRepset,
  repsetExiting,
  repsetExitingOne,
  repsetExitingWithoutReport,
  RUN_DIR_PREFIX,
  RUN_FILE_PATTERN,
  runFilesIn,
  seriesArgs,
  seriesStreams,
} from "../design-runs/design-series.js";
import { fakeMachine, QUIET } from "../design-runs/round-series.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

/** The path of the set's header in `out`: what is neither a run's file nor the rejected directory. */
function setHeaderIn(out: string): string {
  const header = readdirSync(out).find(
    (name) => name !== "rejected" && !RUN_FILE_PATTERN.test(name),
  );
  return join(out, header ?? "");
}

/** The files the series in `out` set aside under `rejected/`, sorted; none when it has no such directory. */
function rejectedFilesIn(out: string): string[] {
  const rejected = join(out, "rejected");
  return existsSync(rejected) ? readdirSync(rejected).toSorted() : [];
}

/** The file name of the report each run of `runs` was asked to write. */
function reportNames(runs: readonly (readonly string[])[]): string[] {
  return runs.map((args) => basename(args[args.indexOf("-o") + 1] ?? ""));
}

/**
 * A machine whose load reads 0.5 at first and after any sleep, and each run's end load in turn, the
 * last one forever, once that run returns; `repset` runs each command, a listing included.
 */
function fakeRepsetMachine(
  endLoads: readonly number[],
  repset: (args: readonly string[]) => CommandRun = repsetExiting(0),
) {
  const machine = fakeMachine(endLoads, 1);
  const runs: (readonly string[])[] = [];
  return {
    runs,
    sleeps: machine.sleeps,
    clock: machine.clock,
    runRepset: (args: readonly string[]): CommandRun => {
      if (args.includes("--list")) return repset(args);
      const ended = repset(args);
      machine.afterProcess();
      runs.push(args);
      return ended;
    },
  };
}

/** Runs a series of banana.bench.ts with `args` on a machine whose runs end at `endLoads`, under idle workers. */
async function machineSeries(
  endLoads: readonly number[],
  args: readonly string[],
  repset?: (args: readonly string[]) => CommandRun,
) {
  const machine = fakeRepsetMachine(endLoads, repset);
  const out = temporaryDir(RUN_DIR_PREFIX);
  const series = await seriesStreams(
    ["banana.bench.ts", "--out", out, ...args],
    machine.runRepset,
    { clock: machine.clock },
  );
  return { ...series, out, runs: machine.runs, sleeps: machine.sleeps };
}

describe("runSeries", () => {
  describe("with --wait-quiet", () => {
    describe("when the wait runs out with the load at 2.0 or above", () => {
      it("returns 2 naming the run and the load without starting it", async () => {
        const runs: (readonly string[])[] = [];

        const series = await seriesStreams(seriesArgs("--wait-quiet"), recordingRepset(runs), {
          clock: fakeClock([2]),
        });

        expect({
          status: series.status,
          runs: runs.length,
          named: series.stderr.some((text) => text.includes("banana-01") && text.includes("2.00")),
        }).toStrictEqual({ status: 2, runs: 0, named: true });
      });
    });

    describe("when a run ends with the load at 2.9, under the quiet load with its own on top", () => {
      it("keeps it without measuring it again", async () => {
        const series = await machineSeries([2.9, QUIET], ["--wait-quiet"]);

        expect({
          status: series.status,
          runs: series.runs.length,
          files: runFilesIn(series.out),
        }).toStrictEqual({ status: 0, runs: 1, files: ["banana-01.json", "banana-01.txt"] });
      });
    });

    describe("when a run ends with the load at 3.0", () => {
      it("measures the run again after a new wait", async () => {
        const series = await machineSeries([3, QUIET], ["--wait-quiet"]);

        expect({
          status: series.status,
          runs: series.runs.length,
          waited: series.sleeps.length > 0,
          files: runFilesIn(series.out),
        }).toStrictEqual({
          status: 0,
          runs: 2,
          waited: true,
          files: ["banana-01.json", "banana-01.txt"],
        });
      });
    });

    describe("when a run kept as failed ends with the load at 3.0", () => {
      it("moves it to rejected/", async () => {
        const series = await machineSeries(
          [3, QUIET],
          ["--wait-quiet", "--keep-going"],
          repsetExitingOne(true),
        );

        expect(rejectedFilesIn(series.out)).toStrictEqual([
          "banana-01-try1.json",
          "banana-01-try1.txt",
        ]);
      });
    });

    describe("when a run is rejected on its third try", () => {
      it("lists it as lost with each try's start and end load", async () => {
        const lost = wordsInOrder("banana-01", "0.50", "5.00", "0.50", "6.00", "0.50", "7.00");

        const series = await machineSeries([5, 6, 7, QUIET], ["--wait-quiet", "--runs", "2"]);

        expect(
          [...series.stdout, ...series.stderr].some((text) =>
            lost.test(text.replaceAll("\n", " ")),
          ),
        ).toBe(true);
      });

      it("runs a further run in its place", async () => {
        const series = await machineSeries([5, 6, 7, QUIET], ["--wait-quiet", "--runs", "2"]);

        expect({
          status: series.status,
          runs: series.runs.length,
          reports: runFilesIn(series.out).filter((name) => name.endsWith(".json")).length,
        }).toStrictEqual({ status: 0, runs: 5, reports: 2 });
      });
    });

    describe("when 6 tries leave a series of 2 short", () => {
      it("returns 2 after the last try", async () => {
        const series = await machineSeries([QUIET, 5], ["--wait-quiet", "--runs", "2"]);

        expect({ status: series.status, tries: series.runs.length }).toStrictEqual({
          status: 2,
          tries: 6,
        });
      });

      it("names the accepted runs it has and the runs asked", async () => {
        const series = await machineSeries([QUIET, 5], ["--wait-quiet", "--runs", "2"]);

        expect(series.stderr.some((text) => wordsInOrder(1, 2).test(text))).toBe(true);
      });
    });
  });

  describe("without --wait-quiet", () => {
    it("accepts a run that ends with the load at 5.00", async () => {
      const series = await machineSeries([5], []);

      expect({
        status: series.status,
        runs: series.runs.length,
        files: runFilesIn(series.out),
      }).toStrictEqual({ status: 0, runs: 1, files: ["banana-01.json", "banana-01.txt"] });
    });
  });

  describe("with --resume", () => {
    /** Starts a series of three runs of `root`, then `extra`, whose second run is `second`, throwing by default, returning its out directory and arguments. */
    async function interruptedSeries(
      root: string,
      second: (args: readonly string[]) => CommandRun = () => {
        throw new Error("banana");
      },
      extra: readonly string[] = [],
    ): Promise<{ out: string; args: string[] }> {
      const out = temporaryDir(RUN_DIR_PREFIX);
      const args = ["banana.bench.ts", "--out", out, "--runs", "3", ...extra];
      let calls = 0;
      await runSeries(args, {
        runRepset: (runArgs) => {
          if (!runArgs.includes("--list")) calls += 1;
          return (calls === 2 ? second : repsetExiting(0))(runArgs);
        },
        startWorkers: idleWorkers,
        clock: fakeClock([QUIET]),
        root,
        ...DISCARD_OUTPUT,
      });
      return { out, args };
    }

    /** Resumes a series of `args` on `root`, its runs ending as `runRepset` says under `clock`, quiet by default, recording the arguments of each repset run. */
    async function resumed(
      root: string,
      args: readonly string[],
      runRepset: (args: readonly string[]) => CommandRun = repsetExiting(0),
      clock: QuietClock = fakeClock([QUIET]),
    ) {
      const runs: (readonly string[])[] = [];
      const recording = (runArgs: readonly string[]): CommandRun => {
        runs.push(runArgs);
        return runRepset(runArgs);
      };
      const series = await seriesStreams([...args, "--resume"], recording, { root, clock });
      return { ...series, runs };
    }

    /** The number of lines in `path`. */
    function lineCount(path: string): number {
      return readFileSync(path, "utf8").trimEnd().split("\n").length;
    }

    it("runs only the runs after the last accepted one", async () => {
      const root = builtProject();
      const { args } = await interruptedSeries(root);

      const series = await resumed(root, args);

      expect({ status: series.status, reports: reportNames(series.runs) }).toStrictEqual({
        status: 0,
        reports: ["banana-02.json", "banana-03.json"],
      });
    });

    it("continues after the highest accepted run when a failed run left a gap", async () => {
      const root = builtProject();
      const { args } = await interruptedSeries(root, repsetExitingWithoutReport(1), [
        "--keep-going",
      ]);

      const series = await resumed(root, args);

      expect({ status: series.status, reports: reportNames(series.runs) }).toStrictEqual({
        status: 0,
        reports: ["banana-04.json"],
      });
    });

    it("keeps a run that fails again beside its first failure", async () => {
      const root = builtProject();
      const { out, args } = await interruptedSeries(root, repsetExitingWithoutReport(1));

      await resumed(root, args, repsetExitingWithoutReport(1));

      expect(readdirSync(join(out, "rejected")).toSorted()).toStrictEqual([
        "banana-02-failed1.txt",
        "banana-02-failed2.txt",
      ]);
    });

    it("adds one line to the set's header", async () => {
      const root = builtProject();
      const { out, args } = await interruptedSeries(root);
      const setHeader = setHeaderIn(out);
      const before = lineCount(setHeader);

      await resumed(root, args);

      expect(lineCount(setHeader) - before).toBe(1);
    });

    describe("when the second of three runs was kept as failed", () => {
      it("measures only the third, returning 2", async () => {
        const root = builtProject();
        const { args } = await interruptedSeries(root, repsetExitingOne(true));

        const series = await resumed(root, args);

        expect({
          status: series.status,
          reports: reportNames(series.runs),
        }).toStrictEqual({ status: 2, reports: ["banana-03.json"] });
      });

      it("returns 2 when no run is left to measure", async () => {
        const root = builtProject();
        const { args } = await interruptedSeries(root, repsetExitingOne(true), ["--keep-going"]);

        const series = await resumed(root, args);

        expect({ status: series.status, runs: series.runs.length }).toStrictEqual({
          status: 2,
          runs: 0,
        });
      });

      it("has 5 tries left, 3 for each run not kept as passed less the failed one", async () => {
        const root = builtProject();
        const { args } = await interruptedSeries(root, repsetExitingOne(true), ["--wait-quiet"]);
        const machine = fakeRepsetMachine([5]);

        await resumed(root, args, machine.runRepset, machine.clock);

        expect(machine.runs).toHaveLength(5);
      });

      it("returns 2 naming it when the busy workers do not start", async () => {
        const root = builtProject();
        const { args } = await interruptedSeries(root, repsetExitingOne(true), ["--load", "1"]);

        const series = await seriesStreams([...args, "--resume"], repsetExiting(0), {
          root,
          clock: fakeClock([QUIET]),
          startWorkers: () => Promise.reject(new Error("kiwi")),
        });

        expect({
          status: series.status,
          named: series.stderr.some((text) => text.includes("banana-02")),
        }).toStrictEqual({ status: 2, named: true });
      });
    });

    describe.each([
      {
        problem: "has no text file",
        damage: (textPath: string) => {
          rmSync(textPath);
        },
      },
      {
        problem: "has an exit line only in repset's own output",
        damage: (textPath: string) => {
          const text = readFileSync(textPath, "utf8");
          writeFileSync(textPath, text.replace(/^exit \d+$/mu, "exit 0\nkiwi"));
        },
      },
    ])("when a kept run $problem", ({ damage }) => {
      it("returns 2 naming it before any run, leaving the set's header as it was", async () => {
        const root = builtProject();
        const { out, args } = await interruptedSeries(root);
        const setHeader = setHeaderIn(out);
        const before = readFileSync(setHeader, "utf8");
        damage(join(out, "banana-01.txt"));

        const series = await resumed(root, args);

        expect({
          status: series.status,
          runs: series.runs.length,
          named: series.stderr.some((text) => text.includes("banana-01")),
          header: readFileSync(setHeader, "utf8"),
        }).toStrictEqual({ status: 2, runs: 0, named: true, header: before });
      });
    });

    describe("when an argument holding a space is split into two", () => {
      it("returns 2 naming both lists of arguments before any run", async () => {
        const root = builtProject();
        const { args } = await interruptedSeries(root, undefined, ["--filter", "a b"]);

        const series = await resumed(root, [...args.slice(0, -1), "a", "b"]);

        const asked = ["banana.bench.ts", "--runs", "3", "--filter"];
        expect({
          status: series.status,
          runs: series.runs.length,
          named: [
            [...asked, "a", "b"],
            [...asked, "a b"],
          ].map((list) => series.stderr.some((text) => text.includes(JSON.stringify(list)))),
        }).toStrictEqual({ status: 2, runs: 0, named: [true, true] });
      });
    });

    it("accepts the same arguments when one holds the text that introduces them", async () => {
      const root = builtProject();
      const { args } = await interruptedSeries(root, undefined, ["--filter", "a, arguments b"]);

      const series = await resumed(root, args);

      expect({ status: series.status, stderr: series.stderr }).toStrictEqual({
        status: 0,
        stderr: [],
      });
    });

    describe("when --out holds no started series", () => {
      it("returns 2 naming the directory before any run", async () => {
        const root = builtProject();
        const out = temporaryDir(RUN_DIR_PREFIX);

        const series = await resumed(root, ["banana.bench.ts", "--out", out]);

        expect({
          status: series.status,
          runs: series.runs.length,
          named: series.stderr.some((text) => text.includes(out)),
        }).toStrictEqual({ status: 2, runs: 0, named: true });
      });
    });

    describe("when the set's header names no start of the series", () => {
      it("returns 2 naming the header before any run", async () => {
        const root = builtProject();
        const { out, args } = await interruptedSeries(root);
        const setHeader = setHeaderIn(out);
        writeFileSync(setHeader, "# banana\n");

        const series = await resumed(root, args);

        expect({
          status: series.status,
          runs: series.runs.length,
          named: series.stderr.some((text) => text.includes(setHeader)),
        }).toStrictEqual({ status: 2, runs: 0, named: true });
      });
    });

    describe.each([
      {
        difference: "commit",
        change: (root: string) => {
          git(root, "commit", "-q", "--allow-empty", "-m", "kiwi");
        },
        runs: "3",
        named: wordsInOrder("commit"),
      },
      {
        difference: "tree",
        change: changeTrackedFile,
        runs: "3",
        named: wordsInOrder("dirty"),
      },
      {
        difference: "dist",
        change: makeDistStale,
        runs: "3",
        named: wordsInOrder("dist", "src"),
      },
      {
        difference: "--runs",
        change: () => undefined,
        runs: "4",
        named: wordsInOrder("runs", 4, "runs", 3),
      },
    ])("when the $difference differs from the first start", ({ change, runs, named }) => {
      it("returns 2 naming it before any run", async () => {
        const root = builtProject();
        const { args } = await interruptedSeries(root);
        change(root);

        const series = await resumed(root, [...args.slice(0, -1), runs]);

        expect({
          status: series.status,
          runs: series.runs.length,
          named: series.stderr.some((text) => named.test(text)),
        }).toStrictEqual({ status: 2, runs: 0, named: true });
      });
    });
  });
});

describe("startArgsOf", () => {
  const START_ONLY = new Set(["--out"]);

  it.each([
    { given: ["--out", "kiwi", "--runs", "2"], kept: ["--runs", "2"] },
    { given: ["--runs", "2", "--resume"], kept: ["--runs", "2"] },
    { given: ["--out=kiwi", "--runs", "2"], kept: ["--runs", "2"] },
  ])("keeps $kept of $given", ({ given, kept }) => {
    const args = startArgsOf(given, START_ONLY);

    expect(args).toStrictEqual(kept);
  });
});

describe("loadText", () => {
  it.each([
    { load: 2.996, text: "2.99" },
    { load: 2.3, text: "2.30" },
  ])("prints $load as $text, never above the load it reads", ({ load, text }) => {
    const printed = loadText(load);

    expect(printed).toBe(text);
  });
});
