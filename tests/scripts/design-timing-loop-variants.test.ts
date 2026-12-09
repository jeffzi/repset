import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { type Case, collectGarbage, MeasureError } from "../../dist/measure/measure.js";
import { CalibrationError } from "../../dist/measure/sampler.js";
import {
  collectionReading,
  emptyReading,
  failureOf,
  firstSampleReadNoChange,
  orderReading,
} from "../../scripts/design/timing/timing-loop-variants-child.js";
import {
  runBuiltProcess,
  runTimingLoopVariants,
  type VariantProcess,
} from "../../scripts/design/timing/timing-loop-variants.js";
import { property } from "../../src/utils.js";
import { cellAt, ESTIMATES, SLOW_COUNTS, tableOf } from "../helpers/contest-scripts.js";
import { builtProject } from "../helpers/design-series.js";
import {
  capturedRun,
  type Ending,
  fakeRunner,
  filesUnder,
  keptLineOf,
  keptLinesIn,
  loadedRun,
  type Machine,
  processAt,
  processesOf,
  QUIET,
  writingEnd,
} from "../helpers/round-series.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";
import { loggingCollector } from "../measure/fixtures.js";

const REPSET = "repset";

const DIR_PREFIX = "design-timing-loop-variants-";

/** The processes one round of `collection` runs on Node: two bodies, two variants. */
const COLLECTION_PROCESSES = 4;

const COLLECTION_ROUNDS = ["--measure", "collection", "--rounds", "2"];

/** The reading a process writes when its run timed: repset's lower, both moving with the round. */
function readingOf(process: VariantProcess) {
  return { reading: (process.variant === REPSET ? 100 : 120) + process.round };
}

/** What the process numbered `call` from 1 over the run does. */
type Behavior = (process: VariantProcess, call: number) => Ending;

const MEASURED: Behavior = (process) => ({ status: 0, written: readingOf(process) });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS: Behavior = (process, call) =>
  call === 3 ? { status: 1, written: { error: "RangeError: banana" } } : MEASURED(process, call);

