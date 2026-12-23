import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { Case } from "../../dist/measure/measure.js";
import {
  collectionReading,
  emptyReading,
  firstSampleReadNoChange,
  loopWarmupReading,
  orderReading,
  perCallWarmupReading,
} from "../../scripts/design/timing/timing-loop-variants-child.js";
import {
  runBuiltProcess,
  runTimingLoopVariants,
  type VariantProcess,
} from "../../scripts/design/timing/timing-loop-variants.js";
import { property } from "../../src/utils.js";
import { cellAt, tableOf } from "../contest-scripts.js";
import { builtProject } from "../design-series.js";
import { loggingCollector } from "../garbage-collector.js";
import {
  type Behavior as BehaviorOf,
  errorNames,
  filesUnder,
  keptLineOf,
  keptLinesIn,
  loadedRun,
  type Machine,
  processAt,
  processesOf,
  processRun,
  QUIET,
  thirdThrows,
  writingEnd,
  builtReading,
  rewriteFirstKeptLine,
} from "../round-series.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const REPSET = "repset";

const DIR_PREFIX = "design-timing-loop-variants-";

/** The processes one round of `collection` runs on Node: two bodies, two variants. */
const COLLECTION_PROCESSES = 4;

const COLLECTION_ROUNDS = ["--measure", "collection", "--rounds", "2"];

/** The reading a process writes when its run timed: repset's lower, both moving with the round. */
function readingOf(process: VariantProcess) {
  return { reading: (process.variant === REPSET ? 100 : 120) + process.round };
}

type Behavior = BehaviorOf<VariantProcess>;

const MEASURED: Behavior = (process) => ({ status: 0, written: readingOf(process) });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS = thirdThrows(MEASURED);

/** Runs the script with `args` on a fake runner and `machine`, returning its status, its printed lines and errors, and the processes it ran. */
function variantsRun(
  args: readonly string[],
  { behavior = MEASURED, machine = {} }: { behavior?: Behavior; machine?: Machine } = {},
) {
  return processRun(machine, writingEnd(behavior), (input) => runTimingLoopVariants(args, input));
}

/** Runs two collection rounds into a fresh --out, then `extra`, on a machine whose rounds end at `endLoads`. */
function collectionRun(
  endLoads: readonly number[],
  extra: readonly string[],
  { behavior = MEASURED, root }: { behavior?: Behavior; root?: string } = {},
) {
  return loadedRun(
    {
      endLoads,
      perRound: COLLECTION_PROCESSES,
      prefix: DIR_PREFIX,
      ...(root === undefined ? {} : { root }),
    },
    (out, machine) =>
      variantsRun([...COLLECTION_ROUNDS, "--out", out, ...extra], { behavior, machine }),
  );
}

/** The keys a kept line shares with the process that wrote it. */
const PROCESS_KEYS = ["round", "runtime", "body", "variant"] as const;

/** The heading word of the comparison table of ratios and their intervals. */
const ESTIMATES = "estimates";

/** The heading words of the comparison table of slow counts. */
const SLOW_COUNTS = "slow counts";

const GROWTH = ["--measure", "growth"];

/** Per round from 1, a growth process's warmup and reading: rounds 1 and 3 applied the factor. */
const GROWTH_ROUNDS = [
  { applied: true, warmupSamples: 5, callsPerSample: 1000, warmupMs: 2, reading: 50 },
  { applied: false, warmupSamples: 9, callsPerSample: 8000, warmupMs: 7, reading: 80 },
  { applied: true, warmupSamples: 7, callsPerSample: 3000, warmupMs: 4, reading: 60 },
];

/** The clock step every fake growth process reads, in nanoseconds. */
const STEP_NS = 40;

const GROWN: Behavior = (process) => ({
  status: 0,
  written: { ...GROWTH_ROUNDS[process.round - 1], stepNs: STEP_NS },
});

/** The growth table's columns of a group's process count and its medians. */
const GROWTH_COLUMNS = ["processes", "samples", "calls", "warmup", "reading"];

/** The cell under `column` of the growth table, in factor 100's `group` row for part-step on Node. */
function growthCell(lines: readonly string[], column: string, group: string): string | undefined {
  return cellAt(tableOf(lines, "# growth"), column, "part-step", "node", "100", group);
}

/** Three rounds of `loop-warmup`. */
const LOOP_WARMUP_ROUNDS = ["--measure", "loop-warmup", "--rounds", "3"];

