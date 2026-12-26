import { describe, expect, it } from "vitest";

import { analyzeAa } from "../../scripts/design/contests/analyze-aa.js";
import { hodgesLehmann, signedRankInterval } from "../../src/judge.js";
import type { Contest, ContestPair, MeasuredResult, Report, Result } from "../../src/report.js";
import {
  A,
  B,
  cellAt,
  CONTEST,
  FAILING_WINDOW,
  nonEmpty,
  pairCalling,
  ratioPercent,
  readReports,
  steadyAt,
  tableOf,
} from "../contest-scripts.js";
import { errorOf } from "../error-of.js";
import { runtimeOf } from "../fake-children.js";
import {
  CHROMIUM_150,
  contender,
  contenderOver,
  contest,
  failedContender,
  onRuntime,
  processesAt,
  reportOf,
  type Runtime,
} from "../report-results.js";
import { wordsInOrder } from "../words-in-order.js";

const BASE_MEDIAN = 100;

/** Seven log ratios that agree in sign, each of its own size. */
const AGREEING = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07];

/** Log ratios with three zeros, so a 95 % interval over them starts or ends at exactly 0. */
const THREE_ZEROS = [0, 0, 0, 0.01, 0.02, 0.03, 0.04];

/** One A/A cell: a contest's entry and its two contenders' results. */
interface Cell {
  readonly results: readonly [MeasuredResult, MeasuredResult];
  readonly entry: Contest;
}

/** How a cell is built: its contest, runtime, order, timer resolution, the command's pairs and a's median. */
interface CellOptions {
  readonly name?: string;
  readonly runtime?: Runtime;
  readonly bFirst?: (repetition: number) => boolean;
  readonly resolution?: number;
  readonly pairs?: readonly ContestPair[];
  readonly base?: number;
}

/** A cell whose b reads a's median (100 ns unless told) times e to each of `ratios`, one repetition per ratio, a first unless told. */
function cellOf(ratios: readonly number[], options: CellOptions = {}): Cell {
  const {
    name = CONTEST,
    runtime = "node",
    bFirst = () => false,
    resolution,
    pairs = [],
    base = BASE_MEDIAN,
  } = options;
  const side = (
    key: string,
    median: (ratio: number) => number,
    ranFirst: (rep: number) => boolean,
  ) => {
    const processes = ratios.map((ratio, index) => ({
      repetition: index + 1,
      order: ranFirst(index + 1) ? 1 : 2,
      median: median(ratio),
    }));
    const result = contenderOver(name, key, nonEmpty(processes), { resolution });
    return { ...result, runtime: runtimeOf(runtime) };
  };
  const a = side(
    "a",
    () => base,
    (repetition) => !bFirst(repetition),
  );
  const b = side("b", (ratio) => base * Math.exp(ratio), bFirst);
  const contenders = [contender(a.id, base), contender(b.id, base)];
  const entry = { ...contest(name, ratios.length, contenders, pairs), runtime: runtimeOf(runtime) };
  return { results: [a, b], entry };
}

/** `cell` as it would read run on `runtime`. */
function cellOn({ results: [a, b], entry }: Cell, runtime: Result["runtime"]): Cell {
  return {
    results: [onRuntime(a, runtime), onRuntime(b, runtime)],
    entry: onRuntime(entry, runtime),
  };
}

/** A report of `cells`, run on the runtimes they name with `seed`. */
function reportOfCells(cells: readonly Cell[], seed: number | null = null): Report {
  return reportOf(
    cells.flatMap(({ results }) => results),
    {
      contests: cells.map(({ entry }) => entry),
      runtimes: [...new Set(cells.map(({ entry }) => entry.runtime.entry))],
      seed,
    },
  );
}

/** What `analyzeAa` is given beside the reports. */
interface AnalyzeOptions {
  readonly table?: string;
}

/** The lines `analyzeAa` prints for `reports`, read from `kiwi-1.json` on. */
function analyzed(reports: readonly Report[], options: AnalyzeOptions = {}): string[] {
  return analyzeAa(readReports(reports), { paths: [], ...options });
}

/** The cell under `column` of table `table` for the one cell of `report`, on Node. */
function cellOfTable(report: Report, table: string, column: string): string | undefined {
  const lines = analyzed([report], { table });
  return cellAt(lines, column, "1", `node ${CONTEST}`);
}

