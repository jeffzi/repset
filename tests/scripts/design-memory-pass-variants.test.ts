import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { READING_BODIES } from "../../scripts/design/memory/memory-pass-bodies.js";
import {
  bandOf,
  type PassProcess,
  runBuiltProcess,
  runMemoryPassVariants,
} from "../../scripts/design/memory/memory-pass-variants.js";
import { budgetsAround } from "../../scripts/design/memory/pass-start.js";
import { property } from "../../src/utils.js";
import { cellAt, tableOf } from "../helpers/contest-scripts.js";
import { builtProject, fakeClock } from "../helpers/design-series.js";
import { fakeMachine, type Machine, QUIET } from "../helpers/round-series.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const DIR_PREFIX = "design-memory-pass-variants-";

const REPSET = "repset";

const NO_COLLECTION = "no-collection";

/** The processes one round of `collection` runs: five bodies, two timings, two variants. */
const COLLECTION_PROCESSES = 20;

const COLLECTION_ROUNDS = ["--measure", "collection", "--rounds", "2"];

const START = ["--measure", "start"];

const READING = ["--measure", "reading"];

const HEAP_USED = "heap-used";

/** The flag that starts a process with a 1 MiB young-generation semi-space. */
const SEMI_SPACE_FLAG = "--max-semi-space-size=1";

/** The variants every body and timing of `reading` runs: each reading, again at a 1 MiB semi-space. */
const READING_VARIANTS = [HEAP_USED, `${HEAP_USED} 1m`, REPSET, `${REPSET} 1m`];

const MIB = 1024 * 1024;

/** A hundred rounds of every body, timing and variant, each a fake process, on a slow CI runner. */
const HUNDRED_ROUNDS_TIMEOUT_MS = 60_000;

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

/** How a fake process ends: its exit status and what it wrote to its reading path, if anything. */
interface Ending {
  status: number;
  written?: object;
}

/** What the process numbered `call` from 1 over the run does. */
type Behavior = (process: PassProcess, call: number) => Ending;

const MEASURED: Behavior = () => ({ status: 0, written: STEADY });

/** A behavior whose third process exits 1 after its body threw `banana`, the rest measured. */
const THIRD_THROWS: Behavior = (process, call) =>
  call === 3 ? { status: 1, written: { error: "RangeError: banana" } } : MEASURED(process, call);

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

/** Writes `byRound` from round 1 for `body`'s alone `repset` processes, {@link READ_STEADY} for the rest. */
function readingFor(body: string, byRound: readonly ReadingWritten[]): Behavior {
  return writingFor(
    (process) => process.body === body && process.timing === "alone" && process.variant === REPSET,
    byRound,
    READ_STEADY,
  );
}

