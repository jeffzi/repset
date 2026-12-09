import { describe, expect, it } from "vitest";

import { analyzeAa, timerFloor } from "../../scripts/design/contests/analyze-aa.js";
import { hodgesLehmann, signedRankInterval } from "../../src/judge.js";
import type { Contest, ContestPair, MeasuredResult, Report } from "../../src/report.js";
import {
  A,
  B,
  cellAt,
  CONTEST,
  FAILING_WINDOW,
  firstLine,
  nonEmpty,
  pairCalling,
  ratioPercent,
  readReports,
  reportFile,
  runScript,
  sortedRows,
  steadyAt,
  tableRows,
  WIDE_RATIOS,
} from "../helpers/contest-scripts.js";
import { errorOf } from "../helpers/error-of.js";
import { runtimeOf } from "../helpers/fake-children.js";
import {
  contender,
  contenderOver,
  contest,
  failedContender,
  processesAt,
  reportOf,
  type Runtime,
} from "../helpers/report-results.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const BASE_MEDIAN = 100;
const FACTORS = [1, 1.25, 1.5, 2];
const TABLES = ["cells", "timer", "spread", "windows", "floors", "position"];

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

/** A report of `cells`, run on the runtimes they name with `seed`. */
function reportOfCells(cells: readonly Cell[], seed: number | null = null): Report {
  return reportOf(
    cells.flatMap(({ results }) => results),
    {
      contests: cells.map(({ entry }) => entry),
      runtimes: [...new Set(cells.map(({ entry }) => entry.runtime.name))],
      seed,
    },
  );
}

/** What `analyzeAa` is given beside the reports. */
interface AnalyzeOptions {
  readonly table?: string;
  readonly cells?: number;
}

/** The lines `analyzeAa` prints for `reports`, read from `kiwi-1.json` on, over windows of 7. */
function analyzed(reports: readonly Report[], options: AnalyzeOptions = {}): string[] {
  return analyzeAa(readReports(reports), {
    paths: [],
    window: 7,
    floorFactors: FACTORS,
    ...options,
  });
}

