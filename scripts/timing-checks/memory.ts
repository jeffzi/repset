/**
 * The memory timing check: for each body of `memory.bench.ts`, on Node and on Chromium, it pairs
 * one run of the built repset command with `--measure time` with one run with
 * `--measure time,memory,retained`, back to back, and judges the pairs with
 * `verdict.ts`: timing alone is the verdict's baseline side, timing with memory
 * measured its repset side. Memory measured means the whole memory pass, its pairs and its retained
 * readings, since both run after timing in the child that timed the case.
 *
 *   node --import tsx scripts/timing-checks/memory.ts [<milestone>]
 *
 * With a milestone, the Chromium runs use the build repset lists for it (`chromium@<milestone>`,
 * installed with `task browser -- <milestone>`); without one, Playwright's build (`chromium`).
 *
 * Run it from the repository root, as the Taskfile does: every path it hands a child is relative to
 * the current directory. It reads `dist/`, so build first. Nothing in it runs two children at once:
 * the check is a measurement, and a second process would move both readings. Every run lets warmup
 * calibrate its count.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";

import { HEAP_READING_RUNTIMES, type HeapReadingRuntime } from "../../src/measure/runtime.js";
import type { MeasuredResult } from "../../src/report.js";
import { PAIRS } from "./accuracy.js";
import { MEMORY_BODY_NAMES, type MemoryBodyName, memoryBenchName } from "./memory-bodies.js";
import { readRepsetRun, type RepsetReading } from "./repset-run.js";
import { roundLines, scenarioLine, type SideLabels } from "./round-lines.js";
import { judgeScenario, type Pairs } from "./verdict.js";

/** A runtime the check reads every body on; the real readers pick which Chromium build. */
export type MemoryRuntime = HeapReadingRuntime;

/** The two sides of a pair: each takes one reading of a body on a runtime. */
export interface Readers {
  /** Reads the body with `--measure time`. */
  readonly alone: (body: MemoryBodyName, runtime: MemoryRuntime) => RepsetReading;
  /** Reads the body with `--measure time,memory,retained`. */
  readonly withMemory: (body: MemoryBodyName, runtime: MemoryRuntime) => RepsetReading;
}

/** One cell of the body-by-runtime grid `runCheck` judges separately. */
interface Scenario {
  readonly body: MemoryBodyName;
  readonly runtime: MemoryRuntime;
}

type Side = keyof Readers;

type Pair = Readonly<Record<Side, RepsetReading>>;

const BENCH_FILE = join("scripts", "timing-checks", "memory.bench.ts");

const MEASURE: Readonly<Record<Side, string>> = {
  alone: "time",
  withMemory: "time,memory,retained",
};

const SIDES: SideLabels = { baseline: MEASURE.alone, repset: MEASURE.withMemory };

// ---------------------------------------------------------------------------
// Reading repset
// ---------------------------------------------------------------------------

/**
 * The Chromium runtime entry the check's arguments name.
 *
 * @param args - The arguments after the script's path: at most one Chromium milestone.
 * @returns `chromium@<milestone>` given a milestone, `chromium` (Playwright's build) given none.
 * @throws TypeError naming the arguments after the milestone, or an option, when `args` holds any.
 */
export function chromiumRuntime(args: readonly string[]): string {
  const { positionals } = parseArgs({ args: [...args], options: {}, allowPositionals: true });
  const [milestone, ...extra] = positionals;
  if (extra.length > 0) {
    throw new TypeError(
      `Unexpected argument '${extra.join(" ")}': the check takes at most one Chromium milestone`,
    );
  }
  return milestone === undefined ? "chromium" : `chromium@${milestone}`;
}

/**
 * Runs the repset command once on `body` on `runtime`, measuring what `side` measures.
 *
 * @param body - The body to read.
 * @param runtimeEntry - The runtime entry to run on: `node`, `chromium` or
 *   `chromium@<milestone>`.
 * @param side - Whether the run measures time alone or time and memory.
 * @returns The reading of the body's one result.
 * @throws Error naming the body, the runtime and the side when the command cannot start, its run
 *   cannot be trusted, or a run with memory measured holds no memory or no retained reading.
 * @throws The filesystem error from creating or removing the run's temporary directory.
 */
function readRun(body: MemoryBodyName, runtimeEntry: string, side: Side): RepsetReading {
  const name = `${body} on ${runtimeEntry} (--measure ${MEASURE[side]})`;
  return readRepsetRun(
    name,
    [
      BENCH_FILE,
      "--runtime",
      runtimeEntry,
      "--filter",
      `^${memoryBenchName(body)}$`,
      "--measure",
      MEASURE[side],
    ],
    (result) => {
      if (side === "withMemory") requireHeapReadings(name, result);
    },
  );
}