/** Runs the script with `args` on a fake runner and `machine`, returning its status, its printed lines and errors, and the processes it ran. */
async function variantsRun(
  args: readonly string[],
  { behavior = MEASURED, machine = {} }: { behavior?: Behavior; machine?: Machine } = {},
) {
  const runner = fakeRunner(writingEnd(behavior), machine);
  const run = await capturedRun(machine, (input) =>
    runTimingLoopVariants(args, { runProcess: runner.runProcess, ...input }),
  );
  return { ...run, processes: runner.processes };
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

describe("runTimingLoopVariants", () => {
  describe("--measure empty", () => {
    it("runs one process per body, runtime and variant each round, on node and bun by default", async () => {
      const run = await variantsRun(["--measure", "empty", "--rounds", "2"]);

      const rounds = [1, 2].map((round) => processesOf(run.processes, round));
      expect({
        processes: rounds.map((processes) => processes.length),
        distinct: rounds.map(
          (processes) =>
            new Set(processes.map(({ runtime, body, variant }) => `${runtime} ${body} ${variant}`))
              .size,
        ),
        runtimes: [...new Set(run.processes.map(({ runtime }) => runtime))].toSorted(),
        variants: new Set(run.processes.map(({ variant }) => variant)).size,
      }).toStrictEqual({
        processes: [8, 8],
        distinct: [8, 8],
        runtimes: ["bun", "node"],
        variants: 2,
      });
    });
  });

  describe("--measure collection", () => {
    it("returns 2 naming bun and the measure when bun is asked for, before any process", async () => {
      const run = await variantsRun([...COLLECTION_ROUNDS, "--runtime", "node,bun"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) => text.includes("bun") && text.includes("collection")),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });
  });

  describe("--measure growth", () => {
    it("runs the factors --factors lists", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "1", "--factors", "10,1000"]);

      const factors = [...new Set(run.processes.map(({ variant }) => variant))].toSorted();
      expect(factors).toStrictEqual(["10", "1000"]);
    });

    it("returns 2 naming --factors when the measure is not growth, before any process", async () => {
      const run = await variantsRun([...COLLECTION_ROUNDS, "--factors", "10"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) => text.includes("--factors")),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });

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
      }).toStrictEqual({ reading: null, growth: null });
    });

    it.each(["1", "2.5"])(
      "returns 2 naming --factors for %s, before any process",
      async (factor) => {
        const run = await variantsRun([...GROWTH, "--factors", `10,${factor}`]);

        expect({
          status: run.status,
          processes: run.processes.length,
          named: run.errors.some((text) => text.includes("--factors")),
        }).toStrictEqual({ status: 2, processes: 0, named: true });
      },
    );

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

    it("prints no process and n/a medians for a group no process fell in", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "1"], {
        behavior: () => ({ status: 0, written: { ...GROWTH_ROUNDS[1], stepNs: STEP_NS } }),
      });

      const cells = GROWTH_COLUMNS.map((column) => growthCell(run.lines, column, "applied"));
      expect(cells).toStrictEqual(["0", "n/a", "n/a", "n/a", "n/a"]);
    });

    it("prints each body's median time per call in clock steps over every factor", async () => {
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
      /** Runs one growth round whose third process exits 1 after its body threw. */
      function failingGrowth() {
        return variantsRun([...GROWTH, "--rounds", "1"], {
          behavior: (process, call) =>
            call === 3
              ? { status: 1, written: { error: "RangeError: banana" } }
              : GROWN(process, call),
        });
      }

      it("returns 2 naming a failed process", async () => {
        const run = await failingGrowth();

        const failed = processAt(run.processes, 3);
        expect({
          status: run.status,
          named: run.errors.some((text) =>
            [failed.runtime, failed.body, failed.variant].every((word) => text.includes(word)),
          ),
        }).toStrictEqual({ status: 2, named: true });
      });

      it("still prints the growth table", async () => {
        const run = await failingGrowth();

        expect(run.lines.some((line) => line.startsWith("# growth"))).toBe(true);
      });
    });

    it("prints no line longer than 100 characters", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "100"], {
        behavior: (process) => ({
          status: 0,
          written: {
            applied: process.round % 2 === 0,
            warmupSamples: 123_456,
            callsPerSample: 12_345_678,
            warmupMs: 98_765.4321,
            reading: 123_456.789,
            stepNs: 0.001,
          },
        }),
      });

      expect({
        status: run.status,
        long: run.lines.filter((line) => line.length > 100),
      }).toStrictEqual({ status: 0, long: [] });
    });
  });

  it.each([
    { args: ["--measure", "banana"], named: "banana" },
    { args: ["--rounds", "1"], named: "none" },
  ])("returns 2 naming the measure $named before any process", async ({ args, named }) => {
    const run = await variantsRun(args);

    expect({
      status: run.status,
      processes: run.processes.length,
      named: run.errors.some((text) => text.includes(named)),
    }).toStrictEqual({ status: 2, processes: 0, named: true });
  });

  it("alternates the variants' order by round, for each body and runtime", async () => {
    const run = await variantsRun(["--measure", "collection", "--rounds", "3"]);

    const { runtime, body } = processAt(run.processes, 1);
    const orders = [1, 2, 3].map((round) =>
      processesOf(run.processes, round)
        .filter((process) => process.runtime === runtime && process.body === body)
        .map(({ variant }) => variant),
    );
    const [first = []] = orders;
    expect({ variants: new Set(first).size, orders }).toStrictEqual({
      variants: 2,
      orders: [first, first.toReversed(), first],
    });
  });

  describe("--rounds", () => {
    it("runs 100 rounds", async () => {
      const run = await variantsRun(["--measure", "collection", "--rounds", "100"]);

      expect({ status: run.status, processes: run.processes.length }).toStrictEqual({
        status: 0,
        processes: 100 * COLLECTION_PROCESSES,
      });
    });

    it("returns 2 naming --rounds over 100, before any process", async () => {
      const run = await variantsRun(["--measure", "collection", "--rounds", "101"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) => text.includes("--rounds")),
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
      }).toStrictEqual({ estimates: true, processes: false });
    });
  });

  describe("--from", () => {
    it.each([
      { measure: COLLECTION_ROUNDS, line: "a round of 0", change: { round: 0 } },
      { measure: COLLECTION_ROUNDS, line: "an unknown runtime", change: { runtime: "banana" } },
      { measure: COLLECTION_ROUNDS, line: "a body that is no name", change: { body: 7 } },
      {
        measure: COLLECTION_ROUNDS,
        line: "a variant its file does not name",
        change: { variant: "banana" },
      },
      {
        measure: COLLECTION_ROUNDS,
        line: "neither a reading nor an error",
        change: { reading: null },
      },
      { measure: GROWTH, line: "a null growth beside a reading", change: { growth: null } },
      {
        measure: GROWTH,
        line: "a growth that is no warmup",
        change: { growth: { applied: true } },
      },
    ])("returns 2 naming the file of a kept line with $line", async ({ measure, change }) => {
      const out = temporaryDir(DIR_PREFIX);
      const measured = await variantsRun([...measure, "--rounds", "1", "--out", out], {
        behavior: measure === GROWTH ? GROWN : MEASURED,
      });
      const { runtime, body, variant } = processAt(measured.processes, 1);
      const name = `${runtime}-${body}-${variant}.jsonl`;
      const [first = "", ...rest] = readFileSync(join(out, name), "utf8").split("\n");
      writeFileSync(
        join(out, name),
        [JSON.stringify({ ...JSON.parse(first), ...change }), ...rest].join("\n"),
      );

      const run = await variantsRun(["--from", out]);

      expect({
        status: run.status,
        named: run.errors.some((text) => text.includes(name)),
      }).toStrictEqual({ status: 2, named: true });
    });
  });

  describe("with --wait-quiet", () => {
    it("keeps the lines of a round set aside under rejected/, and none of them in --out", async () => {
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

  it("runs with --resume only the rounds after the last accepted one, keeping one line per process", async () => {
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

/** The body every real child below runs: the 1 µs square-root loop. */
const SQUARE_ROOTS = "square-roots";

/** A reading, in nanoseconds per call, well under the square-root loop's 1 µs and far over an empty call. */
const BETWEEN_EMPTY_AND_BODY_NS = 200;

describe("runBuiltProcess", () => {
  it.each([
    { measure: "collection", variant: REPSET, timed: "the body", above: true },
    { measure: "collection", variant: "full-only", timed: "the body", above: true },
    { measure: "order", variant: "empty-first", timed: "the body", above: true },
    { measure: "order", variant: "collection-first", timed: "the body", above: true },
    { measure: "empty", variant: REPSET, timed: "the empty function", above: false },
    { measure: "empty", variant: "after-body", timed: "the empty function", above: false },
  ] as const)(
    "writes for $measure's $variant variant the median time per call of $timed",
    { timeout: SPAWN_TIMEOUT_MS },
    async ({ measure, variant, above }) => {
      const readingPath = join(temporaryDir(DIR_PREFIX), "reading.json");

      const end = await runBuiltProcess({
        round: 1,
        runtime: "node",
        measure,
        body: SQUARE_ROOTS,
        variant,
        readingPath,
      });

      const written: unknown = JSON.parse(readFileSync(readingPath, "utf8"));
      const reading = property(written, "reading");
      expect({
        end,
        keys: typeof written === "object" && written !== null ? Object.keys(written) : [],
        finite: typeof reading === "number" && Number.isFinite(reading) && reading > 0,
        above: Number(reading) > BETWEEN_EMPTY_AND_BODY_NS,
      }).toStrictEqual({
        end: { status: 0, signal: null },
        keys: ["reading"],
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
      const readingPath = join(temporaryDir(DIR_PREFIX), "reading.json");

      const end = await runBuiltProcess({
        round: 1,
        runtime: "node",
        measure: "growth",
        body: "part-step",
        variant: "1000",
        readingPath,
      });

      const written: unknown = JSON.parse(readFileSync(readingPath, "utf8"));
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

/** A child's runs of a `kind` body on a clock 1 ms on at every read, logging into `events` each read, setup and body call; `collect` logs by default. */
function runsOf(
  events: string[],
  collect: () => void = () => events.push("collect"),
  kind: Case<unknown>["kind"] = "sharedState",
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
      ms += 1;
      return ms;
    },
    resolutionMs: RESOLUTION_MS,
    callsPerSample: undefined,
    minTime: 1,
    minSamples: MIN_SAMPLES,
  };
  return { benchmark, sampling, collect };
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
    { variant: REPSET, collected: ["minor", "full"] },
    { variant: "full-only", collected: ["full"] },
  ])(
    "collects before the body's timing as $collected for $variant",
    async ({ variant, collected }) => {
      const collections: string[] = [];
      const gc = loggingCollector(collections);

      await collectionReading(
        runsOf([], () => {
          collectGarbage(gc);
        }),
        variant,
        gc,
      );

      expect(collections).toStrictEqual(collected);
    },
  );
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

  it.each([
    { kind: "sharedState", statePerCall: false },
    { kind: "perCall", statePerCall: true },
  ] as const)(
    "builds a state for every body call: $statePerCall, for a $kind body",
    async ({ kind, statePerCall }) => {
      const events: string[] = [];

      await orderReading(
        runsOf(events, () => events.push("collect"), kind),
        REPSET,
      );

      const count = (event: string) => events.filter((logged) => logged === event).length;
      expect(count("setup") === count("fn")).toBe(statePerCall);
    },
  );

  it("reads the body without a collection observer, as under Bun", async () => {
    vi.stubGlobal("PerformanceObserver", undefined);

    const written = await orderReading(runsOf([]), REPSET);

    expect(Number.isFinite(written.reading)).toBe(true);
  });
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
});

describe("failureOf", () => {
  it.each([
    { thrown: new CalibrationError("banana"), expected: "calibration: banana" },
    { thrown: new MeasureError("fn", new Error("banana")), expected: "fn: banana" },
    { thrown: new RangeError("banana"), expected: "child: banana" },
  ])("files a $thrown.name under $expected", ({ thrown, expected }) => {
    const failure = failureOf(thrown);

    expect(failure).toBe(expected);
  });
});
