import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type AwaitProcess,
  runBuiltRepset,
  runTopLevelAwait,
} from "../../scripts/design/timing/top-level-await.js";
import { property } from "../../src/utils.js";
import { cellAt, tableOf } from "../helpers/contest-scripts.js";
import { builtProject, fakeClock } from "../helpers/design-series.js";
import { flatStats, measured, reportOf } from "../helpers/report-results.js";
import {
  afterHeader,
  compressMatching,
  fakeMachine,
  type Machine,
  QUIET,
} from "../helpers/round-series.js";
import { SPAWN_TIMEOUT_MS } from "../helpers/spawn-limits.js";
import { temporaryDir } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const DIR_PREFIX = "design-top-level-await-";

/**
 * The three bodies both bench files register, each scaled so a body's readings never fall near
 * another's.
 */
const BODY_SCALES = { each: 1, inlined: 10, "square-roots": 1000 } as const;

type Body = keyof typeof BODY_SCALES;

const BODIES: readonly Body[] = ["each", "inlined", "square-roots"];

const SEVEN_ROUNDS = ["--rounds", "7"];

const NODE = ["--runtime", "node"];

/** What a fake process reads for a body of scale 1 in `round` from `file`, in ns per call. */
type Reading = (round: number, file: AwaitProcess["file"]) => number;

/** A reading that differs from round to round and from file to file. */
const VARIED: Reading = (round, file) => 100 + round + (file === "waiting" ? 3 : 0);

/**
 * The power of 1.01 the waiting file reads over the plain one, per round from 1: one round reads
 * faster.
 */
const RATIO_POWERS = [4, -1, 7, 2, 6, 3, 5] as const;

/**
 * The plain file reads 100 plus 10 per round; the waiting file reads that times 1.01^k, `k` from
 * `RATIO_POWERS`.
 */
const RATIO_READING: Reading = (round, file) => {
  const plain = 100 + 10 * round;
  return file === "plain" ? plain : plain * 1.01 ** (RATIO_POWERS[round - 1] ?? 0);
};

/**
 * The waiting file's readings per round from 1: two of them more than 10 % above its fastest, one
 * at 10 %.
 */
const WAITING_SLOW = [100, 100, 100, 100, 110, 111, 115] as const;

/** The plain file reads 112 every round, slow only against the waiting file's fastest process. */
const SLOW_READING: Reading = (round, file) =>
  file === "plain" ? 112 : (WAITING_SLOW[round - 1] ?? 100);

/** The report one process writes, each body reading `reading` times its scale. */
function reportText(process: AwaitProcess, reading: Reading): string {
  const results = BODIES.map((body) =>
    measured(
      body,
      process.runtime,
      flatStats(BODY_SCALES[body] * reading(process.round, process.file)),
    ),
  );
  return JSON.stringify(reportOf(results, { runtimes: [process.runtime] }));
}