/** The cell under `column` of table `table` for the one cell of `report`, on Node. */
function cellOfTable(
  report: Report,
  table: string,
  column: string,
  cells?: number,
): string | undefined {
  const lines = analyzed([report], cells === undefined ? { table } : { table, cells });
  return cellAt(lines, column, "1", `node ${CONTEST}`);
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

describe("timerFloor", () => {
  describe("when the contenders' timers differ", () => {
    it("takes the coarser contender's timer over the smaller headline median", () => {
      // a's headline resolution is 10 ns per call, b's 15 ns; b's headline median, 500 ns, is under
      // every process median, so only the larger resolution over the smaller headline gives 15 / 500.
      const a = contenderOver(CONTEST, "a", processesAt(1, [1000, 1000]), { resolution: 10 });
      const measuredB = contenderOver(CONTEST, "b", processesAt(2, [1000, 1000]));
      const b: MeasuredResult = {
        ...measuredB,
        time: { unit: "ns/call", median: 500, resolution: 15 },
      };
      const entry = contest(CONTEST, 2, [contender(A, 100), contender(B, 100)], []);
      const report = reportOf([a, b], { contests: [entry] });

      const floor = timerFloor(report, entry, { a: A, b: B });

      expect(floor.resolution).toBeCloseTo(0.03, 12);
      expect(floor.floor).toBeCloseTo(0.0375, 12);
    });
  });

  describe("when the contest has no timed contender", () => {
    it("throws a RangeError", () => {
      const entry = contest(CONTEST, 2, [contender(A, 100), contender(B, 100)], []);
      const report = reportOf([], { contests: [entry] });

      const error = errorOf(() => timerFloor(report, entry, { a: A, b: B }));

      expect(error).toBeInstanceOf(RangeError);
    });
  });
});

describe("analyze-aa", () => {
  it("names each report's path and seed in its header", () => {
    const report = reportOfCells([cellOf(AGREEING)], 1234);

    const [header] = analyzed([report]);

    expect(header).toMatch(wordsInOrder("kiwi-1.json", 1234));
  });

  it("exits 0 printing the contest when the report is good", () => {
    const path = reportFile(reportOfCells([cellOf(AGREEING, { pairs: [pairCalling(A)] })]));

    const run = runScript("analyze-aa.ts", [path]);

    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(wordsInOrder(CONTEST));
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

  describe("when no cell count is given", () => {
    it("sets the joint level over the report's own contests", () => {
      const names = ["apple", "banana", "cherry"];
      const report = reportOfCells(names.map((name) => cellOf(AGREEING, { name })));

      const [header] = analyzed([report]);

      expect(header).toMatch(/\/3$/u);
    });
  });

  describe("when a contender of a contest failed", () => {
    it("names the cell in the report's header and gives it no row", () => {
      const { results, entry } = cellOf(AGREEING);
      const failed = failedContender(CONTEST, "b", []);
      const report = reportOf([results[0], failed], { contests: [entry] });

      const lines = analyzed([report], { table: "cells" });

      expect({
        named: lines.some((line) =>
          wordsInOrder("report 1", `node ${CONTEST}`, "failed").test(line),
        ),
        row: cellAt(lines, "cell", "1", `node ${CONTEST}`),
      }).toStrictEqual({ named: true, row: undefined });
    });
  });

  describe("when the report is interrupted", () => {
    it("exits 2 naming the file", () => {
      const path = reportFile({ ...reportOfCells([cellOf(AGREEING)]), interrupted: true });

      const run = runScript("analyze-aa.ts", [path]);

      expect(run.status).toBe(2);
      expect(run.stderr).toContain(path);
    });
  });

  describe("when an argument is not valid", () => {
    it.each<{ problem: string; args: readonly string[]; named: string }>([
      {
        problem: "a window that is not a number",
        args: ["--window", "apple", "kiwi.json"],
        named: "apple",
      },
      {
        problem: "a window too short for an interval",
        args: ["--window", "3", "kiwi.json"],
        named: "3",
      },
      {
        problem: "a floor factor that is not a number",
        args: ["--floor-factors", "1,banana", "kiwi.json"],
        named: "banana",
      },
    ])("exits 2 naming $problem", ({ args, named }) => {
      const run = runScript("analyze-aa.ts", args);

      expect(run.status).toBe(2);
      expect(firstLine(run.stderr)).toMatch(/^analyze-aa\.ts: /u);
      expect(firstLine(run.stderr)).toMatch(wordsInOrder(named));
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
    const report = reportOfCells([cellOf(AGREEING)]);
    const [low, high] = signedRankInterval(AGREEING, 1 - 0.05 / 3);

    const lines = analyzed([report], { table: "cells", cells: 3 });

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

  it("prints the timer floor, 1.25 resolutions per call, not the resolution", () => {
    const report = reportOfCells([cellOf(AGREEING, { resolution: 1 })]);

    const floor = cellOfTable(report, "timer", "floor");

    expect(floor).toBe("1.250 %");
  });

  it("prints the gap the floor held, whichever contender the ratio favors", () => {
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

    const retried = cellOfTable(report, "timer", "retried");

    expect(retried).toBe("2");
  });
});

describe("analyze-aa's spread table", () => {
  it.each([
    { repetitions: 14, windows: "2" },
    { repetitions: 13, windows: "1" },
  ])(
    "counts $windows full windows of 7 in $repetitions repetitions",
    ({ repetitions, windows }) => {
      const ratios = [...AGREEING, ...AGREEING].slice(0, repetitions);
      const report = reportOfCells([cellOf(ratios)]);

      const counted = cellOfTable(report, "spread", "windows");

      expect(counted).toBe(windows);
    },
  );

  it.each([
    { window: "at p 6/128", ratios: [0.01, -0.02, 0.03, 0.04, 0.05, 0.06, 0.07], passing: "1" },
    { window: "at p 10/128", ratios: [0.01, 0.02, -0.03, 0.04, 0.05, 0.06, 0.07], passing: "0" },
  ])("counts a window $window as passing $passing times", ({ ratios, passing }) => {
    const report = reportOfCells([cellOf(ratios)]);

    const passed = cellOfTable(report, "spread", "pass");

    expect(passed).toBe(passing);
  });

  describe("when the cell fills no window", () => {
    it.each(["low", "high", "window sd", "half-width"])("prints - for %s", (column) => {
      const report = reportOfCells([cellOf(AGREEING.slice(0, 3))]);

      const printed = cellOfTable(report, "spread", column);

      expect(printed).toBe("-");
    });
  });

  it("reads each window's interval at 95 %, whatever the joint level", () => {
    const report = reportOfCells([cellOf(AGREEING)]);

    const halfWidth = cellOfTable(report, "spread", "half-width", 3);

    expect(halfWidth).toBe("2.00 %");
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
    const reversed = [0.02, 0.04, 0.03, 0.05, 0.01, 0.06, 0.08];
    const first = reportOfCells([
      cellOf(AGREEING),
      cellOf(reversed, { name: "banana", bFirst: () => true }),
      cellOf(
        AGREEING.map((ratio) => ratio + 0.1),
        { runtime: "bun" },
      ),
    ]);
    const second = reportOfCells([cellOf(AGREEING)]);
    const pooled = [...AGREEING, ...reversed.map((ratio) => -ratio)];
    const [low, high] = signedRankInterval(pooled, 1 - 0.05 / 3);

    const lines = analyzed([first, second], { table: "position" });

    const printed = ["second/first", "low", "high", "level"].map((column) =>
      cellAt(lines, column, "1", "node"),
    );
    expect(printed).toStrictEqual([
      ratioPercent(hodgesLehmann(pooled)),
      ratioPercent(low),
      ratioPercent(high),
      "98.33 %",
    ]);
  });
});

describe("analyze-aa's --table", () => {
  /** Two reports of three cells on two runtimes, wide enough to fill every column. */
  function wideReports(): Report[] {
    const report = reportOfCells([
      cellOf(WIDE_RATIOS, { name: "allocating-1000" }),
      cellOf(WIDE_RATIOS, { name: "setup-per-call", runtime: "bun" }),
      cellOf(AGREEING, { name: "shared-state-50ns", resolution: 0.4 }),
    ]);
    return [report, report];
  }

  it("prints with each name a part of the full tables, the parts together making all of them", () => {
    const reports = wideReports();

    const parts = TABLES.map((table) => tableRows(analyzed(reports, { table })));

    expect(sortedRows(parts.flat())).toStrictEqual(sortedRows(tableRows(analyzed(reports))));
  });

  it("prints no line longer than 100 characters from a published set's reports", () => {
    const report = reportOfCells(
      [
        cellOf(WIDE_RATIOS, { name: "allocating-1000", base: 95_207.999_999_956_88 }),
        cellOf(WIDE_RATIOS, { name: "setup-per-call", runtime: "bun" }),
        cellOf(AGREEING, { name: "shared-state-50ns", resolution: 0.4 }),
      ],
      2_383_262_331,
    );
    const path = "scripts/design/reports/aa-m2-light-1/aa-01.json.gz";

    const lines = analyzeAa([{ path, report }], { paths: [], window: 7, floorFactors: FACTORS });

    expect(lines.filter((line) => line.length > 100)).toStrictEqual([]);
  });

  describe("when it names no table", () => {
    it("exits 2 listing the table names", () => {
      const run = runScript("analyze-aa.ts", ["--table", "banana", "kiwi.json"]);

      expect(run.status).toBe(2);
      expect(TABLES.filter((name) => !run.stderr.includes(name))).toStrictEqual([]);
    });
  });
});
