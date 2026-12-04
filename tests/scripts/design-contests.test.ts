import { describe, expect, it } from "vitest";

import { analyzeGaps, callOf, type GapCall } from "../../scripts/design/contests/analyze-gaps.js";
import {
  logRatios,
  positionRatios,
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
  reportFile,
  runScript,
  sortedRows,
  steadyAt,
  tableRows,
  WIDE_RATIOS,
} from "../helpers/contest-scripts.js";
import {
  contender,
  contenderOver,
  contest,
  failedContender,
  processesAt,
  reportOf,
} from "../helpers/report-results.js";
import type { Process } from "../helpers/report-results.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const STEADY_MEDIANS = [100, 101, 102, 103, 104, 105, 106] as const;
const SLOWER_MEDIANS = [110, 111, 112, 113, 114, 115, 116] as const;
const BASE = `${CONTEST}/base`;
const SLOW = `${CONTEST}/slow`;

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

describe("logRatios", () => {
  describe("when a contender failed", () => {
    it("returns null", () => {
      const a = contenderOf("a", firstAt([100]));
      const failed = failedContender(CONTEST, "b", firstAt([110]));
      const entry = contestOf(1);
      const report = reportOf([a, failed], { contests: [entry] });

      const ratios = logRatios(report, entry, A, B);

      expect(ratios).toBeNull();
    });
  });

  describe("when a contender ran but was not timed", () => {
    it("returns null", () => {
      const a = contenderOf("a", firstAt([100]));
      const noTime: MeasuredResult = { ...contenderOf("b", secondAt([110])), time: null };
      const entry = contestOf(1);
      const report = reportOf([a, noTime], { contests: [entry] });

      const ratios = logRatios(report, entry, A, B);

      expect(ratios).toBeNull();
    });
  });
});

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
});

describe("standardDeviation", () => {
  it("divides by one less than the count, as the sample standard deviation does", () => {
    const spread = standardDeviation([1, 3]);

    expect(spread).toBeCloseTo(Math.SQRT2, 12);
  });
});