/** Per round from 1, what a `cold-loop` process reads: rounds 1 and 3 discarded an attempt or two. */
const COLD_LOOP_ROUNDS = [
  { reading: 300, mean: 500, timingAttemptCount: 2 },
  { reading: 310, mean: 900, timingAttemptCount: 1 },
  { reading: 320, mean: 600, timingAttemptCount: 3 },
];

/** A `loop-warmup` process: `cold-loop`'s of its round, or a first attempt kept for any other variant. */
const WARMED: Behavior = (process) => ({
  status: 0,
  written:
    process.variant === "cold-loop"
      ? { ...COLD_LOOP_ROUNDS[process.round - 1] }
      : { reading: 200, mean: 210, timingAttemptCount: 1 },
});

/** The heading of the table of discarded timing attempts. */
const DISCARDS = "# discards";

describe("runTimingLoopVariants", () => {
  describe("--measure empty", () => {
    it("runs one process per body, runtime and variant each round", async () => {
      const run = await variantsRun(["--measure", "empty", "--rounds", "2"]);

      const rounds = [1, 2].map((round) => processesOf(run.processes, round));
      expect({
        processes: rounds.map((processes) => processes.length),
        distinct: rounds.map(
          (processes) =>
            new Set(processes.map(({ runtime, body, variant }) => `${runtime} ${body} ${variant}`))
              .size,
        ),
      }).toStrictEqual({ processes: [8, 8], distinct: [8, 8] });
    });
  });

  describe("--measure growth", () => {
    it("keeps a process that wrote no warmupMs as failed, with no reading and a null growth", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...GROWTH, "--rounds", "1", "--out", out], {
        behavior: (process, call) => {
          const { warmupMs: _dropped, ...rest } = GROWTH_ROUNDS[0] ?? {};
          return call === 1
            ? { status: 0, written: { ...rest, stepNs: STEP_NS } }
            : GROWN(process, call);
        },
      });

      const failed = keptLineOf(out, processAt(run.processes, 1), PROCESS_KEYS);
      expect({
        reading: property(failed, "reading"),
        growth: property(failed, "growth"),
        error: property(failed, "error"),
      }).toStrictEqual({ reading: null, growth: null, error: expect.any(String) });
    });

    it.each([
      { group: "applied", printed: [2, 6, 2000, 3, 55] },
      { group: "other", printed: [1, 9, 8000, 7, 80] },
    ])(
      "prints for the processes $group the count and the medians of their warmup and reading",
      async ({ group, printed }) => {
        const run = await variantsRun([...GROWTH, "--rounds", "3"], { behavior: GROWN });

        const cells = GROWTH_COLUMNS.map((column) => Number(growthCell(run.lines, column, group)));
        expect(cells).toStrictEqual(printed);
      },
    );

    it("prints part-step's median time per call on Node in clock steps", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "3"], { behavior: GROWN });

      const steps = cellAt(tableOf(run.lines, "steps"), "steps", "part-step", "node");
      expect(Number(steps)).toBeCloseTo(60 / STEP_NS, 6);
    });

    it("prints the growth table in place of the comparison tables", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "1"], { behavior: GROWN });

      const headings = run.lines.filter((line) => line.startsWith("#"));
      expect(
        ["# growth", ESTIMATES, SLOW_COUNTS].map((title) =>
          headings.some((line) => line.includes(title)),
        ),
      ).toStrictEqual([true, false, false]);
    });

    describe("when a process fails", () => {
      it("still prints the growth table", async () => {
        const run = await variantsRun([...GROWTH, "--rounds", "1"], {
          behavior: thirdThrows(GROWN),
        });

        expect(run.lines.some((line) => line.startsWith("# growth"))).toBe(true);
      });
    });
  });

  describe("--measure loop-warmup", () => {
    it("keeps each process's mean per call and timing attempts beside its reading", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...LOOP_WARMUP_ROUNDS, "--out", out], { behavior: WARMED });

      const process = run.processes.find(({ variant }) => variant === "cold-loop");
      expect(keptLineOf(out, process ?? processAt(run.processes, 1), PROCESS_KEYS)).toMatchObject({
        variant: "cold-loop",
        reading: 300,
        bodyRun: { mean: 500, timingAttemptCount: 2 },
        error: null,
      });
    });

    it.each(["mean", "timingAttemptCount"])(
      "keeps a process that wrote no %s as failed, with no reading and a null body run",
      async (dropped) => {
        const out = temporaryDir(DIR_PREFIX);

        const run = await variantsRun([...LOOP_WARMUP_ROUNDS, "--out", out], {
          behavior: (process, call) => {
            const { status, written = {} } = WARMED(process, call);
            const kept = Object.entries(written).filter(([key]) => call !== 1 || key !== dropped);
            return { status, written: Object.fromEntries(kept) };
          },
        });

        const failed = keptLineOf(out, processAt(run.processes, 1), PROCESS_KEYS);
        expect({
          reading: property(failed, "reading"),
          bodyRun: property(failed, "bodyRun"),
          error: property(failed, "error"),
        }).toStrictEqual({ reading: null, bodyRun: null, error: expect.any(String) });
      },
    );

    it("prints the median of the processes' means beside the median of their readings", async () => {
      const run = await variantsRun([...LOOP_WARMUP_ROUNDS, "--table", "processes"], {
        behavior: WARMED,
      });

      const { body } = processAt(run.processes, 1);
      const cells = ["median", "mean"].map((column) =>
        Number(cellAt(run.lines, column, body, "node", "cold-loop")),
      );
      expect(cells).toStrictEqual([310, 600]);
    });

    it.each([
      { variant: REPSET, discarded: 0 },
      { variant: "cold-loop", discarded: 2 },
    ])(
      "prints that $discarded of $variant's 3 processes discarded a timing attempt",
      async ({ variant, discarded }) => {
        const run = await variantsRun(LOOP_WARMUP_ROUNDS, { behavior: WARMED });

        const { body } = processAt(run.processes, 1);
        const table = tableOf(run.lines, DISCARDS);
        const cells = ["processes", "discarded"].map((column) =>
          Number(cellAt(table, column, body, "node", variant)),
        );
        expect(cells).toStrictEqual([3, discarded]);
      },
    );

    it("prints the same discards table alone from the kept files", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measured = await variantsRun([...LOOP_WARMUP_ROUNDS, "--out", out], {
        behavior: WARMED,
      });

      const run = await variantsRun(["--from", out, "--table", "discards"]);

      expect({
        table: tableOf(run.lines, DISCARDS).filter((line) => line !== ""),
        others: [ESTIMATES, SLOW_COUNTS].filter((title) =>
          run.lines.some((line) => line.startsWith("#") && line.includes(title)),
        ),
      }).toStrictEqual({
        table: tableOf(measured.lines, DISCARDS).filter((line) => line !== ""),
        others: [],
      });
    });

    describe("when a process fails", () => {
      it("leaves it out of the discards table printed from the kept files", async () => {
        const out = temporaryDir(DIR_PREFIX);
        const measured = await variantsRun([...LOOP_WARMUP_ROUNDS, "--out", out], {
          behavior: thirdThrows(WARMED),
        });

        const run = await variantsRun(["--from", out, "--table", "discards"]);

        const { body, variant } = processAt(measured.processes, 3);
        const processes = cellAt(tableOf(run.lines, DISCARDS), "processes", body, "node", variant);
        expect(processes).toBe("2");
      });
    });
  });

  describe("--measure collection", () => {
    it("prints neither a discards table nor a mean", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS);

      const [columns = ""] = tableOf(run.lines, "# processes");
      expect({
        discards: run.lines.some((line) => line.startsWith(DISCARDS)),
        mean: columns.includes("mean"),
      }).toStrictEqual({ discards: false, mean: false });
    });
  });

  describe("when --measure names no measure of the script", () => {
    it("returns 2 naming it before any process", async () => {
      const run = await variantsRun(["--measure", "banana"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: errorNames(run.errors, "banana"),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });
  });

  describe("--out", () => {
    it("keeps one line per process, holding its round, runtime, body, variant and reading", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out]);

      const process = processAt(run.processes, 2);
      expect({
        lines: keptLinesIn(out).length,
        line: keptLineOf(out, process, PROCESS_KEYS),
      }).toStrictEqual({
        lines: run.processes.length,
        line: {
          round: process.round,
          runtime: process.runtime,
          body: process.body,
          variant: process.variant,
          reading: readingOf(process).reading,
          error: null,
        },
      });
    });
  });

  describe("when a process exits 1 after its body threw", () => {
    it("runs every later process", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS, { behavior: THIRD_THROWS });

      expect(run.processes).toHaveLength(2 * COLLECTION_PROCESSES);
    });

    it("returns 2 naming its round, runtime, body and variant", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS, { behavior: THIRD_THROWS });

      const failed = processAt(run.processes, 3);
      expect({
        status: run.status,
        named: run.errors.some(
          (text) =>
            wordsInOrder("round", 1).test(text) &&
            [failed.runtime, failed.body, failed.variant].every((word) => text.includes(word)),
        ),
      }).toStrictEqual({ status: 2, named: true });
    });

    it("keeps its line with the body's error and no reading", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out], {
        behavior: THIRD_THROWS,
      });

      const failed = processAt(run.processes, 3);
      expect(keptLineOf(out, failed, PROCESS_KEYS)).toStrictEqual({
        round: 1,
        runtime: failed.runtime,
        body: failed.body,
        variant: failed.variant,
        reading: null,
        error: expect.stringContaining("banana"),
      });
    });
  });

  describe("when a process exits 3 after writing a reading", () => {
    it("keeps its line as failed, with no reading and an error naming the status", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out], {
        behavior: (process, call) =>
          call === 3 ? { status: 3, written: readingOf(process) } : MEASURED(process, call),
      });

      const failed = keptLineOf(out, processAt(run.processes, 3), PROCESS_KEYS);
      expect({
        reading: property(failed, "reading"),
        error: property(failed, "error"),
      }).toStrictEqual({ reading: null, error: expect.stringMatching(wordsInOrder(3)) });
    });
  });

  describe("--table", () => {
    it("prints repset's variant under its name, with the median of its processes' readings", async () => {
      const run = await variantsRun([...COLLECTION_ROUNDS, "--table", "processes"]);

      const { body } = processAt(run.processes, 1);
      const median = cellAt(run.lines, "median", body, "node", REPSET);
      expect(Number(median)).toBeCloseTo(101.5, 6);
    });

    it("prints the estimates table alone when it names it", async () => {
      const run = await variantsRun([...COLLECTION_ROUNDS, "--table", "estimates"]);

      const headings = run.lines.filter((line) => line.startsWith("#"));
      expect({
        estimates: headings.some((line) => line.includes(ESTIMATES)),
        processes: headings.some((line) => line.includes("processes")),
        slowCounts: headings.some((line) => line.includes(SLOW_COUNTS)),
      }).toStrictEqual({ estimates: true, processes: false, slowCounts: false });
    });
  });

  describe("--from", () => {
    it.each([
      { measure: "collection", line: "a round of 0", change: { round: 0 } },
      { measure: "collection", line: "an unknown runtime", change: { runtime: "banana" } },
      { measure: "collection", line: "a body that is no name", change: { body: 7 } },
      {
        measure: "collection",
        line: "a variant its file does not name",
        change: { variant: "banana" },
      },
      {
        measure: "collection",
        line: "neither a reading nor an error",
        change: { reading: null },
      },
      { measure: "growth", line: "a null growth beside a reading", change: { growth: null } },
      {
        measure: "growth",
        line: "a growth that is no warmup",
        change: { growth: { applied: true } },
      },
      {
        measure: "loop-warmup",
        line: "a null body run beside a reading",
        change: { bodyRun: null },
      },
      {
        measure: "loop-warmup",
        line: "a body run of no timing attempt",
        change: { bodyRun: { mean: 210, timingAttemptCount: 0 } },
      },
      {
        measure: "loop-warmup",
        line: "a body run with no mean",
        change: { bodyRun: { timingAttemptCount: 1 } },
      },
    ])("returns 2 naming the file of a kept line with $line", async ({ measure, change }) => {
      const out = temporaryDir(DIR_PREFIX);
      const measured = await variantsRun(["--measure", measure, "--rounds", "1", "--out", out], {
        behavior: { growth: GROWN, "loop-warmup": WARMED }[measure] ?? MEASURED,
      });
      const { runtime, body, variant } = processAt(measured.processes, 1);
      const name = `${runtime}-${body}-${variant}.jsonl`;
      rewriteFirstKeptLine(join(out, name), change);

      const run = await variantsRun(["--from", out]);

      expect({
        status: run.status,
        named: run.errors.some((text) => text.includes(name)),
      }).toStrictEqual({ status: 2, named: true });
    });
  });

  describe("with --wait-quiet", () => {
    it("moves a rejected round's lines under rejected/", async () => {
      const run = await collectionRun([3, QUIET], ["--wait-quiet"]);

      const first = processAt(run.processes, 1);
      expect({
        status: run.status,
        rejected: keptLineOf(join(run.out, "rejected"), first, PROCESS_KEYS),
        rounds: [...new Set(keptLinesIn(run.out).map((line) => property(line, "round")))],
        lines: keptLinesIn(run.out).length,
      }).toStrictEqual({
        status: 0,
        rejected: {
          round: 1,
          runtime: first.runtime,
          body: first.body,
          variant: first.variant,
          reading: readingOf(first).reading,
          error: null,
        },
        rounds: [1, 2],
        lines: 2 * COLLECTION_PROCESSES,
      });
    });

    it("keeps no absolute path in any file under --out, even in a body's error", async () => {
      const root = builtProject();
      const bench = join(root, "scripts", "design", "timing", "timing-loop-variants.bench.ts");

      const run = await collectionRun([3, QUIET], ["--wait-quiet"], {
        root,
        behavior: (process, call) =>
          call === 3
            ? { status: 1, written: { error: `RangeError: banana at ${bench}:3:9` } }
            : MEASURED(process, call),
      });

      expect(
        filesUnder(run.out).filter((path) => {
          const text = readFileSync(join(run.out, path), "utf8");
          return text.includes(run.out) || text.includes(root);
        }),
      ).toStrictEqual([]);
    });
  });

  describe("--resume", () => {
    it("runs only the rounds after the last accepted one, keeping one line per process", async () => {
      const root = builtProject();
      const out = temporaryDir(DIR_PREFIX);
      await variantsRun([...COLLECTION_ROUNDS, "--out", out], {
        machine: { root },
        behavior: (process, call) => {
          if (call === COLLECTION_PROCESSES + 2) throw new Error("banana cannot start");
          return MEASURED(process, call);
        },
      });

      const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out, "--resume"], {
        machine: { root },
      });

      expect({
        status: run.status,
        rounds: [...new Set(run.processes.map(({ round }) => round))],
        kept: keptLinesIn(out).length,
      }).toStrictEqual({ status: 0, rounds: [2], kept: 2 * COLLECTION_PROCESSES });
    });
  });
});