/** A report of three contests on Node, the last of which lost its b contender. */
function reportWithOneFailedContest(): Report {
  const judged = [cellOf(AGREEING), cellOf(AGREEING, { name: "banana" })];
  const { results, entry } = cellOf(AGREEING, { name: "cherry" });
  const failed = failedContender("cherry", "b", []);
  return reportOf([...judged.flatMap((cell) => cell.results), results[0], failed], {
    contests: [...judged.map((cell) => cell.entry), entry],
  });
}

/** `result` with each process's timing attempts set from `counts`, in process order. */
function withAttempts(result: MeasuredResult, counts: readonly number[]): MeasuredResult {
  const measurements = result.measurements.map((measurement, index) => {
    if (measurement.time === null) throw new Error("expected a timed measurement");
    const sampling = { ...measurement.time.sampling, timingAttemptCount: counts[index] ?? 1 };
    return { ...measurement, time: { ...measurement.time, sampling } };
  });
  return { ...result, measurements: nonEmpty(measurements) };
}

describe("analyze-aa", () => {
  it("names each report's path and seed in its header", () => {
    const report = reportOfCells([cellOf(AGREEING)], 1234);

    const [header] = analyzed([report]);

    expect(header).toMatch(wordsInOrder("kiwi-1.json", 1234));
  });

  describe("when a contest ran on two entries of one runtime", () => {
    const later = AGREEING.map((ratio) => ratio + 0.1);
    const plain = cellOf(AGREEING, { runtime: "chromium" });
    const { results, entry: contestEntry } = cellOn(cellOf(later, { base: 200 }), CHROMIUM_150);
    const discarding = withAttempts(results[0], [2, 2, 1, 1, 1, 1, 1]);
    const report = reportOfCells([
      plain,
      { results: [discarding, results[1]], entry: contestEntry },
    ]);

    it.each([
      { entry: "chromium", ratios: AGREEING, median: "100.000 ns", discarded: "0" },
      { entry: "chromium@150", ratios: later, median: "200.000 ns", discarded: "2" },
    ])(
      "prints the cell of $entry from its own processes",
      ({ entry, ratios, median, discarded }) => {
        const lines = analyzed([report]);

        const cell = `${entry} ${CONTEST}`;
        const timer = tableOf(lines, "timer");
        expect([
          cellAt(tableOf(lines, "cells"), "b/a", "1", cell),
          cellAt(timer, "a median", "1", cell),
          cellAt(timer, "discarded", "1", cell),
        ]).toStrictEqual([ratioPercent(hodgesLehmann(ratios)), median, discarded]);
      },
    );

    it("pools the position ratios of each entry apart", () => {
      const lines = analyzed([report], { table: "position" });

      const pooled = ["chromium", "chromium@150"].map((entry) =>
        cellAt(lines, "second/first", "1", entry),
      );
      expect(pooled).toStrictEqual([
        ratioPercent(hodgesLehmann(AGREEING)),
        ratioPercent(hodgesLehmann(later)),
      ]);
    });
  });

  describe("when a report was written before runtimes had an entry", () => {
    it("names the cell by the runtime's name", () => {
      const runtime = runtimeOf("node");
      Reflect.deleteProperty(runtime, "entry");
      const report = reportOfCells([cellOn(cellOf(AGREEING), runtime)]);

      const reps = cellOfTable(report, "cells", "reps");

      expect(reps).toBe("7");
    });
  });

  describe("when a contest does not have exactly two contenders", () => {
    it("throws a RangeError naming the contest and its contender count", () => {
      const contenders = [contender(A, 100), contender(B, 100), contender(`${CONTEST}/c`, 100)];
      const report = reportOf([], { contests: [contest(CONTEST, 7, contenders, [])] });

      const error = errorOf(() => analyzed([report]));

      expect(error).toBeInstanceOf(RangeError);
      expect(error.message).toMatch(wordsInOrder(CONTEST, 3));
    });
  });

  describe("when a contender of a contest failed", () => {
    it("names the cell in the report's header", () => {
      const { results, entry } = cellOf(AGREEING);
      const failed = failedContender(CONTEST, "b", []);
      const report = reportOf([results[0], failed], { contests: [entry] });

      const lines = analyzed([report], { table: "cells" });

      expect(lines.some((line) => wordsInOrder("report 1", `node ${CONTEST}`).test(line))).toBe(
        true,
      );
    });

    it("prints - for the joint level when no cell was judged", () => {
      const { results, entry } = cellOf(AGREEING);
      const failed = failedContender(CONTEST, "b", []);
      const report = reportOf([results[0], failed], { contests: [entry] });

      const [header] = analyzed([report]);

      expect(header).toMatch(/joint level -$/u);
    });
  });

  describe("when one contest of the report failed and the others were judged", () => {
    it("names the joint level over the judged cells in its header", () => {
      const [header] = analyzed([reportWithOneFailedContest()]);

      expect(header).toMatch(/\/2$/u);
    });

    it("sets a cell's position level at 1 less 0.05 over the judged cells", () => {
      const lines = analyzed([reportWithOneFailedContest()], { table: "position" });

      expect(cellAt(lines, "level", "1", `node ${CONTEST}`)).toBe("97.50 %");
    });
  });
});