/** Runs the script on a fake runner and `machine`, a quiet clock by default; returns status, lines, errors and processes. */
async function variantsRun(
  args: readonly string[],
  behavior: Behavior = MEASURED,
  machine: Machine = {},
) {
  const processes: PassProcess[] = [];
  const lines: string[] = [];
  const errors: string[] = [];
  const status = await runMemoryPassVariants(args, {
    runProcess: (process: PassProcess) => {
      processes.push(process);
      machine.afterProcess?.();
      const ending = behavior(process, processes.length);
      if (ending.written !== undefined) {
        writeFileSync(process.readingPath, JSON.stringify(ending.written));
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
async function loadedRun(endLoads: readonly number[], extra: readonly string[]) {
  const machine = fakeMachine(endLoads, COLLECTION_PROCESSES);
  const out = temporaryDir(DIR_PREFIX);
  const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out, ...extra], MEASURED, {
    clock: machine.clock,
    afterProcess: machine.afterProcess,
  });
  return { ...run, out };
}

/** The process numbered `call` from 1 over the run. */
function processAt(processes: readonly PassProcess[], call: number): PassProcess {
  const process = processes[call - 1];
  if (process === undefined) throw new Error(`expected a process numbered ${call}`);
  return process;
}

/** The processes of `round`. */
function processesOf(processes: readonly PassProcess[], round: number): PassProcess[] {
  return processes.filter((process) => process.round === round);
}

/** Every line kept in the `.jsonl` files directly under `dir`, each parsed. */
function keptLinesIn(dir: string): unknown[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => readFileSync(join(dir, name), "utf8").trimEnd().split("\n"))
    .map((line): unknown => JSON.parse(line));
}

/** The line kept in `dir` for `process`'s round, body, timing and variant. */
function keptLineOf(dir: string, process: PassProcess): unknown {
  return keptLinesIn(dir).find((line) =>
    (["round", "body", "timing", "variant"] as const).every(
      (key) => property(line, key) === process[key],
    ),
  );
}

/** The distinct values `key` takes over `processes`, sorted. */
function distinct(processes: readonly PassProcess[], key: "body" | "timing" | "variant"): string[] {
  return [...new Set(processes.map((process) => process[key]))].toSorted();
}

/** The bytes per call of `reading`'s body `name`, `null` when it has no known size. */
function bodySize(name: string): number | null {
  return READING_BODIES.find((body) => body.name === name)?.bytesPerCall ?? null;
}

/** The numbers a cell holds, in the order printed. */
function numbersIn(cell: string | undefined): number[] {
  return (cell?.match(/\d+(?:\.\d+)?/gu) ?? []).map(Number);
}

describe("runMemoryPassVariants", () => {
  describe("--measure collection", () => {
    it("runs one process per body, timing and variant each round", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS);

      const rounds = [1, 2].map((round) => processesOf(run.processes, round));
      expect({
        processes: rounds.map((processes) => processes.length),
        distinct: rounds.map(
          (processes) =>
            new Set(processes.map(({ body, timing, variant }) => `${body} ${timing} ${variant}`))
              .size,
        ),
        bodies: distinct(run.processes, "body").length,
        timings: distinct(run.processes, "timing"),
        variants: distinct(run.processes, "variant"),
      }).toStrictEqual({
        processes: [COLLECTION_PROCESSES, COLLECTION_PROCESSES],
        distinct: [COLLECTION_PROCESSES, COLLECTION_PROCESSES],
        bodies: 5,
        timings: ["after-timing", "alone"],
        variants: [NO_COLLECTION, REPSET],
      });
    });

    it("alternates the variants' order by round, for each body and timing", async () => {
      const run = await variantsRun(["--measure", "collection", "--rounds", "3"]);

      const { body, timing } = processAt(run.processes, 1);
      const orders = [1, 2, 3].map((round) =>
        processesOf(run.processes, round)
          .filter((process) => process.body === body && process.timing === timing)
          .map(({ variant }) => variant),
      );
      const [first = []] = orders;
      expect({ variants: new Set(first).size, orders }).toStrictEqual({
        variants: 2,
        orders: [first, first.toReversed(), first],
      });
    });

    it.each([
      { timing: "alone", printed: [3, 16, 32, 2, 4, 8250] },
      { timing: "after-timing", printed: [3, 64, 64, 0, 0, 40] },
    ])(
      "prints for $timing the processes, the calls they ended at, those under 64, the flagged pairs and the median bytes",
      async ({ timing, printed }) => {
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
              { reading: 8250, callsPerSample: 32, flaggedPairs: 1 },
            ],
          ),
        );

        const table = tableOf(run.lines, "# collection");
        const cells = ["processes", "lowest", "median", "under 64", "flagged", "bytes"].map(
          (column) => Number(cellAt(table, column, "array", timing, NO_COLLECTION)),
        );
        expect(cells).toStrictEqual(printed);
      },
    );

    it("prints for a group with a failed process only the processes whose pass ran, and the median bytes of their readings", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS, THIRD_THROWS);

      const { body, timing, variant } = processAt(run.processes, 3);
      const table = tableOf(run.lines, "# collection");
      const cells = ["processes", "bytes"].map((column) =>
        Number(cellAt(table, column, body, timing, variant)),
      );
      expect(cells).toStrictEqual([1, STEADY.reading]);
    });
  });

  describe("--measure start", () => {
    it("runs one process per body, timing and start each round, from 1, 4, 16 and 64 by default", async () => {
      const run = await variantsRun([...START, "--rounds", "1"]);

      expect({
        processes: run.processes.length,
        distinct: new Set(
          run.processes.map(({ body, timing, variant }) => `${body} ${timing} ${variant}`),
        ).size,
        starts: distinct(run.processes, "variant"),
      }).toStrictEqual({ processes: 40, distinct: 40, starts: ["1", "16", "4", "64"] });
    });

    it("runs from the starts --starts lists", async () => {
      const run = await variantsRun([...START, "--rounds", "1", "--starts", "2,8"]);

      expect(distinct(run.processes, "variant")).toStrictEqual(["2", "8"]);
    });

    it.each(["0", "2.5", "banana", "8"])(
      "returns 2 naming --starts for 8,%s, before any process",
      async (start) => {
        const run = await variantsRun([...START, "--starts", `8,${start}`]);

        expect({
          status: run.status,
          processes: run.processes.length,
          named: run.errors.some((text) => text.includes("--starts")),
        }).toStrictEqual({ status: 2, processes: 0, named: true });
      },
    );

    it("prints for a body of known size the processes within its band, the bound on their share, the widest miss and the calls they ended at", async () => {
      const run = await variantsRun(
        [...START, "--rounds", "3", "--starts", "16"],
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
        [...START, "--rounds", "3", "--starts", "16"],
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

    it.each([
      { readings: [0, 40, 40], inBand: "2 of 3" },
      { readings: [40, null, 40], inBand: "2 of 3" },
    ])(
      "prints for a body of known size read as $readings $inBand processes within its band",
      async ({ readings, inBand }) => {
        const run = await variantsRun(
          [...START, "--rounds", "3", "--starts", "16"],
          writingFor(
            (process) => process.body === "object" && process.timing === "alone",
            readings.map((reading) => ({ reading, callsPerSample: 16, flaggedPairs: 0 })),
          ),
        );

        const cell = cellAt(tableOf(run.lines, "# start:"), "in band", "object", "alone", "16");
        expect(cell).toBe(inBand);
      },
    );
  });

  describe("--measure reading", () => {
    it("runs a heap-used and a repset variant for every body and timing, again in processes started with a 1 MiB semi-space", async () => {
      const run = await variantsRun([...READING, "--rounds", "1"], READ_MEASURED);

      const groups = Map.groupBy(run.processes, ({ body, timing }) => `${body} ${timing}`);
      expect({
        timings: distinct(run.processes, "timing"),
        everyGroup: [...groups.values()].every((group) =>
          READING_VARIANTS.every((variant) => group.some((process) => process.variant === variant)),
        ),
        semiSpace: run.processes.every(
          (process) => process.flags.includes(SEMI_SPACE_FLAG) === process.variant.endsWith(" 1m"),
        ),
      }).toStrictEqual({ timings: ["after-timing", "alone"], everyGroup: true, semiSpace: true });
    });

    it("reads one body with repset at several sample byte budgets", async () => {
      const run = await variantsRun([...READING, "--rounds", "1"], READ_MEASURED);

      const budgets = run.processes.filter(
        (process) => !READING_VARIANTS.includes(process.variant),
      );
      expect({
        bodies: distinct(budgets, "body").length,
        repset: budgets.every((process) => process.variant.startsWith(`${REPSET} `)),
        several: distinct(budgets, "variant").length >= 3,
      }).toStrictEqual({ bodies: 1, repset: true, several: true });
    });

    it("starts each round's processes at one place on a 256 KiB young page, spread evenly across it by round", async () => {
      const run = await variantsRun([...READING, "--rounds", "4"], READ_MEASURED);

      const fills = [1, 2, 3, 4].map((round) =>
        Array.from(new Set(processesOf(run.processes, round).map(({ fill }) => fill))),
      );
      expect(fills).toStrictEqual([[0], [65_536], [131_072], [196_608]]);
    });

    it("rounds each round's place down to a whole 8-byte word", async () => {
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
            wallMs: 200,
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
        wall: "0.2",
        peak: 70,
      });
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

    it("keeps a process whose result lacks what its pass cost as failed, and prints it the same with --from", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const { reading, callsPerSample, flaggedPairs } = READ_STEADY;
      const measured = await variantsRun(
        [...READING, "--rounds", "1", "--out", out],
        writingFor(
          (process) =>
            process.body === "pairs" && process.timing === "alone" && process.variant === REPSET,
          [{ reading, callsPerSample, flaggedPairs }],
          READ_STEADY,
        ),
      );
      const failed = measured.processes.find(
        (process) =>
          process.body === "pairs" && process.timing === "alone" && process.variant === REPSET,
      );

      const kept = await variantsRun(["--from", out]);

      expect({
        line: failed === undefined ? undefined : keptLineOf(out, failed),
        lines: kept.lines,
      }).toStrictEqual({
        line: expect.objectContaining({
          reading: null,
          error: "the process exited 0 without a reading",
        }),
        lines: measured.lines,
      });
    });

    it("prints from a kept directory with --from the same lines, running no process", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measured = await variantsRun(
        [...READING, "--rounds", "1", "--out", out],
        READ_MEASURED,
      );

      const kept = await variantsRun(["--from", out]);

      expect({
        measured: measured.status,
        status: kept.status,
        processes: kept.processes.length,
        lines: kept.lines,
      }).toStrictEqual({ measured: 0, status: 0, processes: 0, lines: measured.lines });
    });
  });

  it.each([
    { measure: "collection", extra: [] },
    { measure: "start", extra: ["--starts", "64"] },
    { measure: "reading", extra: [] },
  ])(
    "prints no line longer than 100 characters for $measure",
    { timeout: HUNDRED_ROUNDS_TIMEOUT_MS },
    async ({ measure, extra }) => {
      const run = await variantsRun(
        ["--measure", measure, "--rounds", "100", ...extra],
        (process) => {
          const calls = process.round % 2 === 0 ? 64 : 1;
          return {
            status: 0,
            written: {
              reading: measure === "reading" ? (bodySize(process.body) ?? 99_999_999) : 123_456.789,
              callsPerSample: measure === "reading" ? calls : 64,
              flaggedPairs: 12_345,
              startCalls: calls,
              wallMs: 999_499,
              peakResidentBytes: 9999 * MIB,
            },
          };
        },
      );

      expect({
        status: run.status,
        long: run.lines.filter((line) => line.length > 100),
      }).toStrictEqual({ status: 0, long: [] });
    },
  );

  it("returns 2 naming bun and its missing heap reading when bun is asked for, before any process", async () => {
    const run = await variantsRun([...COLLECTION_ROUNDS, "--runtime", "node,bun"]);

    expect({
      status: run.status,
      processes: run.processes.length,
      named: run.errors.some((text) => text.includes("bun") && text.includes("heap")),
    }).toStrictEqual({ status: 2, processes: 0, named: true });
  });

  it("returns 2 naming an unknown measure before any process", async () => {
    const run = await variantsRun(["--measure", "banana"]);

    expect({
      status: run.status,
      processes: run.processes.length,
      named: run.errors.some((text) => text.includes("banana")),
    }).toStrictEqual({ status: 2, processes: 0, named: true });
  });

  it("returns 2 listing the table names when --table names no table, running no process", async () => {
    const run = await variantsRun([...COLLECTION_ROUNDS, "--table", "banana"]);

    expect({
      status: run.status,
      processes: run.processes.length,
      listed: run.errors.some((text) =>
        ["collection", "start", "reading"].every((name) => text.includes(name)),
      ),
    }).toStrictEqual({ status: 2, processes: 0, listed: true });
  });

  describe("--out", () => {
    it("keeps one line per process, holding its round, body, timing, variant and what its pass read", async () => {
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
          measure: "collection",
          body: process.body,
          timing: process.timing,
          variant: process.variant,
          ...STEADY,
          error: null,
        },
      });
    });

    it("prints from the kept lines with --from the same lines, running no process, and exits 0 though a process failed", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await variantsRun([...COLLECTION_ROUNDS, "--out", out], THIRD_THROWS);

      const kept = await variantsRun(["--from", out]);

      expect({
        measured: measuredRun.status,
        status: kept.status,
        processes: kept.processes.length,
        lines: kept.lines,
      }).toStrictEqual({ measured: 2, status: 0, processes: 0, lines: measuredRun.lines });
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
          measure: "collection",
          body: first.body,
          timing: first.timing,
          variant: first.variant,
          ...STEADY,
          error: null,
        },
        rounds: [1, 2],
        lines: 2 * COLLECTION_PROCESSES,
      });
    });
  });

  it("runs with --resume only the rounds after the last accepted one, keeping one line per process", async () => {
    const root = builtProject();
    const out = temporaryDir(DIR_PREFIX);
    await variantsRun(
      [...COLLECTION_ROUNDS, "--out", out],
      (process, call) => {
        if (call === COLLECTION_PROCESSES + 2) throw new Error("banana cannot start");
        return MEASURED(process, call);
      },
      { root },
    );

    const run = await variantsRun([...COLLECTION_ROUNDS, "--out", out, "--resume"], MEASURED, {
      root,
    });

    expect({
      status: run.status,
      rounds: [...new Set(run.processes.map(({ round }) => round))],
      kept: keptLinesIn(out).length,
    }).toStrictEqual({ status: 0, rounds: [2], kept: 2 * COLLECTION_PROCESSES });
  });

  describe("when a process exits 1 after its body threw", () => {
    it("runs every later process and returns 2 naming its round, body, timing and variant", async () => {
      const run = await variantsRun(COLLECTION_ROUNDS, THIRD_THROWS);

      const failed = processAt(run.processes, 3);
      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some(
          (text) =>
            wordsInOrder("round", 1).test(text) &&
            [failed.body, failed.timing, failed.variant].every((word) => text.includes(word)),
        ),
      }).toStrictEqual({ status: 2, processes: 2 * COLLECTION_PROCESSES, named: true });
    });
  });
});

