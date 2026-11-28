import { join } from "node:path";

import { benchName } from "../../../scripts/check-timing-accuracy/bodies.js";
import type {
  ChildRun,
  Dependencies,
  Environment,
  RepsetSample,
} from "../../../scripts/diagnose-bun-gap.js";
import { CPU_FILE_VAR } from "../../../scripts/diagnose-bun-gap/cpu-record.js";
import { ROOT } from "../../helpers/fixture-path.js";

export const OUT = "out.jsonl";
export const BENCH_FILE = join(
  ROOT,
  "scripts",
  "check-timing-accuracy",
  "timing-accuracy.bench.ts",
);

/** The cases the bench file lists: one per body, plus one no body matches. */
export const LISTED_CASES = [
  { id: "first", name: benchName("each"), contender: null, setupPerCall: false },
  { id: "decoy", name: "banana", contender: null, setupPerCall: false },
  { id: "second", name: benchName("inlined"), contender: null, setupPerCall: false },
];

/** How a spawn sets up the child: its descriptors and environment. */
export type SpawnOptions = Parameters<Dependencies["spawn"]>[2];

/** A run of a baseline case through repset's child: an ok result on descriptor 3 and its median on stdout. */
export const ONCE_RUN: ChildRun = {
  status: 0,
  stdout: `${JSON.stringify({ median: 1100 })}\n`,
  result: `${JSON.stringify({ status: "ok" })}\n`,
};

/** A run of repset's child that wrote `result` on descriptor 3. */
export function directRun(result: unknown): ChildRun {
  return { status: 0, stdout: "", result: `${JSON.stringify(result)}\n` };
}

/** A measuring child's result whose timing has `median` and `sampleCount`. */
export function measuredResult(median: number | null, sampleCount: number): unknown {
  return {
    status: "ok",
    time: {
      stats: { min: 1, p25: 2, median, p75: 4, p99: 5, max: 6, mean: 3, sampleCount },
      sampling: {
        timerResolutionNs: 1,
        callsPerSample: 1,
        callsPerSampleFixed: true,
        warmupSampleCount: 0,
        timingAttemptCount: 1,
        timingMs: 1000,
      },
      checks: { ratioToEmptyBody: 3 },
      gc: null,
      rawSamples: null,
    },
    memory: null,
  };
}

/** The result a child writes when the case's `fn` throws. */
export const FAILED_RESULT = {
  status: "failed",
  error: { phase: "fn", message: "plum", stack: null, teardownError: null },
};

/** The request a spawn hands repset's child, or `undefined` for any other spawn. */
export function directRequest(args: readonly string[]): Record<string, unknown> | undefined {
  if (!args.some((arg) => /dist[/\\]child\.js$/u.test(arg))) return undefined;
  const request: unknown = JSON.parse(args.at(-1) ?? "");
  if (typeof request !== "object" || request === null) throw new TypeError("not a request");
  return { ...request };
}

export const COMMIT = "0123456789abcdef";
export const TIME = new Date("2026-01-02T03:04:05.000Z");

/** What the variant child prints for every run. */
export const VARIANT_PRINT = {
  median: 900,
  firstHalfMedian: 880,
  secondHalfMedian: 920,
  p75: 950,
  p99: 1200,
  sampleCount: 37,
  cpuStart: 2,
  cpuEnd: 3,
  threadCpus: [3, 2],
};

/** What the baseline child prints for every run. */
export const BASELINE_PRINT = { median: 1000, cpuStart: 1, cpuEnd: 0, threadCpus: [0, 1] };

/** The CPU record a bench file case appends for every process that runs it. */
export const CASE_CPUS = { cpuStart: 6, cpuEnd: 7, threadCpus: [7, 5] };

/** The reading fields a side that reports only its median and sample count leaves null. */
export const UNREPORTED = {
  firstHalfMedian: null,
  secondHalfMedian: null,
  p75: null,
  p99: null,
  cpuStart: null,
  cpuEnd: null,
  threadCpus: null,
};

/** An environment on a Linux runner with every file and variable present. */
export const ENVIRONMENT: Environment = {
  bun: { executable: "/opt/bun/bin/bun", version: "1.3.0" },
  variables: { GITHUB_RUN_ID: "555", GITHUB_RUN_ATTEMPT: "2" },
  pid: 4242,
  cpuCount: 4,
  kernel: "6.8.0-azure",
  nodeVersion: "24.1.0",
  now: () => TIME,
  drawSeed: () => 77,
};

/** The CPUs the driver may run on when it starts, as `taskset -cp <pid>` lists them. */
export const STARTING_AFFINITY = "0-3";

/** How `taskset` answers `args`: a query lists the starting affinity, a change prints nothing. */
function tasksetAnswer(args: readonly string[]): ChildRun {
  if (args.length === 2) {
    return {
      status: 0,
      stdout: `pid ${args[1]}'s current affinity list: ${STARTING_AFFINITY}\n`,
    };
  }
  return { status: 0, stdout: "" };
}

