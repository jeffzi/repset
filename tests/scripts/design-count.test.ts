import { readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runCount } from "../../scripts/design/contests/count.js";
import type { CountProcess } from "../../scripts/design/contests/count.js";
import type { MeasuredResult } from "../../src/report.js";
import { builtProject, DIST_TIME, fakeClock, git } from "../helpers/design-series.js";
import { flatStats, measured, reportOf } from "../helpers/report-results.js";
import {
  afterHeader,
  compressMatching,
  fakeMachine,
  filesUnder,
  headerLines,
  type Machine,
  QUIET,
} from "../helpers/round-series.js";
import { temporaryDir, temporaryProject } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const DIR_PREFIX = "design-count-";

/** The clock step every fake process reports, in nanoseconds. */
const CLOCK_STEP = 40;

/** What a fake process reads at `count` in `round`, in nanoseconds per call. */
type Reading = (round: number, count: number) => number;

/** A reading that differs from round to round and from count to count. */
const VARIED: Reading = (round, count) => 100 + round + count / 10;

const SEVEN_ROUNDS = ["--rounds", "7"];

/** The report one process at `process.count` writes when it reads `median`, its count fixed. */
function reportText(process: CountProcess, median: number): string {
  const base = measured(process.caseName, process.runtime, flatStats(median));
  const [measurement] = base.measurements;
  if (measurement.time === null) throw new Error("expected a timed measurement");
  const sampling = {
    ...measurement.time.sampling,
    callsPerSample: process.count,
    callsPerSampleFixed: true,
    timerResolutionNs: CLOCK_STEP,
  };
  const result: MeasuredResult = {
    ...base,
    measurements: [{ ...measurement, time: { ...measurement.time, sampling } }],
  };
  return JSON.stringify(reportOf([result], { runtimes: [process.runtime] }));
}

/** A process runner that writes each process's report from `reading`, as repset does even when a case fails, exiting 0 unless `fails` says so. */
function fakeRunner(
  reading: Reading,
  fails: (process: CountProcess) => boolean = () => false,
  afterProcess: () => void = () => undefined,
) {
  const processes: CountProcess[] = [];
  const runProcess = (process: CountProcess) => {
    processes.push(process);
    afterProcess();
    writeFileSync(process.reportPath, reportText(process, reading(process.round, process.count)));
    return { status: fails(process) ? 1 : 0, signal: null };
  };
  return { processes, runProcess };
}

/** Runs count.ts with `args` on a fake runner and `machine`, quiet by default, returning its status, its printed lines and errors, and the processes it ran. */
async function counted(
  args: readonly string[],
  reading: Reading = VARIED,
  fails?: (process: CountProcess) => boolean,
  machine: Machine = {},
) {
  const runner = fakeRunner(reading, fails, machine.afterProcess);
  const lines: string[] = [];
  const errors: string[] = [];
  const status = await runCount(args, {
    runProcess: runner.runProcess,
    clock: machine.clock ?? fakeClock([QUIET]).clock,
    ...(machine.root === undefined ? {} : { root: machine.root }),
    output: {
      line: (text) => lines.push(...text.split("\n")),
      error: (text) => errors.push(text),
    },
  });
  return { status, lines, errors, processes: runner.processes };
}

/** The cells, separated by two or more spaces, of the first line whose first cell is `first`. */
function rowOf(lines: readonly string[], first: number): string[] | undefined {
  return lines.map((line) => line.trim().split(/\s{2,}/u)).find(([cell]) => cell === String(first));
}

/** The lines that hold more than whitespace. */
function nonEmpty(lines: readonly string[]): string[] {
  return lines.filter((line) => line.trim() !== "");
}

/** The names of the round reports directly in `out`, sorted. */
function reportsIn(out: string): string[] {
  return readdirSync(out)
    .filter((name) => /^round-\d+-count-\d+\.json$/u.test(name))
    .toSorted();
}

/** Runs seven rounds of `counts` into a fresh --out, then `extra`, on a machine whose rounds end at `endLoads`. */
async function loadedCount(
  endLoads: readonly number[],
  extra: readonly string[],
  { counts = [2, 4], root }: { counts?: readonly number[]; root?: string } = {},
) {
  const machine = fakeMachine(endLoads, counts.length);
  const out = temporaryDir(DIR_PREFIX);
  const run = await counted(
    ["--counts", counts.join(","), ...SEVEN_ROUNDS, "--out", out, ...extra],
    VARIED,
    undefined,
    {
      clock: machine.clock,
      afterProcess: machine.afterProcess,
      ...(root === undefined ? {} : { root }),
    },
  );
  return { ...run, out, sleeps: machine.sleeps };
}

