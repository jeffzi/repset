import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NOT_AVAILABLE } from "../../scripts/design/contests/report.js";
import { BODIES } from "../../scripts/design/memory/memory-pass-bodies.js";
import { TIMINGS } from "../../scripts/design/memory/memory-pass-kept.js";
import {
  type PassProcess,
  runBuiltProcess,
  runMemoryPassVariants,
} from "../../scripts/design/memory/memory-pass-variants.js";
import { budgetsAround } from "../../scripts/design/memory/sample-budgets.js";
import { property } from "../../src/utils.js";
import { cellAt, tableOf } from "../contest-scripts.js";
import { builtProject } from "../design-runs/design-series.js";
import {
  type Behavior as BehaviorOf,
  errorNames,
  errorsWithPaths,
  keptLineOf,
  keptLinesIn,
  type Machine,
  processAt,
  processesOf,
  loadedRun,
  pathsError,
  processRun,
  thirdThrows,
  writingEnd,
  builtReading,
  rewriteFirstKeptLine,
} from "../design-runs/round-series.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryDir } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-memory-pass-variants-";

const REPSET = "repset";

const NO_COLLECTION = "no-collection";

const COLLECTION_ROUNDS = ["--measure", "collection", "--rounds", "2"];

const START = ["--measure", "start"];

const READING = ["--measure", "reading"];

const HEAP_USED = "heap-used";

/** The flag that starts a process with a 1 MiB young-generation semi-space. */
const SEMI_SPACE_FLAG = "--max-semi-space-size=1";

const MIB = 1024 * 1024;

/** What a process wrote when its pass measured: reading, calls it ended at, flagged pairs. */
interface Written {
  readonly reading: number | null;
  readonly callsPerSample: number;
  readonly flaggedPairs: number;
}

/** A pass that ended at its 64 starting calls, flagged nothing and read 40 bytes per call. */
const STEADY: Written = { reading: 40, callsPerSample: 64, flaggedPairs: 0 };

/** What a `reading` process wrote: also the calls its pass started at, its wall time and its peak. */
interface ReadingWritten extends Written {
  readonly startCalls: number;
  readonly wallMs: number;
  readonly peakResidentBytes: number;
}

/** A `reading` pass that read the 49 200 bytes of `pairs` per call at 64 calls throughout. */
const READ_STEADY: ReadingWritten = {
  reading: 49_200,
  startCalls: 64,
  callsPerSample: 64,
  flaggedPairs: 0,
  wallMs: 100,
  peakResidentBytes: 50 * MIB,
};

const READ_MEASURED: Behavior = () => ({ status: 0, written: READ_STEADY });

type Behavior = BehaviorOf<PassProcess>;

const MEASURED: Behavior = () => ({ status: 0, written: STEADY });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS = thirdThrows(MEASURED);

/** Writes `byRound` from round 1 for the processes `selected` picks, `steady` for the rest. */
function writingFor(
  selected: (process: PassProcess) => boolean,
  byRound: readonly Written[],
  steady: Written = STEADY,
): Behavior {
  return (process) => ({
    status: 0,
    written: selected(process) ? (byRound[process.round - 1] ?? steady) : steady,
  });
}

/** Picks `body`'s alone `repset` processes. */
function isAloneRepsetOf(body: string): (process: PassProcess) => boolean {
  return (process) =>
    process.body === body && process.timing === "alone" && process.variant === REPSET;
}

/** Writes `byRound` from round 1 for `body`'s alone `repset` processes, {@link READ_STEADY} for the rest. */
function readingFor(body: string, byRound: readonly ReadingWritten[]): Behavior {
  return writingFor(isAloneRepsetOf(body), byRound, READ_STEADY);
}

/** Runs the script on a fake runner and `machine`, a quiet clock by default; returns status, lines, errors and processes. */
function variantsRun(
  args: readonly string[],
  behavior: Behavior = MEASURED,
  machine: Machine = {},
) {
  return processRun(machine, writingEnd(behavior), (input) => runMemoryPassVariants(args, input));
}

/** The keys a kept line shares with the process that wrote it. */
const PROCESS_KEYS = ["round", "body", "timing", "variant"] as const;

