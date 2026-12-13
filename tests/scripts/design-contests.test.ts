import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { analyzeGaps } from "../../scripts/design/contests/analyze-gaps.js";
import {
  analysisOptions,
  positionRatios,
  runAnalysis,
  signedPercent,
  standardDeviation,
} from "../../scripts/design/contests/report.js";
import type { Contest, ContestPair, MeasuredResult, Report, Result } from "../../src/report.js";
import {
  A,
  B,
  cellAt,
  CONTEST,
  FAILING_WINDOW,
  firstLine,
  nonEmpty,
  pairCalling,
  readReports,
  runScript,
  steadyAt,
  tableRows,
  WIDE_RATIOS,
} from "../contest-scripts.js";
import { errorOf } from "../error-of.js";
import { reportFile } from "../report-file.js";
import {
  contender,
  contenderOver,
  contest,
  failedContender,
  processesAt,
  reportOf,
} from "../report-results.js";
import type { Process } from "../report-results.js";
import { wordsInOrder } from "../words-in-order.js";

/** Contender `key` of the contest on Node, measured in `processes`, listed in the order given. */
function contenderOf(
  key: "a" | "b",
  processes: readonly [Process, ...Process[]],
  timer: Parameters<typeof contenderOver>[3] = {},
): MeasuredResult {
  return contenderOver(CONTEST, key, processes, timer);
}

/** The two-contender contest entry over `repetitionCount` repetitions, judged by `pairs`. */
function contestOf(repetitionCount: number, pairs: readonly ContestPair[] = []): Contest {
  return contest(CONTEST, repetitionCount, [contender(A, 100), contender(B, 100)], pairs);
}

/** The processes of a contender that ran first in every repetition, at `medians` from repetition 1. */
function firstAt(medians: readonly [number, ...number[]]): [Process, ...Process[]] {
  return processesAt(1, medians);
}

/** The processes of a contender that ran second in every repetition, at `medians` from repetition 1. */
function secondAt(medians: readonly [number, ...number[]]): [Process, ...Process[]] {
  return processesAt(2, medians);
}

describe("positionRatios", () => {
  it("returns ln(second / first) per repetition by order in the repetition", () => {
    const a = contenderOf("a", [
      { repetition: 1, order: 1, median: 100 },
      { repetition: 2, order: 2, median: 120 },
      { repetition: 3, order: 1, median: 200 },
    ]);
    const b = contenderOf("b", [
      { repetition: 1, order: 2, median: 110 },
      { repetition: 2, order: 1, median: 100 },
      { repetition: 3, order: 2, median: 150 },
    ]);
    const entry = contestOf(3);
    const report = reportOf([a, b], { contests: [entry] });

    const ratios = positionRatios(report, entry);

    expect(ratios).toStrictEqual([Math.log(110 / 100), Math.log(120 / 100), Math.log(150 / 200)]);
  });

  describe("when a repetition ran only one process", () => {
    it("leaves that repetition out", () => {
      const a = contenderOf("a", firstAt([100, 120]));
      const b = contenderOf("b", [{ repetition: 1, order: 2, median: 110 }]);
      const entry = contestOf(2);
      const report = reportOf([a, b], { contests: [entry] });

      const ratios = positionRatios(report, entry);

      expect(ratios).toStrictEqual([Math.log(110 / 100)]);
    });
  });

  describe("when a process ran in no repetition", () => {
    it("leaves it out", () => {
      const a = contenderOf("a", firstAt([100]));
      const [process] = a.measurements;
      const outside = { ...a, measurements: nonEmpty([process, { ...process, repetition: null }]) };
      const b = contenderOf("b", secondAt([110]));
      const entry = contestOf(1);
      const report = reportOf([outside, b], { contests: [entry] });

      const ratios = positionRatios(report, entry);

      expect(ratios).toStrictEqual([Math.log(110 / 100)]);
    });
  });
});