/** Count 2 reads its round's count-8 reading times 1.01 to the power of its round's `k`, `k` 0 to 6. */
const RATIO_POWERS = [3, 0, 6, 1, 5, 2, 4] as const;

/** Count 8 reads 100 plus 10 per round; count 2 reads that times 1.01^k, `k` from `RATIO_POWERS`. */
const RATIO_READING: Reading = (round, count) => {
  const largest = 100 + 10 * round;
  return count === 8 ? largest : largest * 1.01 ** (RATIO_POWERS[round - 1] ?? 0);
};

/** Signs whose sample standard deviation is 1 over seven rounds, with three distinct values. */
const SIGNS = [1, -1, 0, 1, -1, 1, -1] as const;

/** Count 2 reads 100 in six rounds and 800 in the last, so the mean of its spans is twice their median; count 4 reads 100. */
const SKEWED_READING: Reading = (round, count) => (count === 2 && round === 7 ? 800 : 100);

/** Count 2 reads its round's count-8 reading times 1.01 to the power of its round's `k`, a skewed set. */
const SKEWED_POWERS = [0, 0, 0, 1, 2, 5, 9] as const;

/** Count 8 reads 100 every round; count 2 reads that times 1.01^k, `k` from `SKEWED_POWERS`. */
const SKEWED_RATIO_READING: Reading = (round, count) =>
  count === 8 ? 100 : 100 * 1.01 ** (SKEWED_POWERS[round - 1] ?? 0);

/** Count 2 reads 101 and count 4 reads 100 every round, so every round's log ratio is the same number. */
const FIXED_RATIO_READING: Reading = (_round, count) => (count === 2 ? 101 : 100);

/** Count 2 reads 50 every round; count 4 reads 100 times e to the 0.02 times its round's sign. */
const SPREAD_READING: Reading = (round, count) =>
  count === 2 ? 50 : 100 * Math.exp(0.02 * (SIGNS[round - 1] ?? 0));