/** The body every real child below runs: the 1 µs square-root loop. */
const SQUARE_ROOTS = "square-roots";

/** A reading, in nanoseconds per call, well under the square-root loop's 1 µs and far over an empty call. */
const BETWEEN_EMPTY_AND_BODY_NS = 200;

describe("runBuiltProcess", () => {
  it.each([
    { measure: "collection", variant: REPSET, timed: "the body", above: true },
    { measure: "collection", variant: "full-only", timed: "the body", above: true },
    { measure: "order", variant: "empty-first", timed: "the body", above: true },
    { measure: "empty", variant: REPSET, timed: "the empty function", above: false },
    { measure: "empty", variant: "after-body", timed: "the empty function", above: false },
    { measure: "loop-warmup", variant: "collect-after", timed: "the body", above: true },
    {
      measure: "per-call-warmup",
      body: "sort-numbers",
      variant: "samples-only",
      timed: "the body",
      above: true,
    },
  ] as const)(
    "writes for $measure's $variant variant the median time per call of $timed",
    { timeout: SPAWN_TIMEOUT_MS },
    async ({ measure, variant, above, ...rest }) => {
      const { end, written } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({
          round: 1,
          runtime: "node",
          measure,
          body: "body" in rest ? rest.body : SQUARE_ROOTS,
          variant,
          readingPath,
        }),
      );

      const reading = property(written, "reading");
      expect({
        end,
        finite: typeof reading === "number" && Number.isFinite(reading) && reading > 0,
        above: Number(reading) > BETWEEN_EMPTY_AND_BODY_NS,
      }).toStrictEqual({
        end: { status: 0, signal: null },
        finite: true,
        above,
      });
    },
  );

  it(
    "writes for growth the reading, the clock step and what the warmup did at the factor",
    {
      timeout: SPAWN_TIMEOUT_MS,
    },
    async () => {
      const { end, written } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({
          round: 1,
          runtime: "node",
          measure: "growth",
          body: "part-step",
          variant: "1000",
          readingPath,
        }),
      );

      const counts = ["reading", "stepNs", "warmupSamples", "callsPerSample", "warmupMs"];
      expect({
        end,
        applied: typeof property(written, "applied"),
        positive: counts.filter((key) => {
          const value = property(written, key);
          return typeof value === "number" && Number.isFinite(value) && value > 0;
        }),
      }).toStrictEqual({ end: { status: 0, signal: null }, applied: "boolean", positive: counts });
    },
  );
});

