import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { analyzeGaps } from "../../scripts/design/contests/analyze-gaps.js";
import {
  analysisOptions,
  positionRatios,
  pText,
  readWindows,
  runAnalysis,
  standardDeviation,
  tableNames,
} from "../../scripts/design/contests/report.js";
import type { Contest, ContestPair, MeasuredResult, Report, Result } from "../../src/report.js";
import {
  A,
  B,
  cellAt,
  CONTEST,
  FAILING_WINDOW,
  nonEmpty,
  pairCalling,
  readReports,
  steadyAt,
  WIDE_RATIOS,
} from "../contest-scripts.js";
import { errorOf } from "../error-of.js";
import { runtimeOf } from "../fake-children.js";
import { reportFile } from "../report-file.js";
import {
  CHROMIUM_150,
  contender,
  contenderOver,
  contest,
  failedContender,
  onRuntime,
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
});

describe("analysisOptions", () => {
  it("throws naming the tables when the one asked for is none of them", () => {
    const error = errorOf(() =>
      analysisOptions(["kiwi", "fig"], ["--table", "cherry", "banana.json"]),
    );

    expect(error.message).toMatch(wordsInOrder("kiwi", "fig"));
  });

  it("throws when no report is named", () => {
    expect(() => analysisOptions([], [])).toThrow(Error);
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
    const status = runAnalysis("banana.ts", "usage: banana.ts <report.json>", [], (reports) =>
      reports.map(({ path }) => path),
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

describe("readWindows", () => {
  it("passes a window at p 6/128", () => {
    const [window] = readWindows([0.01, -0.02, 0.03, 0.04, 0.05, 0.06, 0.07]);

    expect(window?.passing).toBe(true);
  });
});

describe("tableNames", () => {
  it("returns only the table asked for", () => {
    const names = tableNames(["kiwi", "fig"], "fig");

    expect(names).toStrictEqual(["fig"]);
  });

  it("returns every table when none is asked for", () => {
    const names = tableNames(["kiwi", "fig"], undefined);

    expect(names).toStrictEqual(["kiwi", "fig"]);
  });
});

describe("standardDeviation", () => {
  it("divides by one less than the count, as the sample standard deviation does", () => {
    const spread = standardDeviation([1, 3]);

    expect(spread).toBeCloseTo(Math.SQRT2, 12);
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

/** The results and contests of `reports` in one report. */
function merged(reports: readonly Report[]): Report {
  return reportOf(
    reports.flatMap(({ results }) => results),
    { contests: reports.flatMap(({ contests }) => contests) },
  );
}

/** `report` as it would read run on `runtime`. */
function reportOn(report: Report, runtime: Result["runtime"]): Report {
  return {
    ...report,
    results: report.results.map((result) => onRuntime(result, runtime)),
    contests: report.contests.map((entry) => onRuntime(entry, runtime)),
  };
}

/** The lines `analyzeGaps` prints for `reports`, read from `kiwi-1.json` on. */
function analyzedGaps(reports: readonly Report[], table?: string): string[] {
  return analyzeGaps(readReports(reports), { paths: [], table });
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

describe("analyzeGaps", () => {
  it("counts a run whose contender was not timed as failed, apart from the runs it divides the calls by", () => {
    const report = gapReport(steadyAt(1.1));
    const [base, slow] = report.results;
    if (base === undefined || slow?.status !== "ok") throw new Error("expected two results");
    const notTimed = { ...report, results: [base, { ...slow, time: null }] };

    const lines = analyzedGaps([gapReport(steadyAt(1.1)), notTimed]);

    expect(lines.some((line) => wordsInOrder(CONTEST, "faster 1/1", "failed 1").test(line))).toBe(
      true,
    );
  });

  it("prints lines of at most 100 characters, outliers and a tied run's repetitions included", () => {
    const report = gapReport(WIDE_RATIOS, "allocating-1000");

    const lines = analyzedGaps([report, calling(report, null)]);

    expect({
      tied: lines.some((line) => line.includes("tie in run 2")),
      long: lines.filter((line) => !line.startsWith("#") && line.length > 100),
    }).toStrictEqual({ tied: true, long: [] });
  });

  describe("with the calls table", () => {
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

    it("lists a tied run's ratios, naming the run", () => {
      const tied = calling(gapReport(steadyAt(1.1)), null);

      const lines = analyzedGaps([gapReport(steadyAt(1.1)), tied], "calls");

      expect(lines.some((line) => wordsInOrder("tie in run 2", "10.00", "10.00").test(line))).toBe(
        true,
      );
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

  describe("with the floors table", () => {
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

    describe("when a contest ran on two entries of one runtime", () => {
      it("prints the windows of each entry's own processes", () => {
        const report = merged([
          reportOn(gapReport(steadyAt(1.1)), runtimeOf("chromium")),
          reportOn(gapReport([...steadyAt(1.1), ...steadyAt(1.1)]), CHROMIUM_150),
        ]);

        const lines = analyzedGaps([report], "floors");

        const windows = ["chromium", "chromium@150"].map((entry) =>
          cellAt(lines, "windows", `${entry} ${CONTEST}`, "1×"),
        );
        expect(windows).toStrictEqual(["1", "2"]);
      });
    });

    describe("when a run's contest judged no pair", () => {
      it("adds none of its windows", () => {
        const withoutPair = calling(gapReport([...steadyAt(1.1), ...steadyAt(1.1)]), undefined);

        const lines = analyzedGaps([gapReport(steadyAt(1.1)), withoutPair], "floors");

        expect(cellAt(lines, "windows", `node ${CONTEST}`, "1×")).toBe("1");
      });
    });
  });
});

describe("pText", () => {
  it.each([
    { side: "below 0.001", p: 0.000488, text: "4.88e-4" },
    { side: "at 0.001", p: 0.001, text: "0.00100" },
  ])("prints a p-value $side as $text", ({ p, text }) => {
    const printed = pText(p);

    expect(printed).toBe(text);
  });
});
