import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import { loadText, waitForQuiet } from "../../scripts/design/contests/accepted-runs.js";
import { runSeries } from "../../scripts/design/contests/run.js";
import type { RepsetRun } from "../../scripts/design/contests/run.js";
import {
  builtProject,
  DISCARD_OUTPUT,
  DIST_TIME,
  fakeClock,
  git,
  idleWorkers,
  recordingRepset,
  repsetExiting,
  repsetExitingOne,
  repsetExitingWithoutReport,
  RUN_DIR_PREFIX,
  RUN_FILE_PATTERN,
  runFilesIn,
  seriesArgs,
  seriesStreams,
} from "../helpers/design-series.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

/** The names in `dir` that are neither a run's file nor the rejected directory. */
function setFilesIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => name !== "rejected" && !RUN_FILE_PATTERN.test(name));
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

const QUIET = 0.5;

/**
 * A machine whose load reads 0.5 at first and after any sleep, and each run's end load in turn, the
 * last one forever, once that run returns; `repset` runs each command, a listing included.
 */
function fakeMachine(
  endLoads: readonly number[],
  repset: (args: readonly string[]) => RepsetRun = repsetExiting(0),
) {
  let load = QUIET;
  let now = 0;
  const runs: (readonly string[])[] = [];
  const sleeps: number[] = [];
  return {
    runs,
    sleeps,
    clock: {
      load: () => load,
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
        load = QUIET;
        await Promise.resolve();
      },
    },
    runRepset: (args: readonly string[]): RepsetRun => {
      if (args.includes("--list")) return repset(args);
      const ended = repset(args);
      load = endLoads[Math.min(runs.length, endLoads.length - 1)] ?? QUIET;
      runs.push(args);
      return ended;
    },
  };
}

/** Runs a series of banana.bench.ts with `args` on a machine whose runs end at `endLoads`, under idle workers. */
async function machineSeries(
  endLoads: readonly number[],
  args: readonly string[],
  repset?: (args: readonly string[]) => RepsetRun,
) {
  const machine = fakeMachine(endLoads, repset);
  const out = temporaryDir(RUN_DIR_PREFIX);
  const series = await seriesStreams(
    ["banana.bench.ts", "--out", out, ...args],
    machine.runRepset,
    {
      startWorkers: idleWorkers,
      clock: machine.clock,
    },
  );
  return { ...series, out, runs: machine.runs, sleeps: machine.sleeps };
}

