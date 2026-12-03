import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CollectionDetector } from "../../dist/child.js";
import { type Case, DEFAULT_MIN_SAMPLES } from "../../dist/measure/measure.js";
import {
  countingFlaggedPairs,
  passReadingOf,
  settingsOf,
} from "../../scripts/design/memory/memory-pass-variants-child.js";
import {
  bandOf,
  type PassProcess,
  runBuiltProcess,
  runMemoryPassVariants,
} from "../../scripts/design/memory/memory-pass-variants.js";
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

/** What a process wrote when its pass measured: reading, calls it ended at, flagged pairs. */
interface Written {
  readonly reading: number | null;
  readonly callsPerSample: number;
  readonly flaggedPairs: number;
}

/** A pass that ended at its 64 starting calls, flagged nothing and read 40 bytes per call. */
const STEADY: Written = { reading: 40, callsPerSample: 64, flaggedPairs: 0 };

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

/** Writes `byRound` from round 1 for the processes `selected` picks, {@link STEADY} for the rest. */
function writingFor(
  selected: (process: PassProcess) => boolean,
  byRound: readonly Written[],
): Behavior {
  return (process) => ({
    status: 0,
    written: selected(process) ? (byRound[process.round - 1] ?? STEADY) : STEADY,
  });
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

  it.each([
    { measure: "collection", extra: [] },
    { measure: "start", extra: ["--starts", "64"] },
  ])("prints no line longer than 100 characters for $measure", async ({ measure, extra }) => {
    const run = await variantsRun(["--measure", measure, "--rounds", "100", ...extra], () => ({
      status: 0,
      written: { reading: 123_456.789, callsPerSample: 64, flaggedPairs: 12_345 },
    }));

    expect({
      status: run.status,
      long: run.lines.filter((line) => line.length > 100),
    }).toStrictEqual({ status: 0, long: [] });
  });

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
      listed: run.errors.some((text) => text.includes("collection") && text.includes("start")),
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
      const run = await loadedRun([2, QUIET], ["--wait-quiet"]);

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

      const end = await runBuiltProcess({ round: 1, measure, body, timing, variant, readingPath });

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
});

/** A detector builder whose detectors' `stop` returns `counts` in turn, across all it builds. */
function detectorCounting(counts: readonly number[]): () => Promise<CollectionDetector> {
  let next = 0;
  return () =>
    Promise.resolve({
      start: () => undefined,
      stop: () => counts[next++] ?? 0,
    });
}

describe("countingFlaggedPairs", () => {
  it("counts a pair flagged when its body sample or its empty sample counted a collection, passing each count on", async () => {
    const counts = [0, 0, 2, 0, 0, 1, 1, 1, 0, 0];
    const counting = countingFlaggedPairs(detectorCounting(counts));
    const detector = await counting.detector();

    const returned = counts.map(() => {
      detector.start();
      return detector.stop();
    });

    expect({ returned, flagged: counting.flaggedPairs() }).toStrictEqual({
      returned: counts,
      flagged: 3,
    });
  });
});

describe("bandOf", () => {
  it.each([
    { size: 40, band: 8 },
    { size: 10_000, band: 20 },
  ])("is $band bytes per call for a body of $size", ({ size, band }) => {
    expect(bandOf(size)).toBe(band);
  });
});

/** A collector that logs into `collections` each call as `minor` or `full`. */
function loggingCollector(collections: string[]): NodeJS.GCFunction {
  return (options?: NodeJS.GCOptions | boolean) => {
    collections.push(property(options, "type") === "minor" ? "minor" : "full");
    return Promise.resolve();
  };
}

describe("settingsOf", () => {
  it.each([
    { variant: REPSET, collected: ["minor", "full"] },
    { variant: NO_COLLECTION, collected: [] },
  ])(
    "collects before a sample of the collection pass as $collected for $variant",
    ({ variant, collected }) => {
      const collections: string[] = [];

      settingsOf("collection", variant).collect(loggingCollector(collections));

      expect(collections).toStrictEqual(collected);
    },
  );
});

/** A shared-state body that counts its calls, each allocating a small array. */
function countingBody(): { benchmark: Case<unknown>; calls: () => number } {
  let calls = 0;
  return {
    benchmark: {
      kind: "sharedState",
      setup: () => undefined,
      fn: () => {
        calls += 1;
        return Array.from({ length: 8 }, () => calls);
      },
    },
    calls: () => calls,
  };
}

describe("passReadingOf", () => {
  beforeEach(() => {
    vi.stubGlobal("gc", () => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { timing: "alone", timedFirst: false },
    { timing: "after-timing", timedFirst: true },
  ])(
    "for $timing, runs repset's timing of the body before the pass: $timedFirst",
    { timeout: SPAWN_TIMEOUT_MS },
    async ({ timing, timedFirst }) => {
      const body = countingBody();
      let callsBeforePass: number | undefined;

      await passReadingOf(body.benchmark, timing, {
        collect: () => {
          callsBeforePass ??= body.calls();
        },
        startCalls: 1,
      });

      expect({
        passRan: callsBeforePass !== undefined,
        timedFirst: (callsBeforePass ?? 0) >= DEFAULT_MIN_SAMPLES,
      }).toStrictEqual({ passRan: true, timedFirst });
    },
  );
});