describe("runBuiltProcess", () => {
  it.each([
    { measure: "collection", body: "zero", timing: "after-timing", variant: NO_COLLECTION },
    { measure: "start", body: "object", timing: "alone", variant: "4" },
  ] as const)(
    "writes for $measure's $variant variant a reading and the calls, at most its start, the pass ended at",
    { timeout: SPAWN_TIMEOUT_MS },
    async ({ measure, body, timing, variant }) => {
      const readingPath = join(temporaryDir(DIR_PREFIX), "reading.json");

      const end = await runBuiltProcess({
        round: 1,
        measure,
        body,
        timing,
        variant,
        fill: 0,
        flags: [],
        readingPath,
      });

      const written: unknown = JSON.parse(readFileSync(readingPath, "utf8"));
      const reading = property(written, "reading");
      const calls = property(written, "callsPerSample");
      const flagged = property(written, "flaggedPairs");
      const start = measure === "start" ? Number(variant) : 64;
      expect({
        end,
        reading: typeof reading === "number" && Number.isFinite(reading),
        calls: Number.isInteger(calls) && Number(calls) >= 1 && Number(calls) <= start,
        flagged: Number.isInteger(flagged) && Number(flagged) >= 0,
      }).toStrictEqual({
        end: { status: 0, signal: null },
        reading: true,
        calls: true,
        flagged: true,
      });
    },
  );

  it(
    "writes for reading's heap-used variant after a filler a reading, the calls the pass started and ended at, its wall time and the process's peak",
    { timeout: SPAWN_TIMEOUT_MS },
    async () => {
      const readingPath = join(temporaryDir(DIR_PREFIX), "reading.json");

      const end = await runBuiltProcess({
        round: 1,
        measure: "reading",
        body: "pairs",
        timing: "alone",
        variant: HEAP_USED,
        fill: 4096,
        flags: [],
        readingPath,
      });

      const written: unknown = JSON.parse(readFileSync(readingPath, "utf8"));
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
        peak: Number(peak) > 0,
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

describe("bandOf", () => {
  it.each([
    { size: 40, band: 8 },
    { size: 10_000, band: 20 },
  ])("is $band bytes per call for a body of $size", ({ size, band }) => {
    expect(bandOf(size)).toBe(band);
  });
});

describe("budgetsAround", () => {
  it.each([
    { why: "none above", budgets: new Map([["1MB", 1_000_000]]) },
    { why: "none below", budgets: new Map([["32MB", 32_000_000]]) },
  ])("throws naming the sample bytes when the budgets hold $why them", ({ budgets }) => {
    expect(() => budgetsAround(budgets, 16_000_000)).toThrow(/\b16000000\b/u);
  });
});