describe("analyze-aa's cells table", () => {
  it("takes the earlier name as a, so b/a reads the later one over it", () => {
    const base = contenderOver(
      CONTEST,
      "base",
      processesAt(1, [100, 101, 102, 103, 104, 105, 106]),
    );
    const slow = contenderOver(
      CONTEST,
      "slow",
      processesAt(2, [110, 111, 112, 113, 114, 115, 116]),
    );
    const ids = [contender(`${CONTEST}/slow`, 113), contender(`${CONTEST}/base`, 103)];
    const report = reportOf([slow, base], { contests: [contest(CONTEST, 7, ids, [])] });

    const ratio = cellOfTable(report, "cells", "b/a");

    expect(ratio).toMatch(/^\+/u);
  });

  it.each<{ verdict: string; pair: ContestPair }>([
    { verdict: "a faster", pair: pairCalling(A) },
    { verdict: "b faster", pair: pairCalling(B) },
    { verdict: "tie repetitions", pair: pairCalling(null) },
  ])("prints the command's verdict as $verdict", ({ verdict, pair }) => {
    const report = reportOfCells([cellOf(AGREEING, { pairs: [pair] })]);

    const printed = cellOfTable(report, "cells", "verdict");

    expect(printed).toBe(verdict);
  });

  it("sets a cell's interval at 1 less 0.05 over the number of cells", () => {
    const report = reportOfCells([
      cellOf(AGREEING),
      cellOf(AGREEING, { name: "banana" }),
      cellOf(AGREEING, { runtime: "bun" }),
    ]);
    const [low, high] = signedRankInterval(AGREEING, 1 - 0.05 / 3);

    const lines = analyzed([report], { table: "cells" });

    const cell = `node ${CONTEST}`;
    expect([cellAt(lines, "low", "1", cell), cellAt(lines, "high", "1", cell)]).toStrictEqual([
      ratioPercent(low),
      ratioPercent(high),
    ]);
  });

  it.each([
    { interval: "one starting at 1×", ratios: THREE_ZEROS, includes: "in" },
    { interval: "one ending at 1×", ratios: THREE_ZEROS.map((ratio) => -ratio), includes: "in" },
    { interval: "one above 1×", ratios: AGREEING, includes: "out" },
    { interval: "one below 1×", ratios: AGREEING.map((ratio) => -ratio), includes: "out" },
  ])("prints $includes for $interval", ({ ratios, includes }) => {
    const report = reportOfCells([cellOf(ratios)]);

    const printed = cellOfTable(report, "cells", "1×");

    expect(printed).toBe(includes);
  });
});

