import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ROOT } from "../../helpers/fixture-path.js";
import { SPAWN_TIMEOUT_MS } from "../../helpers/spawn-limits.js";

const BASELINE_CHILD = join(ROOT, "scripts", "diagnose-bun-gap", "baseline-child.ts");
const CHILD_ARGS = ["--import", "tsx", "--expose-gc", BASELINE_CHILD, "each", "1", "2"];
const HAS_PROC = existsSync("/proc/self/stat");
const HAS_TASKSET = HAS_PROC && existsSync("/usr/bin/taskset");

/** The CPU fields of the line the baseline child prints. */
interface PrintedCpus {
  readonly cpuStart: number | null;
  readonly cpuEnd: number | null;
  readonly threadCpus: readonly number[] | null;
}

/** The highest CPU this process may run on, from `/proc/self/status`'s `Cpus_allowed_list`. */
function highestAllowedCpu(): number {
  const status = readFileSync("/proc/self/status", "utf8");
  const list = /^Cpus_allowed_list:\s*(\S+)$/mu.exec(status)?.[1] ?? "0";
  return Math.max(...list.split(/[,-]/u).map(Number));
}

/** Runs the baseline child under `command` and parses the JSON line it prints. */
function runChild(command: string, args: readonly string[]): unknown {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.status !== 0) {
    throw new Error(`baseline child exited ${String(result.status)}: ${result.stderr}`);
  }
  return JSON.parse(result.stdout);
}

describe("baseline-child", () => {
  // CPU 0 would pass with a reader that picks a nearby `stat` field, most of which are 0.
  const pinned = HAS_TASKSET ? highestAllowedCpu() : 0;

  it.runIf(HAS_TASKSET && pinned > 0)(
    "prints the CPU it is pinned to as cpuStart, cpuEnd and every thread's CPU",
    () => {
      const printed = runChild("taskset", ["-c", String(pinned), process.execPath, ...CHILD_ARGS]);

      const { cpuStart, cpuEnd, threadCpus } = printed as PrintedCpus;
      expect({ cpuStart, cpuEnd, threadCpus: [...new Set(threadCpus ?? [])] }).toStrictEqual({
        cpuStart: pinned,
        cpuEnd: pinned,
        threadCpus: [pinned],
      });
    },
    SPAWN_TIMEOUT_MS,
  );

  it.runIf(!HAS_PROC)(
    "prints null CPUs where /proc does not exist",
    () => {
      const printed = runChild(process.execPath, CHILD_ARGS);

      expect(printed).toMatchObject({ cpuStart: null, cpuEnd: null, threadCpus: null });
    },
    SPAWN_TIMEOUT_MS,
  );
});