/** The fake clock's resolution, in milliseconds: a 1 ms sample spans far over 200 of them. */
const RESOLUTION_MS = 0.001;

/** The fewest timed samples a body run takes: far more than the 64 timed samples of repset's empty run. */
const MIN_SAMPLES = 1000;

/** What sets a fake child's runs apart from a shared-state body on a clock 1 ms on at every read. */
interface RunsOptions {
  readonly kind?: Case<unknown>["kind"];
  readonly stepMs?: number;
}

/** A child's runs of a body on a clock `stepMs` on at every read, logging into `events` each read, setup and body call; `collect` logs by default. */
function runsOf(
  events: string[],
  collect: () => void = () => events.push("collect"),
  { kind = "sharedState", stepMs = 1 }: RunsOptions = {},
) {
  let ms = 0;
  const benchmark: Case<unknown> = {
    kind,
    setup: () => events.push("setup"),
    fn: () => events.push("fn"),
  };
  const sampling = {
    now: () => {
      events.push("clock");
      ms += stepMs;
      return ms;
    },
    resolutionMs: RESOLUTION_MS * stepMs,
    callsPerSample: undefined,
    minTime: 1,
    minSamples: MIN_SAMPLES,
  };
  return { benchmark, sampling, collect };
}

/** A child's runs of a shared-state body that alone moves the clock, by `costMs` of its call's index and the collections so far, and how many collections ran. */
function costedRuns(costMs: (call: number, collections: number) => number) {
  let ms = 0;
  let calls = 0;
  let collections = 0;
  const benchmark: Case<unknown> = {
    kind: "sharedState",
    setup: () => undefined,
    fn: () => {
      ms += costMs(calls, collections);
      calls += 1;
    },
  };
  const sampling = {
    now: () => ms,
    resolutionMs: RESOLUTION_MS,
    callsPerSample: undefined,
    minTime: 1,
    minSamples: MIN_SAMPLES,
  };
  const collect = () => {
    collections += 1;
  };
  return { runs: { benchmark, sampling, collect }, collections: () => collections };
}