describe("analyzeGaps", () => {
  it("counts one contest's calls over every report given", () => {
    const report = (): Report => {
      const base = contenderOver(CONTEST, "base", firstAt(STEADY_MEDIANS));
      const slow = contenderOver(CONTEST, "slow", secondAt(SLOWER_MEDIANS));
      const pair: ContestPair = { ...pairCalling(BASE), a: BASE, b: SLOW };
      return contestReport(base, slow, 7, [pair]);
    };

    const lines = analyzedGaps([report(), report()]);

    expect(lines.some((line) => wordsInOrder(CONTEST, "faster 2/2").test(line))).toBe(true);
  });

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

  it("counts as outliers the repetitions further than 5 % from the estimate, on either side", () => {
    const center = Array.from({ length: 11 }, () => Math.log(1.1));
    const near = [Math.log(1.06), Math.log(1.14)];
    const far = [Math.log(1.04), Math.log(1.16)];
    const report = gapReport([...center, ...near, ...far]);

    const lines = analyzedGaps([report], "calls");

    expect(lines.some((line) => wordsInOrder("2 repetitions", "4.00", "16.00").test(line))).toBe(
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
    { factor: "1×", counts: ["4", "3", "1 of 3", "86.46 %"] },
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
  const GAP_TABLES = ["calls", "floors"];

  /** Two runs of a contest over 100 repetitions spread far apart, wide enough to fill every column. */
  function wideReports(): Report[] {
    const report = gapReport(WIDE_RATIOS, "allocating-1000");
    return [report, report];
  }

  it("prints with each name a part of the full output, the parts together making all of it", () => {
    const reports = wideReports();

    const parts = GAP_TABLES.map((table) => tableRows(analyzedGaps(reports, table)));

    expect(sortedRows(parts.flat())).toStrictEqual(sortedRows(tableRows(analyzedGaps(reports))));
  });

  it("prints no table line longer than 100 characters", () => {
    const reports = wideReports();

    const lines = analyzedGaps(reports).filter((line) => !line.startsWith("#"));

    expect(lines.filter((line) => line.length > 100)).toStrictEqual([]);
  });

  describe("when it names no table", () => {
    it("exits 2 listing the table names", () => {
      const run = runScript("analyze-gaps.ts", ["--table", "banana", "kiwi.json"]);

      expect(run.status).toBe(2);
      expect(GAP_TABLES.filter((name) => !run.stderr.includes(name))).toStrictEqual([]);
    });
  });
});

describe("callOf", () => {
  it.each<{ contest: string; pair: ContestPair | undefined; call: GapCall }>([
    { contest: "calling the faster contender", pair: pairCalling(A), call: "faster" },
    { contest: "calling the slower contender", pair: pairCalling(B), call: "slower" },
    { contest: "calling a tie", pair: pairCalling(null), call: "tie" },
    { contest: "with no pair", pair: undefined, call: "failed" },
  ])("classifies a contest $contest as $call", ({ pair, call }) => {
    const classified = callOf(pair, A);

    expect(classified).toBe(call);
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

describe.each([
  { script: "analyze-aa.ts", emptyArgs: ["--window", "7"] },
  { script: "analyze-gaps.ts", emptyArgs: [] },
])("$script", ({ script, emptyArgs }) => {
  describe("when no report is named", () => {
    it("exits 2 with a message before the usage", () => {
      const run = runScript(script, emptyArgs);

      expect(run.status).toBe(2);
      expect(firstLine(run.stderr)).toMatch(new RegExp(`^${script}: `, "u"));
    });
  });
});

describe("the contest scripts' count options", () => {
  describe("when a count is not a whole number of 1 or more", () => {
    it("exits 2 with the same sentence in every script, naming the option, the value and the least count", () => {
      const rejected = [
        { script: "analyze-aa.ts", option: "--cells", value: "0", rest: ["kiwi.json"] },
        { script: "count.ts", option: "--rounds", value: "0", rest: [] },
        { script: "judge-cost.ts", option: "--runs", value: "x", rest: [] },
      ];

      const outcomes = rejected.map(({ script, option, value, rest }) => {
        const run = runScript(script, [option, value, ...rest]);
        const line = firstLine(run.stderr);
        return {
          status: run.status,
          prefixed: line.startsWith(`${script}: `),
          sentence: line
            .slice(script.length + 2)
            .replace(option, "<option>")
            .replace(new RegExp(String.raw`(?<![\w-])${value}(?![\w-])`, "u"), "<value>"),
        };
      });

      const [first] = outcomes;
      expect(first?.sentence).toContain("<option>");
      expect(first?.sentence).toContain("<value>");
      expect(first?.sentence).toMatch(wordsInOrder(1));
      expect(outcomes).toStrictEqual(
        rejected.map(() => ({ status: 2, prefixed: true, sentence: first?.sentence })),
      );
    });
  });
});

describe("analyze-gaps", () => {
  describe("when a cell has no shared repetition", () => {
    it("exits 2 with one line naming the cell", () => {
      const base = contenderOver(CONTEST, "base", firstAt([100]));
      const slow = failedContender(CONTEST, "slow", []);
      const path = reportFile(contestReport(base, slow, 1));

      const run = runScript("analyze-gaps.ts", [path]);

      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(/^analyze-gaps\.ts: [^\n]*\n$/u);
      expect(run.stderr).toMatch(wordsInOrder("node", CONTEST));
    });
  });
});

describe("signedPercent", () => {
  it.each([
    { fraction: 0.05, printed: "+5.00 %" },
    { fraction: 0, printed: "+0.00 %" },
    { fraction: -0.125, printed: "-12.50 %" },
  ])("prints $fraction as $printed", ({ fraction, printed }) => {
    const percent = signedPercent(fraction);

    expect(percent).toBe(printed);
  });
});