describe("analyze-aa's timer table", () => {
  it("counts the repetitions whose two medians are equal", () => {
    const report = reportOfCells([cellOf(THREE_ZEROS)]);

    const equal = cellOfTable(report, "timer", "equal");

    expect(equal).toBe("3");
  });

  it.each([
    { column: "resolution", printed: "10.000 %" },
    { column: "floor", printed: "12.500 %" },
  ])(
    "prints $printed as the $column of a 10 ns resolution over a 100 ns median",
    ({ column, printed }) => {
      const report = reportOfCells([cellOf(AGREEING, { resolution: 10 })]);

      const cell = cellOfTable(report, "timer", column);

      expect(cell).toBe(printed);
    },
  );

  it("prints as a gap above 1 the ratio under 1 that the floor held", () => {
    const tied: ContestPair = { ...pairCalling(null), ratio: 1 / 1.02, tie: "timer" };
    const report = reportOfCells([cellOf(AGREEING, { pairs: [tied] })]);

    const gap = cellOfTable(report, "timer", "gap");

    expect(gap).toBe("2.000 %");
  });

  it("counts the processes that discarded their first timing attempt", () => {
    const { results, entry } = cellOf(AGREEING);
    const a = withAttempts(results[0], [2, 1, 1, 1, 1, 1, 1]);
    const b = withAttempts(results[1], [1, 1, 3, 1, 1, 1, 1]);
    const report = reportOfCells([{ results: [a, b], entry }]);

    const discarded = cellOfTable(report, "timer", "discarded");

    expect(discarded).toBe("2");
  });
});

describe("analyze-aa's windows table", () => {
  // Report 1: a window agreeing in sign, one with a zero and six agreeing (still able to pass), one
  // with two zeros (unable to pass), one alternating in sign (able to pass, failing). Report 2: one
  // window agreeing in sign.
  const first = reportOfCells([
    cellOf([
      ...AGREEING,
      0,
      ...AGREEING.slice(1),
      0,
      0,
      ...AGREEING.slice(2),
      0.01,
      -0.02,
      0.03,
      -0.04,
      0.05,
      -0.06,
      0.07,
    ]),
  ]);
  const second = reportOfCells([cellOf(AGREEING)]);

  it.each([
    { report: "1", counts: ["4", "3", "2", "66.67 %"] },
    { report: "total", counts: ["5", "4", "3", "75.00 %"] },
  ])(
    "prints for $report the windows, those able to pass, those passing and the rate among the able",
    ({ report, counts }) => {
      const lines = analyzed([first, second], { table: "windows" });

      const printed = ["windows", "passable", "pass", "rate"].map((column) =>
        cellAt(lines, column, report),
      );

      expect(printed).toStrictEqual(counts);
    },
  );

  it("prints - for the rate when no window can pass", () => {
    const report = reportOfCells([cellOf([0, 0, ...AGREEING.slice(2)])]);

    const lines = analyzed([report], { table: "windows" });

    expect(cellAt(lines, "rate", "total")).toBe("-");
  });
});

describe("analyze-aa's floors table", () => {
  it("counts per factor the passing windows whose gap clears that many resolutions per call", () => {
    const ratios = [
      ...steadyAt(1.011),
      ...steadyAt(1.013),
      ...steadyAt(1.016),
      ...steadyAt(1.022),
      ...FAILING_WINDOW,
    ];
    const report = reportOfCells([cellOf(ratios, { resolution: 1 })]);

    const lines = analyzed([report], { table: "floors" });

    const counts = ["1×", "1.25×", "1.5×", "2×"].map((column) => cellAt(lines, column, "1"));
    expect(counts).toStrictEqual(["4", "3", "2", "1"]);
  });
});

describe("analyze-aa's position table", () => {
  it("pools second over first across a runtime's cells per report, at 1 less 0.05 over the pooled rows", () => {
    // Two contests in three cells, then one contest in two: four pooled rows, so the pooled level
    // is neither report's own.
    const reversed = [0.02, 0.04, 0.03, 0.05, 0.01, 0.06, 0.08];
    const long = [...AGREEING, ...AGREEING.map((ratio) => ratio + 0.1)];
    const first = reportOfCells([
      cellOf(AGREEING),
      cellOf(reversed, { name: "banana", bFirst: () => true }),
      cellOf(long, { runtime: "bun" }),
    ]);
    const second = reportOfCells([cellOf(long), cellOf(long, { runtime: "bun" })]);
    const pooled = [...AGREEING, ...reversed.map((ratio) => -ratio)];
    const [low, high] = signedRankInterval(pooled, 1 - 0.05 / 4);

    const lines = analyzed([first, second], { table: "position" });

    const printed = ["second/first", "low", "high", "level"].map((column) =>
      cellAt(lines, column, "1", "node"),
    );
    expect(printed).toStrictEqual([
      ratioPercent(hodgesLehmann(pooled)),
      ratioPercent(low),
      ratioPercent(high),
      "98.75 %",
    ]);
  });
});