/** How many `event`s are in `events`. */
function countOf(events: readonly string[], event: string): number {
  return events.filter((logged) => logged === event).length;
}

/** How many body calls `events` holds before and after its one collection. */
function callsAround(events: readonly string[]): { before: number; after: number } {
  if (countOf(events, "collect") !== 1) throw new Error("expected one collection");
  const collected = events.indexOf("collect");
  return {
    before: countOf(events.slice(0, collected), "fn"),
    after: countOf(events.slice(collected), "fn"),
  };
}

describe("firstSampleReadNoChange", () => {
  it.each([
    { reads: [4, 5, 5], noChange: true },
    { reads: [5, 5, 6], noChange: false },
  ])("is $noChange when the clock reads $reads", ({ reads, noChange }) => {
    const applied = firstSampleReadNoChange(Float64Array.from(reads), RESOLUTION_MS);

    expect(applied).toBe(noChange);
  });
});

describe("collectionReading", () => {
  it.each([
    { variant: REPSET, collected: ["repset"] },
    { variant: "full-only", collected: ["full"] },
  ])("collects with $collected for $variant", async ({ variant, collected }) => {
    const collections: string[] = [];

    await collectionReading(
      runsOf([], () => collections.push("repset")),
      variant,
      loggingCollector(collections),
    );

    expect(collections).toStrictEqual(collected);
  });
});

