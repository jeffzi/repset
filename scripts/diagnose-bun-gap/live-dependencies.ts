/**
 * The Bun gap diagnosis's live dependencies: the real repset reader, spawner, file reader,
 * appender, temporary directory maker and remover, and the machine the driver runs on.
 */
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, release, tmpdir } from "node:os";
import { join } from "node:path";

import { findRuntime } from "../../src/children.js";
import { DEFAULT_TIMEOUT } from "../../src/options.js";
import { RESULT_FD } from "../../src/result-fd.js";
import { readRepsetRun } from "../check-timing-accuracy.js";
import { type BodyName, benchName } from "../check-timing-accuracy/bodies.js";
import type { ChildRun, Dependencies, RepsetSample, SpawnOptions } from "../diagnose-bun-gap.js";
import { CPU_FILE_VAR } from "./cpu-record.js";

const BENCH_FILE = join("scripts", "check-timing-accuracy", "timing-accuracy.bench.ts");

/**
 * Runs `run` with `DIAGNOSE_CPU_FILE` set to `cpuFile` in this process's environment, then puts
 * back the value it held. `readRepsetRun` builds the repset command's environment from this
 * process's own, and the command's child inherits it from there.
 *
 * @param cpuFile - The file the bench file's case appends its CPU record to; when `undefined`,
 *   the environment is left as it is.
 * @param run - What to run with the variable set.
 * @returns What `run` returns.
 * @throws Whatever `run` throws, after the variable is put back.
 */
export function withCpuFile<T>(cpuFile: string | undefined, run: () => T): T {
  if (cpuFile === undefined) return run();
  const previous = process.env[CPU_FILE_VAR];
  process.env[CPU_FILE_VAR] = cpuFile;
  try {
    return run();
  } finally {
    if (previous === undefined) {
      Reflect.deleteProperty(process.env, CPU_FILE_VAR);
    } else {
      process.env[CPU_FILE_VAR] = previous;
    }
  }
}

/**
 * Runs repset once on Bun on `body`, with its count fixed at one call per sample.
 *
 * @param body - The body to time.
 * @param cpuFile - The file the bench file's case appends its CPU record to, if any.
 * @returns The run's median and sample count.
 * @throws Error naming the body when the run fails or its count is not fixed at 1.
 */
function readRepsetOnBun(body: BodyName, cpuFile?: string): RepsetSample {
  const name = `repset ${body}`;
  return withCpuFile(cpuFile, () =>
    readRepsetRun(
      name,
      [BENCH_FILE, "--runtime", "bun", "--filter", `^${benchName(body)}$`],
      (_result, sampling) => {
        if (!sampling.callsPerSampleFixed || sampling.callsPerSample !== 1) {
          const reported = `${String(sampling.callsPerSample)} ${sampling.callsPerSampleFixed ? "fixed" : "calibrated"}`;
          throw new Error(`${name}: expected a count fixed at 1, the process reports ${reported}`);
        }
      },
      1,
    ),
  );
}

function spawnText(command: string, args: readonly string[], options?: SpawnOptions): ChildRun {
  const withResult = options?.result === true;
  const run = spawnSync(command, args, {
    encoding: "utf8",
    env: options?.env,
    stdio: withResult ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "inherit"],
  });
  return {
    error: run.error,
    status: run.status,
    signal: run.signal,
    stdout: run.stdout,
    result: withResult ? (run.output[RESULT_FD] ?? "") : undefined,
    stderr: withResult ? run.stderr : undefined,
  };
}

function readOptionalFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Finds Bun and gathers the live dependencies the driver runs with.
 *
 * @returns The real readers, spawner, appender, temporary directory maker and remover, and this
 *   process's machine and environment.
 * @throws The `ConfigError` `findRuntime` throws when Bun is not on `PATH` or its version probe
 *   fails or runs past the default timeout.
 */
export async function liveDependencies(): Promise<Dependencies> {
  const bun = await findRuntime("bun", { timeout: DEFAULT_TIMEOUT });
  return {
    readers: { repset: readRepsetOnBun, file: readOptionalFile },
    spawn: spawnText,
    append: (path, text) => {
      appendFileSync(path, text);
    },
    temporaryDirectory: () => mkdtempSync(join(tmpdir(), "diagnose-bun-gap-")),
    remove: (path) => {
      rmSync(path, { recursive: true, force: true });
    },
    environment: {
      bun: { executable: bun.executable, version: bun.version },
      variables: process.env,
      pid: process.pid,
      cpuCount: availableParallelism(),
      kernel: release(),
      nodeVersion: process.versions.node,
      now: () => new Date(),
      // randomInt takes a range under 2 ** 48, so every seed it draws is a safe integer.
      drawSeed: () => randomInt(2 ** 48 - 1),
    },
  };
}
