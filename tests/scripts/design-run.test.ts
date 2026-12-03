import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { startWorkers, type Workers } from "../../scripts/design/contests/busy-workers.js";
import { runSeries } from "../../scripts/design/contests/run.js";
import type { RepsetRun } from "../../scripts/design/contests/run.js";
import {
  builtProject,
  DISCARD_OUTPUT,
  DIST_TIME,
  fakeClock,
  idleWorkers,
  recordingRepset,
  repsetExiting,
  repsetExitingOne,
  repsetExitingWithoutReport,
  repsetReportingOne,
  RUN_DIR_PREFIX,
  runFilesIn,
  seriesArgs,
  type SeriesInput,
  seriesStreams,
} from "../helpers/design-series.js";
import { ROOT } from "../helpers/fixture-path.js";
import { reportAt } from "../helpers/report-file.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir, temporaryProject } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const RUN_SCRIPT = "scripts/design/contests/run.ts";

const QUICK = ["--min-time", "1", "--min-sample-count", "1"];

/** A bench file of the built package whose one case fails unless `DESIGN_RUN_FRUIT` is `kiwi`. */
const BENCH_NEEDING_KIWI = `import { bench } from ${JSON.stringify(pathToFileURL(join(ROOT, "dist", "index.js")).href)};

bench("banana", () => {
  if (process.env["DESIGN_RUN_FRUIT"] !== "kiwi") throw new Error("no kiwi");
});
`;

/** Whether the series in `out` set any file aside under `rejected/`; false when it holds none. */
function setAsideIn(out: string): boolean {
  const rejected = join(out, "rejected");
  return existsSync(rejected) && readdirSync(rejected).length > 0;
}

/** Whether any text printed to each stream matches `pattern`. */
function mentionedOn(
  series: { stdout: string[]; stderr: string[] },
  pattern: RegExp,
): { stderr: boolean; stdout: boolean } {
  return {
    stderr: series.stderr.some((text) => pattern.test(text)),
    stdout: series.stdout.some((text) => pattern.test(text)),
  };
}

/** Busy workers that start no process, whose `stopped` settles once they are stopped. */
function stoppableWorkers() {
  const stop = Promise.withResolvers<void>();
  let stopped = false;
  return {
    stopped: stop.promise,
    isStopped: () => stopped,
    start: (): Promise<Workers> =>
      Promise.resolve({
        processIds: [],
        stop: () => {
          stopped = true;
          stop.resolve();
          return Promise.resolve();
        },
      }),
  };
}

/** Runs one run of banana.bench.ts with `args` under a quiet fake clock and idle workers, then `input`, returning its out directory and header. */
async function firstHeader(
  args: readonly string[],
  input: Partial<SeriesInput> = {},
): Promise<{ out: string; header: string }> {
  const out = temporaryDir(RUN_DIR_PREFIX);
  await runSeries(["banana.bench.ts", "--out", out, ...args], {
    runRepset: repsetExiting(0),
    startWorkers: idleWorkers,
    clock: fakeClock([0.5]).clock,
    ...DISCARD_OUTPUT,
    ...input,
  });
  return { out, header: readFileSync(join(out, "banana-01.txt"), "utf8") };
}

/** Whether a process with `pid` still exists. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Starts three workers whose second spawns a missing executable, recording every child spawned. */
async function startWithSecondMissing(spawned: ChildProcess[]): Promise<Workers> {
  const missing = join(temporaryDir(RUN_DIR_PREFIX), "banana");
  return startWorkers(3, (command, args, options) => {
    const child = spawn(spawned.length === 1 ? missing : command, args, options);
    spawned.push(child);
    return child;
  });
}