describe("analysisOptions", () => {
  it("reads the floor factors in the order given, with the paths and the table", () => {
    const options = analysisOptions(["kiwi", "fig"], {
      floorFactors: "2, 1.5",
      table: "fig",
      paths: ["banana.json"],
    });

    expect(options).toStrictEqual({ paths: ["banana.json"], floorFactors: [2, 1.5], table: "fig" });
  });

  it.each([
    { case: "an empty factor", floorFactors: "1,,7" },
    { case: "a word", floorFactors: "7,banana" },
    { case: "zero", floorFactors: "0.0" },
  ])("throws naming the factors when one is $case", ({ floorFactors }) => {
    const error = errorOf(() =>
      analysisOptions([], { floorFactors, table: undefined, paths: ["banana.json"] }),
    );

    expect(error.message).toMatch(wordsInOrder("floor-factors", floorFactors));
  });

  it("throws when no report is named", () => {
    expect(() => analysisOptions([], { floorFactors: "1", table: undefined, paths: [] })).toThrow(
      Error,
    );
  });
});

describe("runAnalysis", () => {
  let argv: string[];

  beforeEach(() => {
    argv = process.argv;
  });

  afterEach(() => {
    process.argv = argv;
  });

  /** Runs an analysis named `banana.ts` over the reports at `paths`, printing each report's path; records what it prints. */
  function analyzePaths(paths: readonly string[]) {
    process.argv = ["node", "banana.ts", ...paths];
    const lines = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const status = runAnalysis(
      "banana.ts",
      "usage: banana.ts <report.json>",
      (args) => ({ paths: args, floorFactors: [1] }),
      (reports) => reports.map(({ path }) => path),
    );
    return {
      status,
      lines: lines.mock.calls.map(([line]: unknown[]) => line),
      errors: errors.mock.calls.map(([line]: unknown[]) => line),
    };
  }

  it("prints the lines the analysis makes of the reports the arguments name, returning 0", () => {
    const path = reportFile(reportOf([]));

    const run = analyzePaths([path]);

    expect(run).toStrictEqual({ status: 0, lines: [path], errors: [] });
  });

  describe("when a report is of an interrupted run", () => {
    it("returns 2 naming the file", () => {
      const path = reportFile({ ...reportOf([]), interrupted: true });

      const run = analyzePaths([path]);

      expect({
        status: run.status,
        lines: run.lines,
        named: String(run.errors[0]).includes(path),
      }).toStrictEqual({
        status: 2,
        lines: [],
        named: true,
      });
    });
  });
});

describe("standardDeviation", () => {
  it("divides by one less than the count, as the sample standard deviation does", () => {
    const spread = standardDeviation([1, 3]);

    expect(spread).toBeCloseTo(Math.SQRT2, 12);
  });
});

describe("analyzeGaps", () => {
  it("counts a failed run apart from the runs it divides the calls by", () => {
    const base = contenderOver(CONTEST, "base", firstAt([100]));
    const slow = failedContender(CONTEST, "slow", []);
    const failedRun = contestReport(base, slow, 2);
    const steady = steadyAt(1.1);

    const lines = analyzedGaps([gapReport(steady), gapReport(steady), failedRun]);

    expect(lines.some((line) => wordsInOrder(CONTEST, "faster 2/2", "failed 1").test(line))).toBe(
      true,
    );
  });

  it("counts a run whose contender was not timed as failed", () => {
    const report = gapReport(steadyAt(1.1));
    const [base, slow] = report.results;
    if (base === undefined || slow?.status !== "ok") throw new Error("expected two results");
    const notTimed = { ...report, results: [base, { ...slow, time: null }] };

    const lines = analyzedGaps([gapReport(steadyAt(1.1)), notTimed]);

    expect(lines.some((line) => wordsInOrder(CONTEST, "faster 1/1", "failed 1").test(line))).toBe(
      true,
    );
  });
});

/**
 * A run of the gap contest `name` whose slow contender reads base's 100 ns times e to each of
 * `ratios`, one repetition per ratio, base first, at a timer resolution of 1 % of base's median.
 */
function gapReport(ratios: readonly number[], name = CONTEST): Report {
  const processes = (order: number, median: (ratio: number) => number) =>
    nonEmpty(
      ratios.map((ratio, index) => ({ repetition: index + 1, order, median: median(ratio) })),
    );
  const base = contenderOver(
    name,
    "base",
    processes(1, () => 100),
    { resolution: 1 },
  );
  const slow = contenderOver(
    name,
    "slow",
    processes(2, (ratio) => 100 * Math.exp(ratio)),
    { resolution: 1 },
  );
  const pair: ContestPair = { ...pairCalling(base.id), a: base.id, b: slow.id };
  const contenders = [contender(base.id, 100), contender(slow.id, 100)];
  return reportOf([base, slow], {
    contests: [contest(name, ratios.length, contenders, [pair])],
  });
}

