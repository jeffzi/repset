import { readdirSync, writeFileSync } from "node:fs";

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

  describe("when a run fails under load", () => {
    it("returns 2 with every busy worker stopped", async () => {
      const processIds: number[] = [];
      const recordingWorkers = (count: number): Workers => {
        const workers = startWorkers(count);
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
