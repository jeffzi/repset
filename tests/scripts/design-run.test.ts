import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runSeries, startWorkers } from "../../scripts/design/contests/run.js";
import type { RepsetRun, Workers } from "../../scripts/design/contests/run.js";
import { temporaryDir } from "../helpers/temporary-dir.js";

/** A repset run that writes `{}` to the report path after `-o` and exits with `status`. */
function repsetExiting(status: number): (args: readonly string[]) => RepsetRun {
  return (args) => {
    const report = args[args.indexOf("-o") + 1];
    if (report !== undefined) writeFileSync(report, "{}");
    return { status, output: "" };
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

/** Starts two workers whose second spawns a missing executable, recording every child spawned. */
async function startWithSecondMissing(spawned: ChildProcess[]): Promise<Workers> {
  const missing = join(temporaryDir("design-run-"), "banana");
  return startWorkers(2, (command, args, options) => {
    const child = spawn(spawned.length === 0 ? command : missing, args, options);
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
      print: () => undefined,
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

  it("returns 2 without a run when a count is above the largest safe integer", async () => {
    const runs: (readonly string[])[] = [];

    const status = await runSeries(
      ["banana.bench.ts", "--out", temporaryDir("design-run-"), "--runs", "9007199254740992"],
      {
        runRepset: (args) => {
          runs.push(args);
          throw new Error("banana");
        },
        startWorkers,
        print: () => undefined,
      },
    );

    expect({ status, runs: runs.length }).toStrictEqual({ status: 2, runs: 0 });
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
        { runRepset: repsetExiting(1), startWorkers: recordingWorkers, print: () => undefined },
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
    it("rejects naming the worker, with the spawn error as the cause", async () => {
      const spawned: ChildProcess[] = [];

      const started = startWithSecondMissing(spawned);

      await expect(started).rejects.toMatchObject({
        message: expect.stringContaining("busy worker 2 of 2 cannot start: spawn"),
        cause: { code: "ENOENT" },
      });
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