/** The lines `analyzeGaps` prints for `reports`, read from `kiwi-1.json` on, at the floor factors 1, 1.25, 1.5 and 2. */
function analyzedGaps(reports: readonly Report[], table?: string): string[] {
  const options = { paths: [], floorFactors: [1, 1.25, 1.5, 2] };
  return analyzeGaps(readReports(reports), table === undefined ? options : { ...options, table });
}

/** `report` with its one contest's pair calling `faster`, a tie on the repetitions when `null`; without a pair when `undefined`. */
function calling(report: Report, faster: string | null | undefined): Report {
  const [entry] = report.contests;
  const [pair] = entry?.pairs ?? [];
  if (entry === undefined || pair === undefined) throw new Error("expected a judged contest");
  const pairs: ContestPair[] =
    faster === undefined ? [] : [{ ...pair, faster, tie: faster === null ? "repetitions" : null }];
  return { ...report, contests: [{ ...entry, pairs }] };
}

describe("analyzeGaps's calls", () => {
  it.each<{
    contest: string;
    faster: (base: string, slow: string) => string | null;
    calls: string;
  }>([
    {
      contest: "calling base faster",
      faster: (base) => base,
      calls: "faster 1/1 (100 %), slow 0, tie 0",
    },
    {
      contest: "calling slow faster",
      faster: (_base, slow) => slow,
      calls: "faster 0/1 (0 %), slow 1, tie 0",
    },
    { contest: "calling a tie", faster: () => null, calls: "faster 0/1 (0 %), slow 0, tie 1" },
  ])("counts a run $contest", ({ faster, calls }) => {
    const report = gapReport(steadyAt(1.1));
    const called = calling(report, faster(`${CONTEST}/base`, `${CONTEST}/slow`));

    const lines = analyzedGaps([called], "calls");

    expect(lines.some((line) => line.includes(calls))).toBe(true);
  });

  it("counts a repetition 4.9 % below the estimate as an outlier, a factor of over 1.05 from it", () => {
    const center = Array.from({ length: 11 }, () => Math.log(1.1));
    const below = Math.log(1.1 * (1 - 0.049));
    const report = gapReport([...center, below]);

    const lines = analyzedGaps([report], "calls");

    expect(lines.some((line) => wordsInOrder("1 repetitions", "4.61").test(line))).toBe(true);
  });

  it("counts as outliers the repetitions more than a factor of 1.05 from the estimate, on either side", () => {
    const center = Array.from({ length: 11 }, () => Math.log(1.1));
    const near = [Math.log(1.06), Math.log(1.14)];
    const far = [Math.log(1.04), Math.log(1.16)];
    const report = gapReport([...center, ...near, ...far]);

    const lines = analyzedGaps([report], "calls");

    expect(lines.some((line) => wordsInOrder("2 repetitions", "4.00", "16.00").test(line))).toBe(
      true,
    );
  });

  it("lists a tied run's repetitions under its cell, naming the run", () => {
    const tied = calling(gapReport(steadyAt(1.1)), null);

    const lines = analyzedGaps([gapReport(steadyAt(1.1)), tied], "calls");

    expect(lines.some((line) => wordsInOrder("tie in run 2", "repetitions").test(line))).toBe(true);
  });

  describe("when a run's contest judged no pair", () => {
    const withoutPair = calling(gapReport([...steadyAt(1.1), ...steadyAt(1.1)]), undefined);

    it("counts the run as failed", () => {
      const lines = analyzedGaps([gapReport(steadyAt(1.1)), withoutPair], "calls");

      expect(lines.some((line) => wordsInOrder("faster 1/1", "failed 1").test(line))).toBe(true);
    });

    it("leaves its repetitions out of the estimate", () => {
      const lines = analyzedGaps([gapReport(steadyAt(1.1)), withoutPair], "calls");

      expect(lines.some((line) => /slow\/base: .*, n 7$/u.test(line))).toBe(true);
    });
  });

  describe("when no run has a repetition both contenders ran", () => {
    it("throws a RangeError naming the cell", () => {
      const base = contenderOver(CONTEST, "base", firstAt([100]));
      const slow = failedContender(CONTEST, "slow", []);

      const error = errorOf(() => analyzedGaps([contestReport(base, slow, 1)]));

      expect(error).toBeInstanceOf(RangeError);
      expect(error.message).toMatch(wordsInOrder("node", CONTEST));
    });
  });
});