/**
 * Refuses a result measured with memory that lacks its memory or its retained reading.
 *
 * @param name - The run's name, which the error starts with.
 * @param result - The run's one result.
 * @throws Error naming `name` and each reading `result` lacks.
 */
export function requireHeapReadings(name: string, result: MeasuredResult): void {
  const missing = (["memory", "retained"] as const).filter((block) => result[block] === null);
  if (missing.length > 0) {
    throw new Error(`${name}: repset's report holds no ${missing.join(" and no ")} reading`);
  }
}

// ---------------------------------------------------------------------------
// Rounds
// ---------------------------------------------------------------------------

/**
 * Reads one pair of `scenario`, the side `aloneFirst` names first.
 *
 * @param scenario - The body to read and its runtime.
 * @param readers - The two sides' readers.
 * @param aloneFirst - Whether timing alone runs before timing with memory.
 * @returns Both sides' readings.
 * @throws Whatever a reader throws.
 */
function readPair({ body, runtime }: Scenario, readers: Readers, aloneFirst: boolean): Pair {
  if (aloneFirst) {
    const alone = readers.alone(body, runtime);
    return { alone, withMemory: readers.withMemory(body, runtime) };
  }
  const withMemory = readers.withMemory(body, runtime);
  return { alone: readers.alone(body, runtime), withMemory };
}

/**
 * Takes one round of a scenario: {@link PAIRS} pairs, back to back, the first timing alone first
 * and the order flipping each pair.
 *
 * A pair's per-call resolution is the coarser timer resolution of its two readings divided by
 * their fewer calls per sample, so a tie on either side stays a tie.
 *
 * @param scenario - The body to read and its runtime.
 * @param readers - The two sides' readers.
 * @returns The round's pairs: timing alone as the baseline side, timing with memory as the repset
 *   side.
 * @throws Whatever a reader throws.
 */
function takeRound(scenario: Scenario, readers: Readers): Pairs {
  const baseline: number[] = [];
  const repset: number[] = [];
  const perCallResolutions: number[] = [];
  for (let pair = 0; pair < PAIRS; pair += 1) {
    const { alone, withMemory } = readPair(scenario, readers, pair % 2 === 0);
    baseline.push(alone.median);
    repset.push(withMemory.median);
    perCallResolutions.push(
      Math.max(alone.timerResolutionNs, withMemory.timerResolutionNs) /
        Math.min(alone.callsPerSample, withMemory.callsPerSample),
    );
  }
  return { baseline, repset, perCallResolutions };
}

// ---------------------------------------------------------------------------
// Running the check
// ---------------------------------------------------------------------------

/**
 * Runs the memory timing check over every body on each runtime, one reading at a time, printing
 * each body's runtime once judged.
 *
 * Each body on each runtime prints, for each round it takes, the round's summary line and one line
 * per pair with both medians at full precision, then its pass or FAIL line, each naming the body
 * and the runtime.
 *
 * @param readers - The two sides' readers; the real ones run `dist/cli.js`.
 * @param print - Where each body's lines go.
 * @returns 1 when any body's timing with memory measured differs from its timing alone in both
 *   rounds, in the same direction, on either runtime, 0 otherwise.
 * @throws Error naming the body, the runtime and the side when a reading cannot be trusted; the
 *   real reader's filesystem errors from creating or removing its temporary directory, which name
 *   no body; whatever a caller-supplied reader throws; and whatever `print` throws.
 * @throws RangeError when a round's arrays are empty or differ in length.
 */
export function runCheck(readers: Readers, print: (text: string) => void = console.log): 0 | 1 {
  let failed = false;
  for (const body of MEMORY_BODY_NAMES) {
    for (const runtime of HEAP_READING_RUNTIMES) {
      const scenario: Scenario = { body, runtime };
      const name = `${body} on ${runtime}`;
      const verdict = judgeScenario(takeRound(scenario, readers), () =>
        takeRound(scenario, readers),
      );
      const lines = roundLines(name, verdict.rounds, SIDES);
      lines.push(scenarioLine(name, verdict.passed ? "pass" : "FAIL"));
      failed ||= !verdict.passed;
      print(lines.join("\n"));
    }
  }
  return failed ? 1 : 0;
}

if (import.meta.main) {
  const runtimeEntries: Readonly<Record<MemoryRuntime, string>> = {
    node: "node",
    chromium: chromiumRuntime(process.argv.slice(2)),
  };
  process.exitCode = runCheck({
    alone: (body, runtime) => readRun(body, runtimeEntries[runtime], "alone"),
    withMemory: (body, runtime) => readRun(body, runtimeEntries[runtime], "withMemory"),
  });
}