/** The numbers a cell holds, in the order printed. */
function numbersIn(cell: string | undefined): number[] {
  return (cell?.match(/\d+(?:\.\d+)?/gu) ?? []).map(Number);
}

describe("runMemoryPassVariants", () => {
  describe("--measure collection", () => {
    it("runs one process per body, timing and variant each round", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS);

      const [first = [], second = []] = [1, 2].map((round) =>
        processesOf(run.processes, round)
          .map(({ body, timing, variant }) => `${body} ${timing} ${variant}`)
          .toSorted(),
      );
      const expected = BODIES.length * TIMINGS.length * 2;
      expect({ processes: first.length, distinct: new Set(first).size, second }).toStrictEqual({
        processes: expected,
        distinct: expected,
        second: first,
      });
    });

    it("runs a body's variants in reverse order in an even round", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS);

      const [odd, even] = [1, 2].map((round) =>
        processesOf(run.processes, round)
          .filter(({ body, timing }) => body === "array" && timing === "alone")
          .map(({ variant }) => variant),
      );
      expect({ odd, even }).toStrictEqual({
        odd: [REPSET, NO_COLLECTION],
        even: [NO_COLLECTION, REPSET],
      });
    });

    it("prints the processes, the calls they ended at, those under 64, the flagged pairs and the median bytes", async () => {
      const run = await variantsRun(
        ["--measure", "collection", "--rounds", "3"],
        writingFor(
          (process) =>
            process.body === "array" &&
            process.timing === "alone" &&
            process.variant === NO_COLLECTION,
          [
            { reading: 8200, callsPerSample: 64, flaggedPairs: 0 },
            { reading: 8300, callsPerSample: 16, flaggedPairs: 3 },
            { reading: 8210, callsPerSample: 32, flaggedPairs: 1 },
          ],
        ),
      );

      const table = tableOf(run.lines, "# collection");
      const cells = ["processes", "lowest", "median", "under 64", "flagged", "bytes"].map(
        (column) => Number(cellAt(table, column, "array", "alone", NO_COLLECTION)),
      );
      expect(cells).toStrictEqual([3, 16, 32, 2, 4, 8210]);
    });

    it("prints for a group with a failed process only the processes whose pass ran", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS, THIRD_THROWS);

      const { body, timing, variant } = processAt(run.processes, 3);
      const table = tableOf(run.lines, "# collection");
      expect(cellAt(table, "processes", body, timing, variant)).toBe("1");
    });
  });

  describe("when a process writes a reading and then exits 3", () => {
    it("counts it as failed, with that status in its error", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out], (process, call) =>
        call === 3 ? { status: 3, written: STEADY } : MEASURED(process, call),
      );

      const failed = keptLineOf(out, processAt(run.processes, 3), PROCESS_KEYS);
      expect({
        status: run.status,
        reading: property(failed, "reading"),
        error: property(failed, "error"),
      }).toStrictEqual({ status: 2, reading: null, error: expect.stringMatching(/\b3\b/u) });
    });
  });

  describe("--measure start", () => {
    it("prints for a body of known size the processes within its band, the bound on their share, the widest miss and the calls they ended at", async () => {
      const run = await variantsRun(
        [...START, "--rounds", "3"],
        writingFor(
          (process) => process.body === "object" && process.timing === "alone",
          [
            { reading: 41, callsPerSample: 16, flaggedPairs: 0 },
            { reading: 48, callsPerSample: 8, flaggedPairs: 1 },
            { reading: 48.5, callsPerSample: 16, flaggedPairs: 0 },
          ],
        ),
      );

      const table = tableOf(run.lines, "# start:");
      const cells = ["in band", "bound", "miss", "lowest", "median"].map((column) =>
        cellAt(table, column, "object", "alone", "16"),
      );
      expect([cells[0], cells[1], ...cells.slice(2).map(Number)]).toStrictEqual([
        "2 of 3",
        "13.54 %",
        8.5,
        8,
        16,
      ]);
    });

    it("prints for a body of no known size its lowest and highest reading in place of the share", async () => {
      const run = await variantsRun(
        [...START, "--rounds", "3"],
        writingFor(
          (process) => process.body === "array" && process.timing === "alone",
          [
            { reading: 8250, callsPerSample: 16, flaggedPairs: 0 },
            { reading: 8200, callsPerSample: 16, flaggedPairs: 0 },
            { reading: 8300, callsPerSample: 16, flaggedPairs: 0 },
          ],
        ),
      );

      const cell = cellAt(tableOf(run.lines, "# start:"), "in band", "array", "alone", "16");
      expect(numbersIn(cell)).toStrictEqual([8200, 8300]);
    });

    it.each(["in band", "lowest"])(
      "prints n/a under %s for a body of no known size whose every process failed",
      async (column) => {
        const run = await variantsRun([...START, "--rounds", "1"], (process, call) =>
          process.body === "array" && process.timing === "alone"
            ? { status: 1, written: { error: "RangeError: banana" } }
            : MEASURED(process, call),
        );

        const cell = cellAt(tableOf(run.lines, "# start:"), column, "array", "alone", "16");
        expect(cell).toBe(NOT_AVAILABLE);
      },
    );

    it("prints for a body of known size whose process read nothing the processes within its band out of all", async () => {
      const run = await variantsRun(
        [...START, "--rounds", "3"],
        writingFor(
          (process) => process.body === "object" && process.timing === "alone",
          [40, null, 40].map((reading) => ({ reading, callsPerSample: 16, flaggedPairs: 0 })),
        ),
      );

      const cell = cellAt(tableOf(run.lines, "# start:"), "in band", "object", "alone", "16");
      expect(cell).toBe("2 of 3");
    });
  });

  describe("--measure reading", () => {
    it("starts both readings' 1m variants, and no other, with a 1 MiB semi-space", async () => {
      const run = await variantsRun([...READING, "--rounds", "1"], READ_MEASURED);

      const flagged = run.processes.filter(({ flags }) => flags.includes(SEMI_SPACE_FLAG));
      expect(new Set(flagged.map(({ variant }) => variant))).toStrictEqual(
        new Set([`${HEAP_USED} 1m`, `${REPSET} 1m`]),
      );
    });

    it("runs the sample byte budgets on one body only", async () => {
      const run = await variantsRun([...READING, "--rounds", "1"], READ_MEASURED);

      const bodies = new Set(run.processes.map(({ body }) => body)).size;
      const bodiesOf = Map.groupBy(run.processes, ({ variant }) => variant);
      const budgets = run.processes.filter(
        ({ variant }) => new Set(bodiesOf.get(variant)?.map(({ body }) => body)).size < bodies,
      );
      expect(new Set(budgets.map(({ body }) => body)).size).toBe(1);
    });

    it("starts each round's processes (r - 1) / n of a 256 KiB young page along, rounded down to a whole 8-byte word", async () => {
      const run = await variantsRun([...READING, "--rounds", "3"], READ_MEASURED);

      const fills = [1, 2, 3].map((round) =>
        Array.from(new Set(processesOf(run.processes, round).map(({ fill }) => fill))),
      );
      expect(fills).toStrictEqual([[0], [87_376], [174_760]]);
    });

    it("prints for a body of known size the processes within its band, the bound on their share, the lowest and highest distance from its size, the calls the pass started and ended at, the median wall time and the highest peak", async () => {
      const run = await variantsRun(
        [...READING, "--rounds", "3"],
        readingFor("pairs", [
          {
            ...READ_STEADY,
            reading: 49_150,
            startCalls: 10,
            callsPerSample: 10,
            wallMs: 100,
            peakResidentBytes: 50 * MIB,
          },
          {
            ...READ_STEADY,
            reading: 49_400,
            startCalls: 10,
            callsPerSample: 5,
            wallMs: 300,
            peakResidentBytes: 70 * MIB,
          },
          {
            ...READ_STEADY,
            reading: 49_250,
            startCalls: 10,
            callsPerSample: 10,
            wallMs: 120,
            peakResidentBytes: 60 * MIB,
          },
        ]),
      );

      const table = tableOf(run.lines, "# reading:");
      const cell = (column: string) => cellAt(table, column, "pairs", "alone", REPSET);
      expect({
        inBand: cell("in band"),
        bound: cell("bound"),
        lowest: cell("low"),
        highest: cell("high"),
        started: numbersIn(cell("start")),
        ended: numbersIn(cell("end")),
        wall: cell("s"),
        peak: Number(cell("MiB")),
      }).toStrictEqual({
        inBand: "2 of 3",
        bound: "13.54 %",
        lowest: "-50",
        highest: "+200",
        started: [10],
        ended: [5, 10],
        wall: "0.1",
        peak: 70,
      });
    });

    it("prints +0 for a distance of exactly 0", async () => {
      const run = await variantsRun([...READING, "--rounds", "1"], READ_MEASURED);

      const table = tableOf(run.lines, "# reading:");
      const cells = ["low", "high"].map((column) =>
        cellAt(table, column, "pairs", "alone", REPSET),
      );
      expect(cells).toStrictEqual(["+0", "+0"]);
    });

    it("prints a median wall time of 10 s or more in whole seconds", async () => {
      const run = await variantsRun(
        [...READING, "--rounds", "1"],
        readingFor("pairs", [{ ...READ_STEADY, wallMs: 45_600 }]),
      );

      const table = tableOf(run.lines, "# reading:");
      expect(cellAt(table, "s", "pairs", "alone", REPSET)).toBe("46");
    });

    it("labels the processes timed first as timed", async () => {
      const run = await variantsRun([...READING, "--rounds", "1"], READ_MEASURED);

      const table = tableOf(run.lines, "# reading:");
      expect(cellAt(table, "in band", "pairs", "timed", REPSET)).toBe("1 of 1");
    });

    it("prints for a body of no known size its lowest and highest reading in place of the distances", async () => {
      const run = await variantsRun(
        [...READING, "--rounds", "3"],
        readingFor("past-young", [
          { ...READ_STEADY, reading: 8250 },
          { ...READ_STEADY, reading: 8200 },
          { ...READ_STEADY, reading: 8300 },
        ]),
      );

      const table = tableOf(run.lines, "# reading:");
      const cell = (column: string) => cellAt(table, column, "past-young", "alone", REPSET);
      expect(["in band", "bound", "low", "high"].map(cell)).toStrictEqual([
        "-",
        "-",
        "8200",
        "8300",
      ]);
    });

    it("keeps a process whose result lacks what its pass cost as failed", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const { reading, callsPerSample, flaggedPairs } = READ_STEADY;
      const isPairs = isAloneRepsetOf("pairs");

      const measured = await variantsRun(
        [...READING, "--rounds", "1", "--out", out],
        writingFor(isPairs, [{ reading, callsPerSample, flaggedPairs }], READ_STEADY),
      );

      const failed = measured.processes.find(isPairs);
      expect(
        failed === undefined ? undefined : keptLineOf(out, failed, PROCESS_KEYS),
      ).toStrictEqual(
        expect.objectContaining({
          reading: null,
          error: expect.any(String),
        }),
      );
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
    it("keeps one line per process, holding its round, body, timing, variant and what its pass read", async () => {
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
          measure: "collection",
          body: process.body,
          timing: process.timing,
          variant: process.variant,
          ...STEADY,
          error: null,
        },
      });
    });
  });

  describe("--from", () => {
    it.each([
      { field: "round", value: 0 },
      { field: "body", value: 7 },
      { field: "reading", value: "banana" },
      { field: "variant", value: "banana" },
      { field: "error", value: "banana" },
    ])(
      "returns 2 naming a kept file whose line holds a $field of $value",
      async ({ field, value }) => {
        const out = temporaryDir(DIR_PREFIX);
        await variantsRun(["--measure", "collection", "--rounds", "1", "--out", out]);
        const name = readdirSync(out).find((entry) => entry.endsWith(".jsonl")) ?? "";
        rewriteFirstKeptLine(join(out, name), { [field]: value });

        const kept = await variantsRun(["--from", out]);

        expect({
          status: kept.status,
          named: kept.errors.some((text) => text.includes(name)),
        }).toStrictEqual({ status: 2, named: true });
      },
    );
  });

  describe("when every try of every round ends at a high load", () => {
    it("moves every line under rejected/", async () => {
      const run = await loadedRun(
        { endLoads: [5], perRound: BODIES.length * TIMINGS.length * 2, prefix: DIR_PREFIX },
        (out, machine) =>
          variantsRun([...COLLECTION_ROUNDS, "--wait-quiet", "--out", out], MEASURED, machine),
      );

      expect({
        kept: keptLinesIn(run.out).length,
        rejected: keptLinesIn(join(run.out, "rejected")).length,
      }).toStrictEqual({ kept: 0, rejected: run.processes.length });
    });
  });

  describe("when a body's error names absolute paths", () => {
    it("keeps no absolute path in its line", async () => {
      const root = builtProject();
      const out = temporaryDir(DIR_PREFIX);

      await variantsRun(
        [...COLLECTION_ROUNDS, "--out", out],
        (process, call) => (call === 3 ? pathsError(root, process) : MEASURED(process, call)),
        { root },
      );

      expect(errorsWithPaths(out, root)).toStrictEqual({ errors: 1, absolute: [] });
    });
  });

  describe("when a process exits 1 after its body threw", () => {
    it("keeps its line with the body's error and no reading", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out], THIRD_THROWS);

      expect(keptLineOf(out, processAt(run.processes, 3), PROCESS_KEYS)).toStrictEqual(
        expect.objectContaining({ reading: null, error: "RangeError: banana" }),
      );
    });

    it("returns 2 naming its round, body, timing and variant", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS, THIRD_THROWS);

      const failed = processAt(run.processes, 3);
      expect({
        status: run.status,
        named: run.errors.some(
          (text) =>
            wordsInOrder("round", 1).test(text) &&
            [failed.body, failed.timing, failed.variant].every((word) => text.includes(word)),
        ),
      }).toStrictEqual({ status: 2, named: true });
    });
  });
});