describe("runSeries", () => {
  describe("with --wait-quiet", () => {
    it("waits before each run, so the second run's header names the load the first left", async () => {
      const series = await machineSeries([1.5, QUIET], ["--wait-quiet", "--runs", "2"]);

      expect(readFileSync(join(series.out, "banana-02.txt"), "utf8")).toMatch(
        wordsInOrder("quiet at", "1.50"),
      );
    });

    describe("when the wait runs out with the load at 2.0 or above", () => {
      it("returns 2 naming the run and the load without starting it", async () => {
        const runs: (readonly string[])[] = [];

        const series = await seriesStreams(seriesArgs("--wait-quiet"), recordingRepset(runs), {
          startWorkers: idleWorkers,
          clock: fakeClock([5]).clock,
        });

        expect({
          status: series.status,
          runs: runs.length,
          named: series.stderr.some((text) => text.includes("banana-01") && text.includes("5.00")),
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
      it("moves its report and header to rejected/, named with the try", async () => {
        const series = await machineSeries([3, QUIET], ["--wait-quiet"]);

        expect(readdirSync(join(series.out, "rejected")).toSorted()).toStrictEqual([
          "banana-01-try1.json",
          "banana-01-try1.txt",
        ]);
      });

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

      it("keeps no absolute path in the rejected run's header", async () => {
        const series = await machineSeries([3, QUIET], ["--wait-quiet"]);

        const header = readFileSync(join(series.out, "rejected", "banana-01-try1.txt"), "utf8");
        expect(header.includes(series.out)).toBe(false);
      });
    });

    describe("when a run kept as failed ends with the load at 3.0", () => {
      it("moves it to rejected/ and measures it again", async () => {
        const series = await machineSeries(
          [3, QUIET],
          ["--wait-quiet", "--keep-going"],
          repsetExitingOne(true),
        );

        expect({
          rejected: rejectedFilesIn(series.out),
          runs: series.runs.length,
        }).toStrictEqual({ rejected: ["banana-01-try1.json", "banana-01-try1.txt"], runs: 2 });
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

    describe.each([
      { asked: 2, endLoads: [QUIET, 5], tries: 6 },
      { asked: 1, endLoads: [5], tries: 3 },
    ])("when $tries tries leave a series of $asked short", ({ asked, endLoads, tries }) => {
      it("returns 2 after the last try", async () => {
        const series = await machineSeries(endLoads, ["--wait-quiet", "--runs", String(asked)]);

        expect({ status: series.status, tries: series.runs.length }).toStrictEqual({
          status: 2,
          tries,
        });
      });
    });

    it("names the accepted runs it has and the runs asked when the tries run out", async () => {
      const series = await machineSeries([QUIET, 5], ["--wait-quiet", "--runs", "2"]);

      expect(
        series.stderr.some((text) => wordsInOrder(1, "of", 2, "runs accepted").test(text)),
      ).toBe(true);
    });
  });

  describe.each([{ given: [] }, { given: ["--wait-quiet", "--allow-loaded"] }])(
    "given $given",
    ({ given }) => {
      it("accepts a run that ends with the load at 5.00", async () => {
        const series = await machineSeries([5], given);

        expect({
          status: series.status,
          runs: series.runs.length,
          files: runFilesIn(series.out),
        }).toStrictEqual({ status: 0, runs: 1, files: ["banana-01.json", "banana-01.txt"] });
      });
    },
  );

  describe("with --resume", () => {
    /** Starts a series of three runs of `root`, then `extra`, whose second run is `second`, throwing by default, returning its out directory and arguments. */
    async function interruptedSeries(
      root: string,
      second: (args: readonly string[]) => RepsetRun = () => {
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
        clock: fakeClock([QUIET]).clock,
        root,
        ...DISCARD_OUTPUT,
      });
      return { out, args };
    }

    /** Resumes a series of `args` on `root`, its runs ending as `runRepset` says, recording the arguments of each repset run. */
    async function resumed(
      root: string,
      args: readonly string[],
      runRepset: (args: readonly string[]) => RepsetRun = repsetExiting(0),
    ) {
      const runs: (readonly string[])[] = [];
      const recording = (runArgs: readonly string[]): RepsetRun => {
        runs.push(runArgs);
        return runRepset(runArgs);
      };
      const series = await seriesStreams([...args, "--resume"], recording, {
        startWorkers: idleWorkers,
        clock: fakeClock([QUIET]).clock,
        root,
      });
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

    it("runs again a run that exited without writing its report", async () => {
      const root = builtProject();
      const { args } = await interruptedSeries(root, repsetExitingWithoutReport(1));

      const series = await resumed(root, args);

      expect({ status: series.status, reports: reportNames(series.runs) }).toStrictEqual({
        status: 0,
        reports: ["banana-02.json", "banana-03.json"],
      });
    });

    it("counts a run kept as failed in its slot, running it no more", async () => {
      const root = builtProject();
      const { args } = await interruptedSeries(root, repsetExitingOne(true));

      const series = await resumed(root, args);

      expect({ status: series.status, reports: reportNames(series.runs) }).toStrictEqual({
        status: 0,
        reports: ["banana-03.json"],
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
      const setFiles = setFilesIn(out);
      expect(setFiles).toHaveLength(1);
      const setHeader = join(out, setFiles[0] ?? "");
      const before = lineCount(setHeader);

      await resumed(root, args);

      expect({ setFiles: setFilesIn(out), added: lineCount(setHeader) - before }).toStrictEqual({
        setFiles,
        added: 1,
      });
    });

    describe.each([
      {
        difference: "commit",
        change: (root: string) => {
          git(root, "commit", "-q", "--allow-empty", "-m", "kiwi");
        },
        runs: "3",
      },
      {
        difference: "tree",
        change: (root: string) => {
          writeFileSync(join(root, "README.md"), "kiwi and banana\n");
        },
        runs: "3",
      },
      {
        difference: "dist",
        change: (root: string) => {
          utimesSync(join(root, "src/cli/args.ts"), DIST_TIME + 60, DIST_TIME + 60);
        },
        runs: "3",
      },
      { difference: "--runs", change: () => undefined, runs: "4" },
    ])("when the $difference differs from the first start", ({ difference, change, runs }) => {
      it("returns 2 naming it before any run", async () => {
        const root = builtProject();
        const { args } = await interruptedSeries(root);
        change(root);

        const series = await resumed(root, [...args.slice(0, -1), runs]);

        expect({
          status: series.status,
          runs: series.runs.length,
          named: series.stderr.some((text) => text.includes(difference)),
        }).toStrictEqual({ status: 2, runs: 0, named: true });
      });
    });
  });
});

describe("waitForQuiet", () => {
  it("waits until the one-minute load reads under 2", async () => {
    const { clock, sleeps } = fakeClock([3, 2, 1.9]);

    await waitForQuiet(() => {}, clock);

    expect(sleeps).toHaveLength(2);
  });

  it("stops waiting once 20 minutes have passed", async () => {
    const { clock, sleeps } = fakeClock([5]);

    await waitForQuiet(() => {}, clock);

    expect(sleeps.reduce((total, ms) => total + ms, 0)).toBe(20 * 60 * 1000);
  });
});

describe("loadText", () => {
  it.each([
    { load: 2.996, text: "2.99" },
    { load: 2.3, text: "2.30" },
  ])("prints $load as $text, never above the load it reads", ({ load, text }) => {
    expect(loadText(load)).toBe(text);
  });
});
