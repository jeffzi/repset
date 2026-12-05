import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { type Case, collectGarbage } from "../../dist/measure/measure.js";
import {
  collectionReading,
  emptyReading,
  firstSampleReadNoChange,
  orderReading,
} from "../../scripts/design/timing/timing-loop-variants-child.js";
import {
  runBuiltProcess,
  runTimingLoopVariants,
  type VariantProcess,
} from "../../scripts/design/timing/timing-loop-variants.js";
import { property } from "../../src/utils.js";
import { cellAt, tableOf } from "../helpers/contest-scripts.js";
import { builtProject, fakeClock } from "../helpers/design-series.js";
import { fakeMachine, filesUnder, type Machine, QUIET } from "../helpers/round-series.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const REPSET = "repset";

/** The heading word of the comparison table of ratios and their intervals. */
const ESTIMATES = "estimates";

/** The heading words of the comparison table of slow counts. */
const SLOW_COUNTS = "slow counts";

const DIR_PREFIX = "design-timing-loop-variants-";

/** The processes one round of `collection` runs on Node: two bodies, two variants. */
const COLLECTION_PROCESSES = 4;

const COLLECTION_ROUNDS = ["--measure", "collection", "--rounds", "2"];

/** The reading a process writes when its run timed: repset's lower, both moving with the round. */
function readingOf(process: VariantProcess) {
  return { reading: (process.variant === REPSET ? 100 : 120) + process.round };
}

/** How a fake process ends: its exit status and what it wrote to its reading path, if anything. */
interface Ending {
  status: number;
  reading?: object;
}

/** What the process numbered `call` from 1 over the run does. */
type Behavior = (process: VariantProcess, call: number) => Ending;

const MEASURED: Behavior = (process) => ({ status: 0, reading: readingOf(process) });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS: Behavior = (process, call) =>
  call === 3 ? { status: 1, reading: { error: "RangeError: banana" } } : MEASURED(process, call);

/** Runs the script with `args` on a fake runner and `machine`, returning its status, its printed lines and errors, and the processes it ran. */
async function variantsRun(
  args: readonly string[],
  { behavior = MEASURED, machine = {} }: { behavior?: Behavior; machine?: Machine } = {},
) {
  const processes: VariantProcess[] = [];
  const lines: string[] = [];
  const errors: string[] = [];
  const status = await runTimingLoopVariants(args, {
    runProcess: (process: VariantProcess) => {
      processes.push(process);
      machine.afterProcess?.();
      const ending = behavior(process, processes.length);
      if (ending.reading !== undefined) {
        writeFileSync(process.readingPath, JSON.stringify(ending.reading));
      }
      return { status: ending.status, signal: null };
    },
    clock: machine.clock ?? fakeClock([QUIET]).clock,
    ...(machine.root === undefined ? {} : { root: machine.root }),
    output: {
      line: (text: string) => lines.push(...text.split("\n")),
      error: (text: string) => errors.push(text),
    },
  });
  return { status, lines, errors, processes };
}

/** Runs two collection rounds into a fresh --out, then `extra`, on a machine whose rounds end at `endLoads`. */
async function loadedRun(
  endLoads: readonly number[],
  extra: readonly string[],
  { behavior = MEASURED, root }: { behavior?: Behavior; root?: string } = {},
) {
  const machine = fakeMachine(endLoads, COLLECTION_PROCESSES);
  const out = temporaryDir(DIR_PREFIX);
  const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out, ...extra], {
    behavior,
    machine: {
      clock: machine.clock,
      afterProcess: machine.afterProcess,
      ...(root === undefined ? {} : { root }),
    },
  });
  return { ...run, out };
}

/** Every line kept in the `.jsonl` files directly under `dir`, each parsed. */
function keptLinesIn(dir: string): unknown[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => readFileSync(join(dir, name), "utf8").trimEnd().split("\n"))
    .map((line): unknown => JSON.parse(line));
}

/** The line kept in `dir` for `process`'s round, runtime, body and variant. */
function keptLineOf(dir: string, process: VariantProcess): unknown {
  return keptLinesIn(dir).find((line) =>
    (["round", "runtime", "body", "variant"] as const).every(
      (key) => property(line, key) === process[key],
    ),
  );
}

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
  reading: { ...GROWTH_ROUNDS[process.round - 1], stepNs: STEP_NS },
});