describe("orderReading", () => {
  it.each([
    { variant: REPSET, emptyRan: false, collectedAlone: false },
    { variant: "empty-first", emptyRan: true, collectedAlone: false },
    { variant: "collection-first", emptyRan: false, collectedAlone: true },
  ])(
    "before the body's setup, for $variant, reads the clock: $emptyRan, collects alone: $collectedAlone",
    async ({ variant, emptyRan, collectedAlone }) => {
      const events: string[] = [];

      await orderReading(runsOf(events), variant);

      const setup = events.indexOf("setup");
      const before = events.slice(0, setup);
      expect({
        setup: setup >= 0,
        emptyRan: before.includes("clock"),
        collectedAlone: before.length === 1 && before[0] === "collect",
      }).toStrictEqual({ setup: true, emptyRan, collectedAlone });
    },
  );
});

describe("emptyReading", () => {
  it.each([
    { variant: REPSET, heldToMinSamples: false },
    { variant: "after-body", heldToMinSamples: true },
  ])(
    "times the empty function after the body for $variant, held to minSamples: $heldToMinSamples",
    async ({ variant, heldToMinSamples }) => {
      const events: string[] = [];

      await emptyReading(runsOf(events), variant);

      const lastBodyCall = events.lastIndexOf("fn");
      const readsAfter = events.slice(lastBodyCall + 1).filter((event) => event === "clock");
      expect({
        bodyRan: lastBodyCall >= 0,
        heldToMinSamples: readsAfter.length >= MIN_SAMPLES,
      }).toStrictEqual({ bodyRan: true, heldToMinSamples });
    },
  );

  it("gives after-body's empty function the loop warmup the body gets on Node, and none on Bun", async () => {
    /** The clock reads of the body from its collection to its last call, and of the empty function after its own. */
    const readsAfterCollection = async () => {
      const events: string[] = [];
      await emptyReading(runsOf(events), "after-body");
      return {
        body: countOf(events.slice(events.indexOf("collect"), events.lastIndexOf("fn")), "clock"),
        empty: countOf(events.slice(events.lastIndexOf("collect")), "clock"),
      };
    };

    const node = await readsAfterCollection();
    vi.stubGlobal("Bun", {});
    const bun = await readsAfterCollection();

    expect(node.body).toBeGreaterThan(bun.body);
    expect(node.empty - bun.empty).toBe(node.body - bun.body);
  });
});