describe("runSeries", () => {
  it("writes each run's report and header under the bench name, numbered from 01", async () => {
    const out = temporaryDir(RUN_DIR_PREFIX);

    await runSeries(["contests/banana.bench.ts", "--out", out, "--runs", "3"], {
      runRepset: repsetExiting(0),
      startWorkers,
      ...DISCARD_OUTPUT,
    });

    expect(runFilesIn(out)).toStrictEqual([
      "banana-01.json",
      "banana-01.txt",
      "banana-02.json",
      "banana-02.txt",
      "banana-03.json",
      "banana-03.txt",
    ]);
  });

  describe("when every run succeeds", () => {
    it("prints its progress to stdout and nothing to stderr", async () => {
      const series = await seriesStreams(seriesArgs(), repsetExiting(0));

      expect({
        status: series.status,
        progress: series.stdout.length > 0,
        stderr: series.stderr,
      }).toStrictEqual({ status: 0, progress: true, stderr: [] });
    });
  });

  describe("when the arguments are not a series", () => {
    it("prints the usage error to stderr, not stdout", async () => {
      const series = await seriesStreams([], repsetExiting(0));

      expect({
        status: series.status,
        stdout: series.stdout,
        error: series.stderr.length > 0,
      }).toStrictEqual({ status: 2, stdout: [], error: true });
    });
  });

  describe("when a repset run throws", () => {
    it("prints the thrown message to stderr, not stdout", async () => {
      const thrown = wordsInOrder("kiwi");

      const series = await seriesStreams(seriesArgs(), () => {
        throw new Error("kiwi");
      });

      expect(mentionedOn(series, thrown)).toStrictEqual({ stderr: true, stdout: false });
    });
  });

  describe("when a repset run exits with a failing status", () => {
    it("prints the failed-run line naming that status to stderr, not stdout", async () => {
      const failed = wordsInOrder(7);

      const series = await seriesStreams(seriesArgs(), repsetExiting(7));

      expect(mentionedOn(series, failed)).toStrictEqual({ stderr: true, stdout: false });
    });
  });

  describe("when a count is above the largest safe integer", () => {
    it("returns 2 without a run", async () => {
      const runs: (readonly string[])[] = [];

      const { status } = await seriesStreams(seriesArgs("--runs", "9007199254740992"), (args) => {
        runs.push(args);
        throw new Error("banana");
      });

      expect({ status, runs: runs.length }).toStrictEqual({ status: 2, runs: 0 });
    });
  });

  describe("when the load is 0", () => {
    it("runs the series", async () => {
      const series = await seriesStreams(seriesArgs("--load", "0"), repsetExiting(0));

      expect({ status: series.status, stderr: series.stderr }).toStrictEqual({
        status: 0,
        stderr: [],
      });
    });
  });

  describe.each([
    { problem: "the run count is 0", given: ["--runs", "0"], options: ["--runs"] },
    { problem: "--runs has no value", given: ["--runs"], options: ["--runs"] },
    {
      problem: "--allow-loaded comes without --wait-quiet",
      given: ["--allow-loaded"],
      options: ["--allow-loaded"],
    },
    {
      problem: "--wait-quiet comes with --load",
      given: ["--wait-quiet", "--load", "2"],
      options: ["--wait-quiet", "--load"],
    },
  ])("when $problem", ({ given, options }) => {
    it(`returns 2 with a usage error naming ${options.join(" and ")} before any run`, async () => {
      const runs: (readonly string[])[] = [];

      const series = await seriesStreams(seriesArgs(...given), recordingRepset(runs));

      expect({
        status: series.status,
        runs: runs.length,
        stdout: series.stdout,
        named: series.stderr.some((text) => {
          const message = text.split("\nusage: ")[0] ?? "";
          return text.startsWith("run.ts: ") && options.every((option) => message.includes(option));
        }),
      }).toStrictEqual({ status: 2, runs: 0, stdout: [], named: true });
    });
  });

  describe("when REPSET_CALLS_PER_SAMPLE is set", () => {
    it(
      "runs each repset child in the inherited environment without that variable",
      { timeout: SPAWN_TIMEOUT_MS },
      () => {
        const out = temporaryDir(RUN_DIR_PREFIX);
        const bench = join(temporaryDir(RUN_DIR_PREFIX), "banana.bench.ts");
        writeFileSync(bench, BENCH_NEEDING_KIWI);

        const series = spawnSync(
          process.execPath,
          ["--import", "tsx", RUN_SCRIPT, bench, "--out", out, "--runs", "1", ...QUICK],
          {
            cwd: ROOT,
            env: { ...process.env, REPSET_CALLS_PER_SAMPLE: "1", DESIGN_RUN_FRUIT: "kiwi" },
            encoding: "utf8",
            timeout: SPAWN_TIMEOUT_MS,
          },
        );

        expect(series.status).toBe(0);
        const [result] = reportAt(join(out, "banana-01.json")).results;
        expect({
          status: result?.status,
          fixed: result?.measurements[0]?.time?.sampling.callsPerSampleFixed,
        }).toStrictEqual({ status: "ok", fixed: false });
      },
    );
  });

  describe("when the built repset's one case fails", () => {
    it("keeps the run in the set as a failed run", { timeout: SPAWN_TIMEOUT_MS }, () => {
      const out = temporaryDir(RUN_DIR_PREFIX);
      const bench = join(temporaryDir(RUN_DIR_PREFIX), "banana.bench.ts");
      writeFileSync(bench, BENCH_NEEDING_KIWI);
      const { DESIGN_RUN_FRUIT: _fruit, ...env } = process.env;

      const series = spawnSync(
        process.execPath,
        ["--import", "tsx", RUN_SCRIPT, bench, "--out", out, "--runs", "1", ...QUICK],
        { cwd: ROOT, env, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS },
      );

      expect({ status: series.status, files: runFilesIn(out) }).toStrictEqual({
        status: 2,
        files: ["banana-01.json", "banana-01.txt"],
      });
    });
  });

  describe("when a run fails under load", () => {
    it("returns 2 with every busy worker stopped", async () => {
      const processIds: number[] = [];
      const recordingWorkers = async (count: number): Promise<Workers> => {
        const workers = await startWorkers(count);
        processIds.push(...workers.processIds);
        return workers;
      };

      const status = await runSeries(seriesArgs("--load", "2"), {
        runRepset: repsetExiting(1),
        startWorkers: recordingWorkers,
        ...DISCARD_OUTPUT,
      });

      expect({
        status,
        workers: processIds.length,
        alive: processIds.filter(isAlive),
      }).toStrictEqual({
        status: 2,
        workers: 2,
        alive: [],
      });
    });
  });

  describe("when SIGTERM arrives while a run is in flight under load", () => {
    it("stops the busy workers before the run ends, returning non-zero without another run", async () => {
      const signals = new EventEmitter();
      const workers = stoppableWorkers();
      const runs: (readonly string[])[] = [];
      const runStarted = Promise.withResolvers<void>();
      let settled = false;
      const series = runSeries(seriesArgs("--load", "2", "--runs", "2"), {
        runRepset: async (args) => {
          runs.push(args);
          runStarted.resolve();
          await workers.stopped;
          return { status: 0, stdout: "", stderr: "" };
        },
        startWorkers: workers.start,
        signals,
        ...DISCARD_OUTPUT,
      }).finally(() => {
        settled = true;
      });
      await runStarted.promise;
      await nextTurn();
      const inFlightAtSignal = !settled;

      signals.emit("SIGTERM");
      const status = await series;

      expect({
        inFlightAtSignal,
        failed: status !== 0,
        runs: runs.length,
        stopped: workers.isStopped(),
      }).toStrictEqual({ inFlightAtSignal: true, failed: true, runs: 1, stopped: true });
    });
  });

  describe.each(["SIGINT", "SIGTERM"])(
    "when %s arrives while a run that then exits 0 is in flight under load",
    (signal) => {
      it("keeps none of its files as an accepted run, returning non-zero without another run", async () => {
        const out = temporaryDir(RUN_DIR_PREFIX);
        const signals = new EventEmitter();
        const workers = stoppableWorkers();
        const runs: (readonly string[])[] = [];
        const runStarted = Promise.withResolvers<void>();
        const series = runSeries(["banana.bench.ts", "--out", out, "--load", "2", "--runs", "2"], {
          runRepset: async (args) => {
            runs.push(args);
            runStarted.resolve();
            await workers.stopped;
            return repsetExiting(0)(args);
          },
          startWorkers: workers.start,
          signals,
          ...DISCARD_OUTPUT,
        });
        await runStarted.promise;
        await nextTurn();

        signals.emit(signal);
        const status = await series;

        expect({
          failed: status !== 0,
          runs: runs.length,
          files: runFilesIn(out),
        }).toStrictEqual({ failed: true, runs: 1, files: [] });
      });
    },
  );

  describe("each run's header", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each([
      { load: [], workers: 0 },
      { load: ["--load", "2"], workers: 2 },
    ])("names $workers busy workers given $load", async ({ load, workers }) => {
      const { header } = await firstHeader(load);

      expect(header).toMatch(wordsInOrder(workers, "busy workers"));
    });

    it.each([
      { wait: [], loads: [0.5], ended: ["no wait"] },
      { wait: ["--wait-quiet"], loads: [3, 1.25], ended: ["quiet at", "1.25"] },
      { wait: ["--wait-quiet", "--allow-loaded"], loads: [5], ended: ["gave up at", "5.00"] },
    ])("says the quiet wait ended as $ended given $wait", async ({ wait, loads, ended }) => {
      const { header } = await firstHeader(wait, { clock: fakeClock(loads).clock });

      expect(header).toMatch(wordsInOrder(...ended));
    });

    it("reads the start load before the busy workers start", async () => {
      let started = false;
      const clock = {
        load: () => (started ? 8.5 : 0.75),
        now: () => 0,
        sleep: () => Promise.resolve(),
      };
      const startCountingWorkers = (): Promise<Workers> => {
        started = true;
        return idleWorkers();
      };

      const { header } = await firstHeader(["--load", "8"], {
        clock,
        startWorkers: startCountingWorkers,
      });

      expect(header).toMatch(wordsInOrder("start load", "0.75"));
    });

    it("holds the start load in every run's header", async () => {
      const out = temporaryDir(RUN_DIR_PREFIX);

      await runSeries(["banana.bench.ts", "--out", out, "--runs", "2"], {
        runRepset: repsetExiting(0),
        startWorkers: idleWorkers,
        ...DISCARD_OUTPUT,
      });

      expect(
        ["banana-01.txt", "banana-02.txt"].map((file) =>
          wordsInOrder("start load").test(readFileSync(join(out, file), "utf8")),
        ),
      ).toStrictEqual([true, true]);
    });

    it.each([
      {
        situation: "the tree matches the commit",
        change: () => undefined,
        mark: ["tree", "clean"],
      },
      {
        situation: "a tracked file has changed",
        change: (root: string) => {
          writeFileSync(join(root, "README.md"), "kiwi and banana\n");
        },
        mark: ["tree", "dirty"],
      },
      {
        situation: "dist/ is newer than every file under src/",
        change: () => undefined,
        mark: ["dist", "current"],
      },
      {
        situation: "a file deep under src/ is newer than dist/",
        change: (root: string) => {
          utimesSync(join(root, "src/cli/args.ts"), DIST_TIME + 60, DIST_TIME + 60);
        },
        mark: ["dist", "stale"],
      },
    ])("marks the commit $mark when $situation", async ({ change, mark }) => {
      const root = builtProject();
      change(root);

      const { header } = await firstHeader([], { root });

      expect(header).toMatch(wordsInOrder("repset", ...mark));
    });

    it("marks each run's tree as it was when that run started", async () => {
      const root = builtProject();
      const out = temporaryDir(RUN_DIR_PREFIX);
      let runs = 0;

      await runSeries(["banana.bench.ts", "--out", out, "--runs", "2"], {
        runRepset: (args) => {
          runs += 1;
          if (runs === 1) writeFileSync(join(root, "README.md"), "kiwi and banana\n");
          return repsetExiting(0)(args);
        },
        startWorkers: idleWorkers,
        clock: fakeClock([0.5]).clock,
        root,
        ...DISCARD_OUTPUT,
      });

      expect(
        ["banana-01.txt", "banana-02.txt"].map(
          (file) => /tree (\w+)/u.exec(readFileSync(join(out, file), "utf8"))?.[1],
        ),
      ).toStrictEqual(["clean", "dirty"]);
    });

    it("reads the commit and the tree mark as absent when git cannot be run", async () => {
      const root = temporaryProject(RUN_DIR_PREFIX, { "src/index.ts": "", "dist/cli.js": "" });
      vi.stubEnv("PATH", temporaryDir(RUN_DIR_PREFIX));

      const { header } = await firstHeader([], { root });

      expect(header).toMatch(wordsInOrder("repset", "absent", "tree", "absent"));
    });

    it("names the report on its command line by file name alone", async () => {
      const { out, header } = await firstHeader([]);

      const command = header.split("\n").find((line) => line.includes("command:")) ?? "";
      expect({
        directory: command.includes(basename(out)),
        report: /\sbanana-01\.json\b/u.test(command),
      }).toStrictEqual({ directory: false, report: true });
    });
  });

  describe.each(["banana-01.json", "banana-02.txt", "banana-set.txt"])(
    "when --out already holds %s",
    (file) => {
      it("returns 2 naming the directory before any run", async () => {
        const out = temporaryProject(RUN_DIR_PREFIX, { [file]: "{}" });
        const runs: (readonly string[])[] = [];

        const series = await seriesStreams(
          ["banana.bench.ts", "--out", out],
          recordingRepset(runs),
        );

        expect({
          status: series.status,
          runs: runs.length,
          named: series.stderr.some((text) => text.includes(out)),
        }).toStrictEqual({ status: 2, runs: 0, named: true });
      });
    },
  );

  describe("when --out holds only another series' report", () => {
    it("runs the series", async () => {
      const out = temporaryProject(RUN_DIR_PREFIX, { "kiwi-01.json": "{}" });

      const series = await seriesStreams(["banana.bench.ts", "--out", out], repsetExiting(0));

      expect(series.status).toBe(0);
    });
  });

  describe("when --out does not exist yet", () => {
    it("creates it and runs the series", async () => {
      const out = join(temporaryDir(RUN_DIR_PREFIX), "kiwi");

      const series = await seriesStreams(["banana.bench.ts", "--out", out], repsetExiting(0));

      expect({ status: series.status, files: runFilesIn(out) }).toStrictEqual({
        status: 0,
        files: ["banana-01.json", "banana-01.txt"],
      });
    });
  });

  describe("when the first and third of three runs exit non-zero", () => {
    /**
     * A repset run that fails unless it is the second, recording the arguments of each, and of each
     * listing in `listings`.
     */
    function failingAroundSecond(
      runs: (readonly string[])[],
      listings: (readonly string[])[] = [],
    ) {
      return (args: readonly string[]): RepsetRun => {
        if (args.includes("--list")) {
          listings.push(args);
          return repsetExitingOne(true)(args);
        }
        runs.push(args);
        return (runs.length === 2 ? repsetExiting(0) : repsetExitingOne(true))(args);
      };
    }

    it("stops after the first without --keep-going", async () => {
      const runs: (readonly string[])[] = [];

      const series = await seriesStreams(seriesArgs("--runs", "3"), failingAroundSecond(runs));

      expect({ status: series.status, runs: runs.length }).toStrictEqual({ status: 2, runs: 1 });
    });

    it("runs all three with --keep-going, returning 2 naming both failed runs", async () => {
      const runs: (readonly string[])[] = [];

      const series = await seriesStreams(
        seriesArgs("--runs", "3", "--keep-going"),
        failingAroundSecond(runs),
      );

      expect({
        status: series.status,
        runs: runs.length,
        named: series.stderr.some((text) => wordsInOrder("banana-01", "banana-03").test(text)),
      }).toStrictEqual({ status: 2, runs: 3, named: true });
    });

    it.each([
      { given: [], files: ["banana-01.json", "banana-01.txt"] },
      {
        given: ["--keep-going"],
        files: [
          "banana-01.json",
          "banana-01.txt",
          "banana-02.json",
          "banana-02.txt",
          "banana-03.json",
          "banana-03.txt",
        ],
      },
    ])(
      "keeps each run that wrote its report before exiting 1 in the set given $given",
      async ({ given, files }) => {
        const args = seriesArgs("--runs", "3", ...given);
        const out = args[args.indexOf("--out") + 1] ?? "";

        await seriesStreams(args, failingAroundSecond([]));

        expect(runFilesIn(out)).toStrictEqual(files);
      },
    );

    it.each([
      { how: "exits 1 without its report", repset: repsetExitingWithoutReport(1) },
      { how: "exits 2 after writing it", repset: repsetExiting(2) },
      { how: "exits 1 with a report holding no failed case", repset: repsetExitingOne(false) },
      {
        how: "exits 1 with a failed case but no result for another listed case",
        repset: repsetReportingOne(["node"], ["kiwi@node:failed"]),
      },
      {
        how: "exits 1 with a failed case but no result for a listed case on one of its runtimes",
        repset: repsetReportingOne(["node", "bun"], ["banana@node:failed"]),
      },
      {
        how: "exits 1 with a report cut off mid-write",
        repset: (args: readonly string[]): RepsetRun => {
          writeFileSync(args[args.indexOf("-o") + 1] ?? "", '{"schema":1,"results":[');
          return { status: 1, stdout: "", stderr: "" };
        },
      },
    ])("sets aside a run that $how, keeping none of its files in the set", async ({ repset }) => {
      const args = seriesArgs("--runs", "1");
      const out = args[args.indexOf("--out") + 1] ?? "";

      const series = await seriesStreams(args, repset);

      expect({
        status: series.status,
        files: runFilesIn(out),
        setAside: setAsideIn(out),
      }).toStrictEqual({ status: 2, files: [], setAside: true });
    });

    it("does not pass --keep-going to repset", async () => {
      const runs: (readonly string[])[] = [];

      await seriesStreams(seriesArgs("--runs", "3", "--keep-going"), failingAroundSecond(runs));

      expect(runs.some((args) => args.includes("--keep-going"))).toBe(false);
    });

    it("lists the cases once, with the bench file and repset's options but no report", async () => {
      const listings: (readonly string[])[] = [];
      const args = seriesArgs("--runs", "3", "--keep-going", "--filter", "^banana");

      await seriesStreams(args, failingAroundSecond([], listings));

      expect(listings).toStrictEqual([
        ["banana.bench.ts", "--node-import", "tsx", "--filter", "^banana", "--list"],
      ]);
    });
  });

  describe("when listing the cases of a run that exited 1 with a failed case fails", () => {
    it("returns 2 naming the error, with the run set aside", async () => {
      const args = seriesArgs("--runs", "1");
      const out = args[args.indexOf("--out") + 1] ?? "";
      const listingFails = (runArgs: readonly string[]): RepsetRun =>
        runArgs.includes("--list")
          ? { status: 2, stdout: "", stderr: "banana.bench.ts: no such file\n" }
          : repsetExitingOne(true)(runArgs);

      const series = await seriesStreams(args, listingFails);

      expect({
        status: series.status,
        named: series.stderr.some((text) => text.includes("banana.bench.ts: no such file")),
        files: runFilesIn(out),
        setAside: setAsideIn(out),
      }).toStrictEqual({ status: 2, named: true, files: [], setAside: true });
    });
  });
});

describe("startWorkers", () => {
  describe("when a worker cannot start", () => {
    it("rejects naming the worker and the spawn error, with that error as the cause", async () => {
      const spawned: ChildProcess[] = [];

      const rejection = await startWithSecondMissing(spawned).catch((error: unknown) => error);

      expect(rejection).toMatchObject({ cause: { code: "ENOENT" } });
      if (!(rejection instanceof Error) || !(rejection.cause instanceof Error)) {
        throw new TypeError("expected an Error caused by an Error");
      }
      expect(rejection.message).toMatch(wordsInOrder(2, 3, rejection.cause.message));
    });

    it("stops the workers already started before rejecting", async () => {
      const spawned: ChildProcess[] = [];

      await startWithSecondMissing(spawned).catch(() => undefined);

      expect({
        spawned: spawned.length,
        alive: spawned.filter((child) => child.pid !== undefined && isAlive(child.pid)).length,
      }).toStrictEqual({ spawned: 2, alive: 0 });
    });
  });
});