/** Runs the script on a fake runner and machine; returns status, lines, errors and processes. */
async function compared(
  args: readonly string[],
  {
    reading = VARIED,
    fails = () => false,
    machine = {},
  }: { reading?: Reading; fails?: (process: AwaitProcess) => boolean; machine?: Machine } = {},
) {
  const processes: AwaitProcess[] = [];
  const lines: string[] = [];
  const errors: string[] = [];
  const status = await runTopLevelAwait(args, {
    runProcess: (process: AwaitProcess) => {
      processes.push(process);
      machine.afterProcess?.();
      writeFileSync(process.reportPath, reportText(process, reading));
      return { status: fails(process) ? 1 : 0, signal: null };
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

/** Runs seven rounds on Node into a fresh --out, then `extra`; the rounds end at `endLoads`. */
async function loadedRun(endLoads: readonly number[], extra: readonly string[]) {
  const machine = fakeMachine(endLoads, 2);
  const out = temporaryDir(DIR_PREFIX);
  const run = await compared([...SEVEN_ROUNDS, ...NODE, "--out", out, ...extra], {
    machine: { clock: machine.clock, afterProcess: machine.afterProcess },
  });
  return { ...run, out };
}

/** The cell under `column` of the table headed `title`, in the row whose first cells are `keys`. */
function cellOf(
  lines: readonly string[],
  title: string,
  column: string,
  ...keys: string[]
): string | undefined {
  return cellAt(tableOf(lines, title), column, ...keys);
}

/** The lines that hold more than whitespace. */
function nonEmpty(lines: readonly string[]): string[] {
  return lines.filter((line) => line.trim() !== "");
}

describe("runTopLevelAwait", () => {
  it("runs one process per file and runtime each round, on node and bun by default", async () => {
    const run = await compared(["--rounds", "2"]);

    expect(
      run.processes.map(({ round, runtime, file }) => `${round} ${runtime} ${file}`).toSorted(),
    ).toStrictEqual(
      [1, 2].flatMap((round) =>
        ["bun", "node"].flatMap((runtime) =>
          ["plain", "waiting"].map((file) => `${round} ${runtime} ${file}`),
        ),
      ),
    );
  });

  it("runs 12 rounds by default", async () => {
    const run = await compared(NODE);

    expect(new Set(run.processes.map(({ round }) => round)).size).toBe(12);
  });

  it("alternates the files' order by round, for each runtime", async () => {
    const run = await compared(["--rounds", "3"]);

    const orders = ["node", "bun"].map((runtime) =>
      [1, 2, 3].map((round) =>
        run.processes
          .filter((process) => process.runtime === runtime && process.round === round)
          .map(({ file }) => file),
      ),
    );
    expect({
      files: orders.map(([first = []]) => new Set(first).size),
      orders,
    }).toStrictEqual({
      files: [2, 2],
      orders: orders.map(([first = []]) => [first, first.toReversed(), first]),
    });
  });

  it("runs 100 rounds, printing no line longer than 100 characters", async () => {
    const run = await compared(["--rounds", "100"], {
      reading: (round, file) => 123_456.789 * (1 + round / 100) * (file === "plain" ? 1 : 1.5),
    });

    expect({
      status: run.status,
      processes: run.processes.length,
      long: run.lines.filter((line) => line.length > 100),
    }).toStrictEqual({ status: 0, processes: 400, long: [] });
  });

  describe.each([
    { problem: "--rounds is over 100", given: ["--rounds", "101"], named: "--rounds" },
    { problem: "the runtime is unknown", given: ["--runtime", "banana"], named: "banana" },
  ])("when $problem", ({ given, named }) => {
    it(`returns 2 naming ${named} before any process`, async () => {
      const run = await compared(given);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) => text.includes(named)),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });
  });

  describe("the processes table", () => {
    it.each([
      { file: "plain", median: 140 },
      { file: "waiting", median: 142.814 },
    ])(
      "prints the $file file's median over rounds of each body's reading",
      async ({ file, median }) => {
        const run = await compared([...SEVEN_ROUNDS, ...NODE], { reading: RATIO_READING });

        const cell = cellOf(run.lines, "# processes", "median", "each", "node", file);
        expect(Number(cell)).toBeCloseTo(median, 1);
      },
    );

    it.each([
      { file: "plain", slow: "7" },
      { file: "waiting", slow: "2" },
    ])(
      "counts $slow of the $file file's processes more than 10 % above the body's fastest over both files",
      async ({ file, slow }) => {
        const run = await compared([...SEVEN_ROUNDS, ...NODE], { reading: SLOW_READING });

        expect(cellOf(run.lines, "# processes", "slow", "inlined", "node", file)).toBe(slow);
      },
    );
  });

  describe("the estimates table", () => {
    it("prints the Hodges–Lehmann ratio of the waiting file over the plain one, its high bound, level, p and slower rounds", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], { reading: RATIO_READING });

      expect(
        ["ratio", "high", "level", "p", "slower"].map((column) =>
          cellOf(run.lines, "# estimates", column, "square-roots", "node"),
        ),
      ).toStrictEqual(["+4.06 %", "+7.21 %", "98.3 %", "0.0313", "6 of 7"]);
    });

    it("counts a round the two files read alike as not slower", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], {
        reading: (round, file) => (file === "waiting" && round > 1 ? 1.01 : 1) * (100 + round),
      });

      expect(cellOf(run.lines, "# estimates", "slower", "square-roots", "node")).toBe("6 of 7");
    });

    it.each([
      { runtimes: NODE, level: "98.3 %" },
      { runtimes: [], level: "99.2 %" },
    ])(
      "sets the level at 1 less 0.05 over the bodies times the runtimes: $level",
      async ({ runtimes, level }) => {
        const run = await compared(["--rounds", "12", ...runtimes]);

        expect(cellOf(run.lines, "# estimates", "level", "each", "node")).toBe(level);
      },
    );
  });

  describe("the rounds table", () => {
    it("prints the rounds run, the margin, the half-width reached and the fewest rounds that fit the margin", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], { reading: RATIO_READING });

      expect(
        ["rounds", "margin", "half-width", "needed"].map((column) =>
          cellOf(run.lines, "# rounds each", column, "square-roots", "node"),
        ),
      ).toStrictEqual(["7", "1.00 %", "4.10 %", "118"]);
    });
  });

  it("prints with each --table name a part of the full tables, the parts together making all of them", async () => {
    /** The non-empty lines the script prints after its header given `args` and a fresh --out. */
    async function tablesPrinted(args: readonly string[]): Promise<string[]> {
      const out = temporaryDir(DIR_PREFIX);
      const run = await compared([...args, "--out", out]);
      return nonEmpty(afterHeader(run.lines, out));
    }
    const args = [...SEVEN_ROUNDS, ...NODE];

    const parts = await Promise.all(
      ["processes", "estimates", "rounds"].map((name) => tablesPrinted([...args, "--table", name])),
    );

    const full = await tablesPrinted(args);
    expect(parts.flat().toSorted()).toStrictEqual(full.toSorted());
  });

  describe("when --table names no table", () => {
    it("returns 2 listing the table names before any process", async () => {
      const run = await compared(["--table", "banana"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        listed: run.errors.some((text) =>
          ["processes", "estimates", "rounds"].every((name) => text.includes(name)),
        ),
      }).toStrictEqual({ status: 2, processes: 0, listed: true });
    });
  });

  describe("when a process fails", () => {
    it("returns 2 naming its round and file, running no later process", async () => {
      const run = await compared([...SEVEN_ROUNDS, ...NODE], {
        fails: ({ round, file }) => round === 2 && file === "waiting",
      });

      expect({
        status: run.status,
        last: run.processes.at(-1)?.round,
        lastFile: run.processes.at(-1)?.file,
        named: run.errors.some(
          (text) => wordsInOrder("round", 2).test(text) && text.includes("waiting"),
        ),
      }).toStrictEqual({ status: 2, last: 2, lastFile: "waiting", named: true });
    });
  });

  describe("--out and --from", () => {
    it("prints from the kept reports the same lines, running no process", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await compared([...SEVEN_ROUNDS, ...NODE, "--out", out], {
        reading: RATIO_READING,
      });

      const kept = await compared(["--from", out]);

      expect({
        status: kept.status,
        processes: kept.processes.length,
        lines: kept.lines,
      }).toStrictEqual({ status: 0, processes: 0, lines: measuredRun.lines });
    });

    it("prints from kept reports compressed for publishing the same lines", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await compared([...SEVEN_ROUNDS, ...NODE, "--out", out], {
        reading: RATIO_READING,
      });
      compressMatching(out, /^round-\d+-(?:node|bun)-(?:plain|waiting)\.json$/u);

      const kept = await compared(["--from", out]);

      expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
        status: 0,
        lines: measuredRun.lines,
      });
    });
  });

  describe("with --wait-quiet, when a round ends with the load at 2.0", () => {
    it("lists the rejected round with its start and end load after the header", async () => {
      const run = await loadedRun([2, QUIET], ["--wait-quiet"]);

      expect({
        status: run.status,
        listed: afterHeader(run.lines, run.out).some((line) =>
          wordsInOrder(1, "0.50", "2.00").test(line),
        ),
      }).toStrictEqual({ status: 0, listed: true });
    });

    it("prints from the kept files the same lines, rejected round included", async () => {
      const run = await loadedRun([2, QUIET], ["--wait-quiet"]);

      const kept = await compared(["--from", run.out]);

      expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
        status: 0,
        lines: run.lines,
      });
    });
  });

  it("prints no line longer than 100 characters when rounds were rejected and lost", async () => {
    const run = await loadedRun([5, 6, 7, 2.5, QUIET], ["--wait-quiet"]);

    expect({
      status: run.status,
      long: run.lines.filter((line) => line.length > 100),
    }).toStrictEqual({ status: 0, long: [] });
  });

  it("runs with --resume only the rounds after the last accepted one", async () => {
    const root = builtProject();
    const out = temporaryDir(DIR_PREFIX);
    await compared([...SEVEN_ROUNDS, ...NODE, "--out", out], {
      machine: { root },
      fails: ({ round }) => round === 3,
    });

    const run = await compared([...SEVEN_ROUNDS, ...NODE, "--out", out, "--resume"], {
      machine: { root },
    });

    expect({
      status: run.status,
      rounds: [...new Set(run.processes.map(({ round }) => round))],
    }).toStrictEqual({ status: 0, rounds: [3, 4, 5, 6, 7] });
  });
});

/** The sorted ids of the results in the report at `path`, and whether each has a median above 0. */
function reportedBodies(path: string): { ids: string[]; timed: boolean } {
  const report: unknown = JSON.parse(readFileSync(path, "utf8"));
  const results = property(report, "results");
  const list: unknown[] = Array.isArray(results) ? results : [];
  return {
    ids: list.map((result) => String(property(result, "id"))).toSorted(),
    timed: list.every((result) => {
      const median = property(property(result, "time"), "median");
      return typeof median === "number" && median > 0;
    }),
  };
}

describe("runBuiltRepset", () => {
  it.each(["plain", "waiting"] as const)(
    "runs the %s bench file, whose report times each, inlined and square-roots",
    { timeout: SPAWN_TIMEOUT_MS },
    async (file) => {
      const dir = temporaryDir(DIR_PREFIX);
      const reportPath = join(dir, "report.json");

      const end = await runBuiltRepset({ round: 1, runtime: "node", file, reportPath });

      expect({ end, report: reportedBodies(reportPath) }).toStrictEqual({
        end: { status: 0, signal: null },
        report: { ids: ["each", "inlined", "square-roots"], timed: true },
      });
    },
  );
});