describe("loopWarmupReading", () => {
  /** The body calls `variant` runs before and after its collection. */
  async function callsOf(variant: string) {
    const events: string[] = [];
    await loopWarmupReading(runsOf(events), variant);
    return callsAround(events);
  }

  it("runs repset's loop warmup between the collection and the timed samples", async () => {
    const { after } = await callsOf(REPSET);

    expect(after).toBeGreaterThan(MIN_SAMPLES);
  });

  it("runs no loop warmup for cold-loop", async () => {
    const repset = await callsOf(REPSET);

    const calls = await callsOf("cold-loop");

    expect(calls).toStrictEqual({ before: repset.before, after: MIN_SAMPLES });
  });

  it("runs all of repset's loop warmup before the collection for collect-after", async () => {
    const repset = await callsOf(REPSET);

    const calls = await callsOf("collect-after");

    expect(calls).toStrictEqual({
      before: repset.before + repset.after - MIN_SAMPLES,
      after: MIN_SAMPLES,
    });
  });

  it.each(["cold-loop", "collect-after"])(
    "counts %s's discarded timing attempt, collecting once before each attempt",
    async (variant) => {
      // The first attempt's samples span 100 clock steps, under the 200 a kept one's median needs.
      const costsMs = [1, 0.1];
      const { runs, collections } = costedRuns((_call, collected) => costsMs[collected] ?? 0.3);

      const written = await loopWarmupReading(runs, variant);

      expect({
        attempts: property(written, "timingAttemptCount"),
        collections: collections(),
      }).toStrictEqual({ attempts: 2, collections: 2 });
    },
  );

  it("reads the median and the mean of the body's time per call, in nanoseconds", async () => {
    const { runs } = costedRuns((call) => (call % 4 === 0 ? 5 : 1));

    const written = await loopWarmupReading(runs, REPSET);

    expect({
      median: property(written, "reading"),
      mean: property(written, "mean"),
    }).toStrictEqual({ median: 1e6, mean: 2e6 });
  });
});

describe("perCallWarmupReading", () => {
  it("runs a shorter warmup for samples-only than for repset when 1000 samples take under 500 ms", async () => {
    /** The body calls `variant` runs before and after its collection. */
    const callsOf = async (variant: string) => {
      const events: string[] = [];
      const runs = runsOf(events, undefined, { kind: "perCall", stepMs: 0.1 });
      await perCallWarmupReading(runs, variant);
      return callsAround(events);
    };

    const repset = await callsOf(REPSET);
    const samplesOnly = await callsOf("samples-only");

    expect(samplesOnly.before).toBeLessThan(repset.before);
    expect(samplesOnly.after).toBe(repset.after);
  });
});