describe("analyze-gaps's floors table", () => {
  // Windows of 7, read in each run apart: the first run holds three full windows and 3 repetitions
  // left over, the second one full window and 4 left over. Read as one series, the 35 repetitions
  // would make five windows.
  const leftOver = [0.05, 0.05, 0.05];
  const reports = [
    gapReport([...steadyAt(1.011), ...steadyAt(1.022), ...steadyAt(1 / 1.016), ...leftOver]),
    gapReport([...FAILING_WINDOW, ...leftOver, 0.05]),
  ];

  it.each([
    { factor: "1.25×", counts: ["4", "2", "1 of 2", "97.47 %"] },
    { factor: "2×", counts: ["4", "1", "0 of 1", "95.00 %"] },
  ])(
    "prints at $factor the windows of every run, those showing a verdict, the wrong ones among them and the exact 95 % bound on their share",
    ({ factor, counts }) => {
      const lines = analyzedGaps(reports, "floors");

      const printed = ["windows", "verdicts", "wrong", "bound"].map((column) =>
        cellAt(lines, column, `node ${CONTEST}`, factor),
      );

      expect(printed).toStrictEqual(counts);
    },
  );

  it("prints - for the bound when no window shows a verdict", () => {
    const lines = analyzedGaps([gapReport(FAILING_WINDOW)], "floors");

    const printed = ["windows", "verdicts", "wrong", "bound"].map((column) =>
      cellAt(lines, column, `node ${CONTEST}`, "1×"),
    );

    expect(printed).toStrictEqual(["1", "0", "0 of 0", "-"]);
  });

  it("prints a row per factor --floor-factors names", () => {
    const path = reportFile(gapReport(steadyAt(1.022)));

    const run = runScript("analyze-gaps.ts", [
      "--floor-factors",
      "1.5,3",
      "--table",
      "floors",
      path,
    ]);

    const factors = tableRows(run.stdout.split("\n"))
      .slice(1)
      .map((cells) => cells[1]);
    expect(factors).toStrictEqual(["1.5×", "3×"]);
  });
});

describe("analyze-gaps's --table", () => {
  /** Two runs of a contest over 100 repetitions spread far apart, wide enough to fill every column. */
  function wideReports(): Report[] {
    const report = gapReport(WIDE_RATIOS, "allocating-1000");
    return [report, report];
  }

  it("prints no table line longer than 100 characters", () => {
    const reports = wideReports();

    const lines = analyzedGaps(reports).filter((line) => !line.startsWith("#"));

    expect(lines.filter((line) => line.length > 100)).toStrictEqual([]);
  });
});

/** A report of the contest between `first` and `second` over `repetitionCount` repetitions, judged by `pairs`. */
function contestReport(
  first: Result,
  second: Result,
  repetitionCount: number,
  pairs: readonly ContestPair[] = [],
): Report {
  const contenders = [contender(first.id, 100), contender(second.id, 100)];
  return reportOf([first, second], {
    contests: [contest(CONTEST, repetitionCount, contenders, pairs)],
  });
}

describe("the contest scripts' count options", () => {
  describe("when a count is not a whole number of 1 or more", () => {
    it.each([
      { script: "analyze-aa.ts", option: "--cells", value: "0", rest: ["kiwi.json"] },
      { script: "count.ts", option: "--rounds", value: "0", rest: [] },
      { script: "judge-cost.ts", option: "--runs", value: "0", rest: [] },
    ])(
      "exits 2 in $script, naming the script, $option and the value",
      ({ script, option, value, rest }) => {
        const run = runScript(script, [option, value, ...rest]);

        const line = firstLine(run.stderr);
        expect({
          status: run.status,
          prefixed: line.startsWith(`${script}: `),
          named: line.includes(option) && wordsInOrder(value).test(line.slice(script.length + 2)),
        }).toStrictEqual({ status: 2, prefixed: true, named: true });
      },
    );
  });
});

describe("signedPercent", () => {
  it.each([
    { fraction: 0, printed: "+0.00 %" },
    { fraction: -0.125, printed: "-12.50 %" },
  ])("prints $fraction as $printed", ({ fraction, printed }) => {
    const percent = signedPercent(fraction);

    expect(percent).toBe(printed);
  });
});