describe("runBuiltProcess", () => {
  it(
    "writes for start's variant a reading and the calls, at most its start, the pass ended at",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const { end, written } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({
          round: 1,
          measure: "start",
          body: "object",
          timing: "alone",
          variant: "4",
          fill: 0,
          flags: [],
          readingPath,
        }),
      );

      const reading = property(written, "reading");
      const calls = property(written, "callsPerSample");
      expect({
        end,
        reading: typeof reading === "number" && Number.isFinite(reading),
        calls: Number.isInteger(calls) && Number(calls) >= 1 && Number(calls) <= 4,
      }).toStrictEqual({
        end: { status: 0, signal: null },
        reading: true,
        calls: true,
      });
    },
  );

  it(
    "writes for reading's heap-used variant after a filler a reading, the calls the pass started and ended at, its wall time and the process's peak",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const { end, written } = await builtReading(DIR_PREFIX, async (readingPath) =>
        runBuiltProcess({
          round: 1,
          measure: "reading",
          body: "pairs",
          timing: "alone",
          variant: HEAP_USED,
          fill: 4096,
          flags: [],
          readingPath,
        }),
      );

      const [reading, startCalls, calls, wallMs, peak] = [
        "reading",
        "startCalls",
        "callsPerSample",
        "wallMs",
        "peakResidentBytes",
      ].map((key) => property(written, key));
      expect({
        end,
        reading: typeof reading === "number" && Number.isFinite(reading),
        calls:
          Number.isInteger(calls) &&
          Number(calls) >= 1 &&
          Number.isInteger(startCalls) &&
          Number(startCalls) >= Number(calls) &&
          Number(startCalls) <= 64,
        wallMs: Number(wallMs) > 0,
        peak: Number(peak) > 10 * MIB && Number(peak) < 10_000 * MIB,
      }).toStrictEqual({
        end: { status: 0, signal: null },
        reading: true,
        calls: true,
        wallMs: true,
        peak: true,
      });
    },
  );
});

describe("budgetsAround", () => {
  it.each([
    { why: "none above", budgets: new Map([["1MB", 1_000_000]]) },
    { why: "none below", budgets: new Map([["32MB", 32_000_000]]) },
  ])("throws naming the sample bytes when the budgets hold $why them", ({ budgets }) => {
    expect(() => budgetsAround(budgets, 16_000_000)).toThrow(/\b16000000\b/u);
  });
});
