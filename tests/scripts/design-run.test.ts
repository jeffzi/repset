import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { runSeries, startWorkers, waitForQuiet } from "../../scripts/design/contests/run.js";
import type { RepsetRun, Workers } from "../../scripts/design/contests/run.js";
import { ROOT } from "../helpers/fixture-path.js";
import { reportAt } from "../helpers/report-file.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const RUN_SCRIPT = "scripts/design/contests/run.ts";

const QUICK = ["--min-time", "1", "--min-sample-count", "1"];

/** A bench file of the built package whose one case fails unless `DESIGN_RUN_FRUIT` is `kiwi`. */
const BENCH_NEEDING_KIWI = `import { bench } from ${JSON.stringify(pathToFileURL(join(ROOT, "dist", "index.js")).href)};

bench("banana", () => {
  if (process.env["DESIGN_RUN_FRUIT"] !== "kiwi") throw new Error("no kiwi");
});
`;

/** Printers for a series whose output the test does not read. */
const DISCARD_OUTPUT = { print: () => undefined, printError: () => undefined };

/** A repset run that writes `{}` to the report path after `-o` and exits with `status`. */
function repsetExiting(status: number): (args: readonly string[]) => RepsetRun {
  return (args) => {
    const flag = args.indexOf("-o");
    const report = flag === -1 ? undefined : args[flag + 1];
    if (report === undefined) throw new Error(`no report path after -o in ${args.join(" ")}`);
    writeFileSync(report, "{}");
    return { status, output: "" };
  };
}

/** Runs a series of `args` with `runRepset`, returning its status and the texts it printed to each stream. */
async function seriesStreams(
  args: readonly string[],
  runRepset: (args: readonly string[]) => RepsetRun,
): Promise<{ status: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const status = await runSeries(args, {
    runRepset,
    startWorkers,
    print: (text) => {
      stdout.push(text);
    },
    printError: (text) => {
      stderr.push(text);
    },
  });
  return { status, stdout, stderr };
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
  const missing = join(temporaryDir("design-run-"), "banana");
  return startWorkers(3, (command, args, options) => {
    const child = spawn(spawned.length === 1 ? missing : command, args, options);
    spawned.push(child);
    return child;
  });
}

describe("runSeries", () => {
  it("writes each run's report and header under the bench name, numbered from 01", async () => {
    const out = temporaryDir("design-run-");

    await runSeries(["contests/banana.bench.ts", "--out", out, "--runs", "3"], {
      runRepset: repsetExiting(0),
      startWorkers,
      ...DISCARD_OUTPUT,
    });

    expect(readdirSync(out).toSorted()).toStrictEqual([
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
      const series = await seriesStreams(
        ["banana.bench.ts", "--out", temporaryDir("design-run-")],
        repsetExiting(0),
      );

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

      const series = await seriesStreams(
        ["banana.bench.ts", "--out", temporaryDir("design-run-")],
        () => {
          throw new Error("kiwi");
        },
      );

      expect(mentionedOn(series, thrown)).toStrictEqual({ stderr: true, stdout: false });
    });
  });

  describe("when a repset run exits with a failing status", () => {
    it("prints the failed-run line naming that status to stderr, not stdout", async () => {
      const failed = wordsInOrder(7);

      const series = await seriesStreams(
        ["banana.bench.ts", "--out", temporaryDir("design-run-")],
        repsetExiting(7),
      );

      expect(mentionedOn(series, failed)).toStrictEqual({ stderr: true, stdout: false });
    });
  });

  describe("when a count is above the largest safe integer", () => {
    it("returns 2 without a run", async () => {
      const runs: (readonly string[])[] = [];

      const { status } = await seriesStreams(
        ["banana.bench.ts", "--out", temporaryDir("design-run-"), "--runs", "9007199254740992"],
        (args) => {
          runs.push(args);
          throw new Error("banana");
        },
      );

      expect({ status, runs: runs.length }).toStrictEqual({ status: 2, runs: 0 });
    });
  });

  describe("when the load is 0", () => {
    it("runs the series", async () => {
      const series = await seriesStreams(
        ["banana.bench.ts", "--out", temporaryDir("design-run-"), "--load", "0"],
        repsetExiting(0),
      );

      expect({ status: series.status, stderr: series.stderr }).toStrictEqual({
        status: 0,
        stderr: [],
      });
    });
  });

  describe.each([
    { problem: "the run count is 0", runs: ["--runs", "0"] },
    { problem: "--runs has no value", runs: ["--runs"] },
  ])("when $problem", ({ runs }) => {
    it("returns 2 with a usage error naming --runs", async () => {
      const series = await seriesStreams(
        ["banana.bench.ts", "--out", temporaryDir("design-run-"), ...runs],
        repsetExiting(0),
      );

      expect({
        status: series.status,
        stdout: series.stdout,
        named: series.stderr.some((text) => /^run\.ts: .*--runs\b.*\nusage: /su.test(text)),
      }).toStrictEqual({ status: 2, stdout: [], named: true });
    });
  });

  describe("when REPSET_CALLS_PER_SAMPLE is set", () => {
    it(
      "runs each repset child in the inherited environment without that variable",
      { timeout: SPAWN_TIMEOUT_MS },
      () => {
        const out = temporaryDir("design-run-");
        const bench = join(temporaryDir("design-run-"), "banana.bench.ts");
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

  describe("when a run fails under load", () => {
    it("returns 2 with every busy worker stopped", async () => {
      const processIds: number[] = [];
      const recordingWorkers = async (count: number): Promise<Workers> => {
        const workers = await startWorkers(count);
        processIds.push(...workers.processIds);
        return workers;
      };

      const status = await runSeries(
        ["banana.bench.ts", "--out", temporaryDir("design-run-"), "--load", "2"],
        {
          runRepset: repsetExiting(1),
          startWorkers: recordingWorkers,
          ...DISCARD_OUTPUT,
        },
      );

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

/** A clock reading `loads` in turn, the last one forever, each sleep moving it on by its length. */
function fakeClock(loads: readonly number[]) {
  let now = 0;
  let reads = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      load: () => loads[Math.min(reads++, loads.length - 1)] ?? 0,
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
        await Promise.resolve();
      },
    },
  };
}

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