/** The growth table's columns of a group's process count and its medians. */
const GROWTH_COLUMNS = ["processes", "samples", "calls", "warmup", "reading"];

/** The cell under `column` of the growth table, in factor 100's `group` row for part-step on Node. */
function growthCell(lines: readonly string[], column: string, group: string): string | undefined {
  return cellAt(tableOf(lines, "# growth"), column, "part-step", "node", "100", group);
}

/** The process numbered `call` from 1 over the run. */
function processAt(processes: readonly VariantProcess[], call: number): VariantProcess {
  const process = processes[call - 1];
  if (process === undefined) throw new Error(`expected a process numbered ${call}`);
  return process;
}

/** The processes of `round`. */
function processesOf(processes: readonly VariantProcess[], round: number): VariantProcess[] {
  return processes.filter((process) => process.round === round);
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
    it("runs on node alone by default", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS);

      expect({
        runtimes: [...new Set(run.processes.map(({ runtime }) => runtime))],
        processes: run.processes.length,
      }).toStrictEqual({ runtimes: ["node"], processes: 2 * COLLECTION_PROCESSES });
    });

    it("returns 2 naming bun and the measure when bun is asked for, before any process", async () => {
      const run = await variantsRun([...COLLECTION_ROUNDS, "--runtime", "node,bun"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) => text.includes("bun") && text.includes("collection")),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });
  });

  describe("--measure order", () => {
    it("runs both bodies in three orders on node and bun each round", async () => {
      const run = await variantsRun(["--measure", "order", "--rounds", "1"]);

      expect({
        processes: run.processes.length,
        distinct: new Set(
          run.processes.map(({ runtime, body, variant }) => `${runtime} ${body} ${variant}`),
        ).size,
        bodies: [...new Set(run.processes.map(({ body }) => body))].toSorted(),
        variants: new Set(run.processes.map(({ variant }) => variant)).size,
      }).toStrictEqual({
        processes: 12,
        distinct: 12,
        bodies: ["square-roots", "walk-objects"],
        variants: 3,
      });
    });
  });

  describe("--measure growth", () => {
    it("runs one process per body, runtime and factor of 10, 100 and 1000 by default", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "1"]);

      expect({
        processes: run.processes.length,
        bodies: [...new Set(run.processes.map(({ body }) => body))].toSorted(),
        factors: [...new Set(run.processes.map(({ variant }) => variant))].toSorted(),
        runtimes: [...new Set(run.processes.map(({ runtime }) => runtime))].toSorted(),
      }).toStrictEqual({
        processes: 12,
        bodies: ["part-step", "under-step"],
        factors: ["10", "100", "1000"],
        runtimes: ["bun", "node"],
      });
    });

    it("runs the factors --factors lists", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "1", "--factors", "10,1000"]);

      const factors = [...new Set(run.processes.map(({ variant }) => variant))].toSorted();
      expect(factors).toStrictEqual(["10", "1000"]);
    });

    it.each(["1", "2.5", "banana"])(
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
        behavior: () => ({ status: 0, reading: { ...GROWTH_ROUNDS[1], stepNs: STEP_NS } }),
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

    it("returns 2 listing the growth table when --table names no table", async () => {
      const run = await variantsRun([...GROWTH, "--table", "banana"]);

      expect({
        status: run.status,
        listed: run.errors.some((text) => text.includes("growth")),
      }).toStrictEqual({ status: 2, listed: true });
    });

    it("returns 2 naming a failed process and still prints the growth table", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "1"], {
        behavior: (process, call) =>
          call === 3
            ? { status: 1, reading: { error: "RangeError: banana" } }
            : GROWN(process, call),
      });

      const failed = processAt(run.processes, 3);
      expect({
        status: run.status,
        named: run.errors.some((text) =>
          [failed.runtime, failed.body, failed.variant].every((word) => text.includes(word)),
        ),
        table: run.lines.some((line) => line.startsWith("# growth")),
      }).toStrictEqual({ status: 2, named: true, table: true });
    });

    it("prints from the kept lines with --from the same lines and status", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await variantsRun([...GROWTH, "--rounds", "3", "--out", out], {
        behavior: GROWN,
      });

      const kept = await variantsRun(["--from", out]);

      expect({
        measured: measuredRun.status,
        status: kept.status,
        lines: kept.lines,
      }).toStrictEqual({
        measured: 0,
        status: 0,
        lines: measuredRun.lines,
      });
    });

    it("prints no line longer than 100 characters", async () => {
      const run = await variantsRun([...GROWTH, "--rounds", "100"], {
        behavior: (process) => ({
          status: 0,
          reading: {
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

  it("returns 2 naming an unknown measure before any process", async () => {
    const run = await variantsRun(["--measure", "banana"]);

    expect({
      status: run.status,
      processes: run.processes.length,
      named: run.errors.some((text) => text.includes("banana")),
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
        line: keptLineOf(out, process),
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

    it("prints from the kept lines with --from the same lines, running no process, and exits 0 though a process failed", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await variantsRun([...COLLECTION_ROUNDS, "--out", out], {
        behavior: THIRD_THROWS,
      });

      const kept = await variantsRun(["--from", out]);

      expect({
        measured: measuredRun.status,
        status: kept.status,
        processes: kept.processes.length,
        lines: kept.lines,
      }).toStrictEqual({ measured: 2, status: 0, processes: 0, lines: measuredRun.lines });
    });
  });

  describe("when a process exits 1 after its body threw", () => {
    it("runs every later process and returns 2 naming its round, runtime, body and variant", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS, { behavior: THIRD_THROWS });

      const failed = processAt(run.processes, 3);
      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some(
          (text) =>
            wordsInOrder("round", 1).test(text) &&
            [failed.runtime, failed.body, failed.variant].every((word) => text.includes(word)),
        ),
      }).toStrictEqual({ status: 2, processes: 2 * COLLECTION_PROCESSES, named: true });
    });

    it("keeps its line with the body's error and no reading", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out], {
        behavior: THIRD_THROWS,
      });

      const failed = processAt(run.processes, 3);
      expect(keptLineOf(out, failed)).toStrictEqual({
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
          call === 3 ? { status: 3, reading: readingOf(process) } : MEASURED(process, call),
      });

      const failed = keptLineOf(out, processAt(run.processes, 3));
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

    it("returns 2 listing the table names when it names no table, running no process", async () => {
      const run = await variantsRun([...COLLECTION_ROUNDS, "--table", "banana"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        listed: run.errors.some((text) => text.includes(ESTIMATES)),
      }).toStrictEqual({ status: 2, processes: 0, listed: true });
    });
  });

  describe("with --wait-quiet", () => {
    it("keeps the lines of a round set aside under rejected/, and none of them in --out", async () => {
      const run = await loadedRun([3, QUIET], ["--wait-quiet"]);

      const first = processAt(run.processes, 1);
      expect({
        status: run.status,
        rejected: keptLineOf(join(run.out, "rejected"), first),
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

    it("prints from the kept lines with --from the same lines and status after a round set aside", async () => {
      const measuredRun = await loadedRun([3, QUIET], ["--wait-quiet"]);

      const kept = await variantsRun(["--from", measuredRun.out]);

      expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
        status: measuredRun.status,
        lines: measuredRun.lines,
      });
    });

    it("keeps no absolute path in any file under --out, even in a body's error", async () => {
      const root = builtProject();
      const bench = join(root, "scripts", "design", "timing", "timing-loop-variants.bench.ts");

      const run = await loadedRun([3, QUIET], ["--wait-quiet"], {
        root,
        behavior: (process, call) =>
          call === 3
            ? { status: 1, reading: { error: `RangeError: banana at ${bench}:3:9` } }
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

/** A child's runs on a clock 1 ms on at every read, logging into `events` each read, setup and body call; `collect` logs by default. */
function runsOf(events: string[], collect: () => void = () => events.push("collect")) {
  let ms = 0;
  const benchmark: Case<unknown> = {
    kind: "sharedState",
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

/** A collector that logs into `collections` each call as `minor` or `full`. */
function loggingCollector(collections: string[]): NodeJS.GCFunction {
  return (options?: NodeJS.GCOptions | boolean) => {
    collections.push(property(options, "type") === "minor" ? "minor" : "full");
    return Promise.resolve();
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