describe("runCount", () => {
  it("runs one process per count each round, rotating the counts' ascending order from round to round", async () => {
    const run = await counted(["--counts", "8,2,4", ...SEVEN_ROUNDS]);

    expect(run.processes.map(({ round, count }) => [round, count])).toStrictEqual(
      [
        [2, 4, 8],
        [4, 8, 2],
        [8, 2, 4],
        [2, 4, 8],
        [4, 8, 2],
        [8, 2, 4],
        [2, 4, 8],
      ].flatMap((order, index) => order.map((count) => [index + 1, count])),
    );
  });

  it("returns 0 once it has printed the tables", async () => {
    const run = await counted(["--counts", "2,4", ...SEVEN_ROUNDS]);

    expect({ status: run.status, printed: run.lines.length > 0, errors: run.errors }).toStrictEqual(
      { status: 0, printed: true, errors: [] },
    );
  });

  describe.each([
    { problem: "a count is given twice", given: ["--counts", "2,2"], named: "--counts" },
    { problem: "one count is given", given: ["--counts", "2"], named: "--counts" },
    { problem: "--pairs is given", given: ["--counts", "2,4", "--pairs", "3"], named: "--pairs" },
    { problem: "the runtime is unknown", given: ["--runtime", "banana"], named: "banana" },
    { problem: "the case is unknown", given: ["--case", "banana"], named: "banana" },
  ])("when $problem", ({ given, named }) => {
    it(`returns 2 naming ${named} before any process`, async () => {
      const run = await counted(given);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) => text.includes(named)),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });
  });

  it("runs every process on the runtime --runtime names", async () => {
    const run = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--runtime", "bun"]);

    expect(new Set(run.processes.map(({ runtime }) => runtime))).toStrictEqual(new Set(["bun"]));
  });

  it.each(["shared-state-50ns", "shared-state-1us"])(
    "runs every process on the %s case given --case",
    async (name) => {
      const run = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--case", name]);

      expect(new Set(run.processes.map(({ caseName }) => caseName))).toStrictEqual(new Set([name]));
    },
  );

  describe("the counts table", () => {
    it.each([
      { count: 2, cells: ["2", "7", "50.00", "0.00 %", "1", "2.5"] },
      { count: 4, cells: ["4", "7", "100.00", "2.00 %", "3", "10.0"] },
    ])(
      "prints count $count's processes, median, log spread, distinct medians and clock steps",
      async ({ count, cells }) => {
        const run = await counted(
          ["--counts", "2,4", ...SEVEN_ROUNDS, "--table", "counts"],
          SPREAD_READING,
        );

        expect(rowOf(run.lines, count)).toStrictEqual(cells);
      },
    );

    it("prints the median of the processes' clock steps, not their mean", async () => {
      const run = await counted(
        ["--counts", "2,4", ...SEVEN_ROUNDS, "--table", "counts"],
        SKEWED_READING,
      );

      expect(rowOf(run.lines, 2)?.[5]).toBe("5.0");
    });
  });

  describe("the ratios table", () => {
    it("prints the Hodges–Lehmann ratio over the largest count, its exact interval, level and p", async () => {
      const run = await counted(
        ["--counts", "2,8", ...SEVEN_ROUNDS, "--table", "ratios"],
        RATIO_READING,
      );

      expect(rowOf(run.lines, 2)).toStrictEqual([
        "2",
        "+3.03 %",
        "+1.00 %",
        "+5.10 %",
        "95.0 %",
        "0.0313",
      ]);
    });

    it("estimates the ratio by Hodges–Lehmann, not the median or the mean of the log ratios", async () => {
      const run = await counted(
        ["--counts", "2,8", ...SEVEN_ROUNDS, "--table", "ratios"],
        SKEWED_RATIO_READING,
      );

      expect(rowOf(run.lines, 2)?.[1]).toBe("+1.76 %");
    });

    it("prints no ratio for the largest count", async () => {
      const run = await counted(
        ["--counts", "2,8", ...SEVEN_ROUNDS, "--table", "ratios"],
        RATIO_READING,
      );

      expect(rowOf(run.lines, 8)).toBeUndefined();
    });

    it("sets each interval's level at 1 less 0.05 over the number of comparisons", async () => {
      const run = await counted(["--counts", "2,4,8", ...SEVEN_ROUNDS, "--table", "ratios"]);

      expect([rowOf(run.lines, 2)?.[4], rowOf(run.lines, 4)?.[4]]).toStrictEqual([
        "97.5 %",
        "97.5 %",
      ]);
    });
  });

  describe("the rounds table", () => {
    it("prints the rounds run, the margin, the half-width reached and the fewest rounds that fit the margin", async () => {
      const run = await counted(
        ["--counts", "2,8", ...SEVEN_ROUNDS, "--table", "rounds"],
        RATIO_READING,
      );

      expect(rowOf(run.lines, 2)).toStrictEqual(["2", "7", "1.00 %", "2.05 %", "30"]);
    });

    it("needs at least one round when the half-width reached is zero", async () => {
      const run = await counted(
        ["--counts", "2,4", ...SEVEN_ROUNDS, "--table", "rounds"],
        FIXED_RATIO_READING,
      );

      expect(rowOf(run.lines, 2)?.[4]).toBe("1");
    });
  });

  it("prints with each --table name a part of the full tables, the parts together making all of them", async () => {
    /** The non-empty lines count.ts prints after its header given `args` and a fresh --out. */
    async function tablesPrinted(args: readonly string[]): Promise<string[]> {
      const out = temporaryDir(DIR_PREFIX);
      const run = await counted([...args, "--out", out]);
      return nonEmpty(afterHeader(run.lines, out));
    }
    const args = ["--counts", "2,4,8", ...SEVEN_ROUNDS];

    const parts = await Promise.all(
      ["counts", "ratios", "rounds"].map((name) => tablesPrinted([...args, "--table", name])),
    );

    const full = await tablesPrinted(args);
    expect(parts.flat().toSorted()).toStrictEqual(full.toSorted());
  });

  describe("when --table names no table", () => {
    it("returns 2 listing the table names", async () => {
      const run = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--table", "banana"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        listed: run.errors.some((text) =>
          ["counts", "ratios", "rounds"].every((name) => text.includes(name)),
        ),
      }).toStrictEqual({ status: 2, processes: 0, listed: true });
    });
  });

  it("prints no line longer than 100 characters", async () => {
    const run = await counted(
      ["--counts", "1,64,4096", ...SEVEN_ROUNDS],
      (round, count) => 123_456.789 * (1 + round / 100) + count,
    );

    expect(run.lines.filter((line) => line.length > 100)).toStrictEqual([]);
  });

  describe("when a process fails", () => {
    it("returns 2 naming its round and count, running no later process", async () => {
      const run = await counted(
        ["--counts", "2,4", ...SEVEN_ROUNDS],
        VARIED,
        ({ round, count }) => round === 2 && count === 4,
      );

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) => wordsInOrder(2, 4).test(text)),
      }).toStrictEqual({ status: 2, processes: 3, named: true });
    });

    it("sets its round's reports aside under rejected/, so none counts as accepted", async () => {
      const out = temporaryDir(DIR_PREFIX);

      await counted(
        ["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out],
        VARIED,
        ({ round, count }) => round === 1 && count === 4,
      );

      expect(
        filesUnder(out)
          .filter((path) => path.endsWith(".json"))
          .toSorted(),
      ).toStrictEqual([
        join("rejected", "round-01-count-2-failed1.json"),
        join("rejected", "round-01-count-4-failed1.json"),
      ]);
    });
  });

  describe("--out and --from", () => {
    it("keeps every process's report in --out, named by round and count", async () => {
      const out = temporaryDir(DIR_PREFIX);

      await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out]);

      expect(
        readdirSync(out)
          .filter((name) => name.endsWith(".json"))
          .toSorted(),
      ).toStrictEqual(
        [1, 2, 3, 4, 5, 6, 7].flatMap((round) =>
          [2, 4].map((count) => `round-0${round}-count-${count}.json`),
        ),
      );
    });

    it("prints from the kept reports the same tables, running no process", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out]);

      const kept = await counted(["--from", out]);

      expect({
        status: kept.status,
        processes: kept.processes.length,
        lines: kept.lines,
      }).toStrictEqual({ status: 0, processes: 0, lines: measuredRun.lines });
    });

    it("prints from kept reports compressed for publishing the same tables", async () => {
      const out = temporaryDir(DIR_PREFIX);
      const measuredRun = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out]);
      compressMatching(out, /^round-\d+-count-\d+\.json$/u);

      const kept = await counted(["--from", out]);

      expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
        status: 0,
        lines: measuredRun.lines,
      });
    });

    describe("when a kept report is missing for a round", () => {
      it("returns 2 naming the missing report", async () => {
        const out = temporaryDir(DIR_PREFIX);
        await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out]);
        rmSync(join(out, "round-03-count-4.json"));

        const kept = await counted(["--from", out]);

        expect({
          status: kept.status,
          named: kept.errors.some((text) => text.includes("round-03-count-4.json")),
        }).toStrictEqual({ status: 2, named: true });
      });
    });

    describe.each(["round-01-count-2.json", "banana.txt"])(
      "when --out already holds %s",
      (file) => {
        it("returns 2 naming the directory before any process", async () => {
          const out = temporaryProject(DIR_PREFIX, { [file]: "{}" });

          const run = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out]);

          expect({
            status: run.status,
            processes: run.processes.length,
            named: run.errors.some((text) => text.includes(out)),
          }).toStrictEqual({ status: 2, processes: 0, named: true });
        });
      },
    );
  });

  describe("the header", () => {
    it("is printed at the head of the output as kept in --out", async () => {
      const out = temporaryDir(DIR_PREFIX);

      const run = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out]);

      const header = headerLines(out);
      expect(run.lines.slice(0, header.length)).toStrictEqual(header);
    });

    it("names the arguments", async () => {
      const out = temporaryDir(DIR_PREFIX);

      await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out]);

      expect(
        headerLines(out).some((line) => wordsInOrder("counts", "2,4", "rounds", 7).test(line)),
      ).toBe(true);
    });

    it("marks the commit's tree dirty and dist/ stale when they were", async () => {
      const root = builtProject();
      writeFileSync(join(root, "README.md"), "kiwi and banana\n");
      utimesSync(join(root, "src/cli/args.ts"), DIST_TIME + 60, DIST_TIME + 60);
      const out = temporaryDir(DIR_PREFIX);

      await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--out", out], VARIED, undefined, {
        root,
      });

      const header = headerLines(out).join("\n");
      expect({
        tree: wordsInOrder("tree", "dirty").test(header),
        dist: wordsInOrder("dist", "stale").test(header),
      }).toStrictEqual({ tree: true, dist: true });
    });

    it("names per round how its quiet wait ended and its start and end load, rounded down", async () => {
      const run = await loadedCount([1.5, 2.996], ["--wait-quiet"]);

      expect(
        headerLines(run.out).some((line) =>
          wordsInOrder("round", 2, "quiet at", "1.50", "1.50", "2.99").test(line),
        ),
      ).toBe(true);
    });
  });

  describe("with --wait-quiet", () => {
    describe("when the wait runs out with the load at 2.0 or above", () => {
      it("returns 2 naming the round and the load without starting it", async () => {
        const run = await counted(
          ["--counts", "2,4", ...SEVEN_ROUNDS, "--wait-quiet"],
          VARIED,
          undefined,
          {
            clock: fakeClock([5]).clock,
          },
        );

        expect({
          status: run.status,
          processes: run.processes.length,
          named: run.errors.some(
            (text) => wordsInOrder("round", 1).test(text) && text.includes("5.00"),
          ),
        }).toStrictEqual({ status: 2, processes: 0, named: true });
      });

      it("starts the round given --allow-loaded too", async () => {
        const run = await counted(
          ["--counts", "2,4", ...SEVEN_ROUNDS, "--wait-quiet", "--allow-loaded"],
          VARIED,
          undefined,
          { clock: fakeClock([5]).clock },
        );

        expect({ status: run.status, processes: run.processes.length }).toStrictEqual({
          status: 0,
          processes: 14,
        });
      });
    });

    describe("when a round ends with the load at 3.0", () => {
      it("moves its kept reports to rejected/, named with the try", async () => {
        const run = await loadedCount([3, QUIET], ["--wait-quiet"]);

        expect(readdirSync(join(run.out, "rejected")).toSorted()).toStrictEqual([
          "round-01-count-2-try1.json",
          "round-01-count-4-try1.json",
        ]);
      });

      it("runs the round again after a new wait, with the same counts in the same order", async () => {
        const run = await loadedCount([3, QUIET], ["--wait-quiet"]);

        expect({
          status: run.status,
          waited: run.sleeps.length > 0,
          first: run.processes.slice(0, 6).map(({ round, count }) => [round, count]),
          reports: reportsIn(run.out).length,
        }).toStrictEqual({
          status: 0,
          waited: true,
          first: [
            [1, 2],
            [1, 4],
            [1, 2],
            [1, 4],
            [2, 4],
            [2, 2],
          ],
          reports: 14,
        });
      });

      it("lists the rejected round with its start and end load after the header", async () => {
        const run = await loadedCount([3, QUIET], ["--wait-quiet"]);

        expect(
          afterHeader(run.lines, run.out).some((line) =>
            wordsInOrder(1, "0.50", "3.00").test(line),
          ),
        ).toBe(true);
      });

      it("prints from the kept files the same header and tables, rejected round included", async () => {
        const run = await loadedCount([3, QUIET], ["--wait-quiet"]);

        const kept = await counted(["--from", run.out]);

        expect({ status: kept.status, lines: kept.lines }).toStrictEqual({
          status: 0,
          lines: run.lines,
        });
      });
    });

    describe("when a round is rejected on its third try", () => {
      it("lists it as lost with each try's start and end load", async () => {
        const lost = wordsInOrder("lost", 1, "0.50", "5.00", "0.50", "6.00", "0.50", "7.00");

        const run = await loadedCount([5, 6, 7, QUIET], ["--wait-quiet"]);

        expect(lost.test(afterHeader(run.lines, run.out).join(" "))).toBe(true);
      });

      it("runs a further round in its place", async () => {
        const run = await loadedCount([5, 6, 7, QUIET], ["--wait-quiet"]);

        expect({
          status: run.status,
          processes: run.processes.length,
          reports: reportsIn(run.out).length,
        }).toStrictEqual({ status: 0, processes: 20, reports: 14 });
      });
    });

    describe("when 21 tries leave seven rounds short", () => {
      it("returns 2 after the last try, naming the accepted rounds it has and the rounds asked", async () => {
        const run = await loadedCount([QUIET, 5], ["--wait-quiet"]);

        expect({
          status: run.status,
          processes: run.processes.length,
          named: run.errors.some((text) => wordsInOrder(1, "of", 7).test(text)),
        }).toStrictEqual({ status: 2, processes: 42, named: true });
      });
    });

    it("prints and keeps no line longer than 100 characters when rounds were rejected and lost", async () => {
      const run = await loadedCount([5, 6, 7, 3.5, QUIET], ["--wait-quiet"], {
        counts: [1, 64, 4096],
      });

      expect(
        [...run.lines, ...headerLines(run.out)].filter((line) => line.length > 100),
      ).toStrictEqual([]);
    });

    it("keeps no absolute path in any file under --out", async () => {
      const root = builtProject();

      const run = await loadedCount([3, QUIET], ["--wait-quiet"], { root });

      expect(
        filesUnder(run.out).filter((path) => {
          const text = readFileSync(join(run.out, path), "utf8");
          return text.includes(run.out) || text.includes(root);
        }),
      ).toStrictEqual([]);
    });
  });

  it.each([
    { how: "no quiet wait", extra: [], says: ["rounds", "no quiet wait", "none rejected"] },
    {
      how: "--wait-quiet",
      extra: ["--wait-quiet"],
      says: ["rounds", "under", "2.00", "rejected when", "3.00"],
    },
    {
      how: "--wait-quiet --allow-loaded",
      extra: ["--wait-quiet", "--allow-loaded"],
      says: ["rounds", "none rejected", "allow-loaded"],
    },
  ])(
    "says in the header how rounds are judged by their end load, given $how",
    async ({ extra, says }) => {
      const run = await loadedCount([QUIET], extra);

      expect(headerLines(run.out).filter((line) => wordsInOrder(...says).test(line))).toHaveLength(
        1,
      );
    },
  );

  describe("with --wait-quiet and --allow-loaded", () => {
    it("rejects no round that ends with the load at 5.00", async () => {
      const run = await loadedCount([5], ["--wait-quiet", "--allow-loaded"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        reports: reportsIn(run.out).length,
        rejected: readdirSync(run.out).includes("rejected"),
      }).toStrictEqual({ status: 0, processes: 14, reports: 14, rejected: false });
    });
  });

  describe("when --allow-loaded comes without --wait-quiet", () => {
    it("returns 2 naming --allow-loaded before any process", async () => {
      const run = await counted(["--counts", "2,4", ...SEVEN_ROUNDS, "--allow-loaded"]);

      expect({
        status: run.status,
        processes: run.processes.length,
        named: run.errors.some((text) =>
          ["--allow-loaded", "--wait-quiet"].every((option) =>
            (text.split("\nusage: ")[0] ?? "").includes(option),
          ),
        ),
      }).toStrictEqual({ status: 2, processes: 0, named: true });
    });
  });

  describe("with --resume", () => {
    /** Counts 2 and 4 over `rounds` rounds into `out` on `root`, then `extra`, round 3's count 4 failing when `failing`. */
    function countInto(
      root: string,
      out: string,
      {
        rounds = "7",
        extra = [],
        failing = false,
      }: { rounds?: string; extra?: readonly string[]; failing?: boolean } = {},
    ) {
      return counted(
        ["--counts", "2,4", "--rounds", rounds, "--out", out, ...extra],
        VARIED,
        failing ? ({ round, count }) => round === 3 && count === 4 : undefined,
        { root },
      );
    }

    it("runs only the rounds after the last accepted one", async () => {
      const root = builtProject();
      const out = temporaryDir(DIR_PREFIX);
      await countInto(root, out, { failing: true });

      const run = await countInto(root, out, { extra: ["--resume"] });

      expect({
        status: run.status,
        rounds: [...new Set(run.processes.map(({ round }) => round))],
        processes: run.processes.length,
        reports: reportsIn(out).length,
      }).toStrictEqual({ status: 0, rounds: [3, 4, 5, 6, 7], processes: 10, reports: 14 });
    });

    describe.each([
      {
        difference: "commit",
        change: (root: string) => {
          git(root, "commit", "-q", "--allow-empty", "-m", "kiwi");
        },
        rounds: "7",
      },
      {
        difference: "tree",
        change: (root: string) => {
          writeFileSync(join(root, "README.md"), "kiwi and banana\n");
        },
        rounds: "7",
      },
      {
        difference: "dist",
        change: (root: string) => {
          utimesSync(join(root, "src/cli/args.ts"), DIST_TIME + 60, DIST_TIME + 60);
        },
        rounds: "7",
      },
      { difference: "--rounds", change: () => undefined, rounds: "8" },
    ])("when the $difference differs from the first start", ({ difference, change, rounds }) => {
      it("returns 2 naming it before any process", async () => {
        const root = builtProject();
        const out = temporaryDir(DIR_PREFIX);
        await countInto(root, out, { failing: true });
        change(root);

        const run = await countInto(root, out, { rounds, extra: ["--resume"] });

        expect({
          status: run.status,
          processes: run.processes.length,
          named: run.errors.some((text) => (text.split("\nusage: ")[0] ?? "").includes(difference)),
        }).toStrictEqual({ status: 2, processes: 0, named: true });
      });
    });
  });
});