export const FILES: Readonly<Record<string, string>> = {
  "/proc/cpuinfo": "processor\t: 0\nmodel name\t: Fake CPU 9000\nflags\t: sse\n",
  "/sys/class/dmi/id/sys_vendor": "Microsoft Corporation\n",
  "/sys/class/dmi/id/product_name": "Virtual Machine\n",
};

export interface Spawn {
  command: string;
  args: readonly string[];
}

export interface Harness {
  readonly dependencies: Dependencies;
  readonly spawned: Spawn[];
  /** Every line appended to `OUT`, parsed. */
  readonly records: () => Record<string, unknown>[];
  /** Every temporary directory created, in order. */
  readonly created: string[];
  readonly removed: string[];
}

export interface HarnessOptions {
  readonly environment?: Partial<Environment>;
  readonly files?: Readonly<Record<string, string>>;
  readonly repset?: (body: string, call: number) => RepsetSample;
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options?: SpawnOptions,
  ) => ChildRun | undefined;
  /** What the `run`-th process told to record its CPUs appends to its CPU file, if anything. */
  readonly caseCpus?: (run: number) => string | undefined;
}

/** How a healthy repset child answers `request`, by its mode. */
export function directAnswer(request: Record<string, unknown>): ChildRun {
  if (request["mode"] === "list") return directRun({ status: "ok", cases: LISTED_CASES });
  if (request["mode"] === "once") return ONCE_RUN;
  return directRun(measuredResult(950, 70));
}

/** How a healthy process answers `command` with `args`; `request` is its repset child request, if any. */
function healthyAnswer(
  command: string,
  args: readonly string[],
  request: Record<string, unknown> | undefined,
): ChildRun {
  if (command === "git") return { status: 0, stdout: `${COMMIT}\n` };
  if (command === "taskset") return tasksetAnswer(args);
  if (request !== undefined) return directAnswer(request);
  if (isBaselineChild(args)) return { status: 0, stdout: `${JSON.stringify(BASELINE_PRINT)}\n` };
  return { status: 0, stdout: `${JSON.stringify(VARIANT_PRINT)}\n` };
}

/** Builds fake dependencies that answer every child as a healthy one does, unless `spawn` overrides it. */
export function harness(options: HarnessOptions = {}): Harness {
  const spawned: Spawn[] = [];
  const appended: string[] = [];
  const created: string[] = [];
  const removed: string[] = [];
  const repsetCalls = new Map<string, number>();
  const files = options.files ?? FILES;
  const written = new Map<string, string>();
  let caseRuns = 0;
  const runCase = (cpuFile: string | undefined): void => {
    if (cpuFile === undefined || cpuFile === "") return;
    const text = (options.caseCpus ?? (() => `${JSON.stringify(CASE_CPUS)}\n`))(caseRuns);
    caseRuns += 1;
    if (text !== undefined) written.set(cpuFile, (written.get(cpuFile) ?? "") + text);
  };
  const dependencies: Dependencies = {
    readers: {
      repset: (body, cpuFile) => {
        const call = repsetCalls.get(body) ?? 0;
        repsetCalls.set(body, call + 1);
        runCase(cpuFile);
        return options.repset?.(body, call) ?? { median: 1000, sampleCount: 37 };
      },
      file: (path) => written.get(path) ?? files[path],
    },
    spawn: (command, args, spawnOptions) => {
      spawned.push({ command, args });
      const request = directRequest(args);
      if (request !== undefined && request["mode"] !== "list") {
        runCase(spawnOptions?.env?.[CPU_FILE_VAR]);
      }
      return options.spawn?.(command, args, spawnOptions) ?? healthyAnswer(command, args, request);
    },
    append: (path, text) => {
      if (path === OUT) appended.push(text);
    },
    temporaryDirectory: () => {
      const directory = `/scratch/cpu-${created.length}`;
      created.push(directory);
      return directory;
    },
    remove: (path) => {
      removed.push(path);
      for (const file of written.keys()) {
        if (file === path || file.startsWith(`${path}/`)) written.delete(file);
      }
    },
    environment: { ...ENVIRONMENT, ...options.environment },
  };
  return {
    dependencies,
    spawned,
    created,
    removed,
    records: () =>
      appended
        .join("")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line)),
  };
}

/** Whether a spawn's arguments start the baseline child script. */
export function isBaselineChild(args: readonly string[]): boolean {
  return args.some((arg) => arg.endsWith("baseline-child.ts"));
}

/** Repset readings whose first, unrecorded one per body fixes the sample count: 37 or 41. */
export function firstReadings(body: string, call: number): RepsetSample {
  if (call > 0) return { median: 1000, sampleCount: 99 };
  return { median: 1000, sampleCount: body === "each" ? 37 : 41 };
}

/** The records of kind `reading`, in file order. */
export function readings(records: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  return records.filter((record) => record["kind"] === "reading");
}

/** The first record of kind `header`, or `undefined` when none was written. */
export function header(
  records: readonly Record<string, unknown>[],
): Record<string, unknown> | undefined {
  return records.find((record) => record["kind"] === "header");
}
