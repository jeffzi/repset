import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { analyzeAa, nullWindows, timerFloor } from "../../scripts/design/contests/analyze-aa.js";
import { analyzeGaps, callOf, type GapCall } from "../../scripts/design/contests/analyze-gaps.js";
import { logRatios, positionRatios, signedPercent } from "../../scripts/design/contests/report.js";
import type { Contest, ContestPair, MeasuredResult, Report, Result } from "../../src/report.js";
import { errorOf } from "../helpers/error-of.js";
import { ROOT } from "../helpers/fixture-path.js";
import {
  contender,
  contenderOver,
  contest,
  failedContender,
  reportOf,
} from "../helpers/report-results.js";
import type { Process } from "../helpers/report-results.js";
import { temporaryProject } from "../helpers/temporary-dir.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

const CONTEST = "apple";
const A = `${CONTEST}/a`;
const B = `${CONTEST}/b`;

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

/** The processes of a contender that ran at `order` in every repetition, at `medians` from repetition 1. */
function processesAt(
  order: number,
  medians: readonly [number, ...number[]],
): [Process, ...Process[]] {
  const [first, ...rest] = medians;
  return [
    { repetition: 1, order, median: first },
    ...rest.map((median, index) => ({ repetition: index + 2, order, median })),
  ];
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
  it("returns ln(median_b / median_a) per repetition, in repetition order", () => {
    const a = contenderOf("a", firstAt([100, 200, 400]));
    // b lists repetition 3 before 1.
    const b = contenderOf("b", [
      { repetition: 3, order: 2, median: 360 },
      { repetition: 1, order: 2, median: 110 },
      { repetition: 2, order: 2, median: 220 },
    ]);
    const entry = contestOf(3);
    const report = reportOf([a, b], { contests: [entry] });

    const ratios = logRatios(report, entry, A, B);

    expect(ratios).toStrictEqual([Math.log(110 / 100), Math.log(220 / 200), Math.log(360 / 400)]);
  });

  describe("when the contenders ran different repetitions", () => {
    it("throws a RangeError naming each contender and the repetitions it ran alone", () => {
      const a = contenderOf("a", firstAt([100, 200, 400]));
      const b = contenderOf("b", [
        { repetition: 1, order: 2, median: 110 },
        { repetition: 3, order: 2, median: 360 },
        { repetition: 4, order: 2, median: 500 },
      ]);
      const entry = contestOf(4);
      const report = reportOf([a, b], { contests: [entry] });

      const error = errorOf(() => logRatios(report, entry, A, B));

      expect(error).toBeInstanceOf(RangeError);
      expect(error.message).toMatch(wordsInOrder(A, 2, B, 4));
    });
  });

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

// Window 1 agrees in sign (p 2/128); window 2 alternates (p 1); the 15th ratio is left over.
const WINDOWED_RATIOS = [
  0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.01, -0.02, 0.03, -0.04, 0.05, -0.06, 0.07, 0.08,
];

describe("nullWindows", () => {
  it("counts the disjoint windows of the given size, dropping the remainder", () => {
    const counted = nullWindows(WINDOWED_RATIOS, 7);

    expect(counted.windows).toBe(2);
  });

  it("counts the windows at p ≤ 0.05", () => {
    const counted = nullWindows(WINDOWED_RATIOS, 7);

    expect(counted.reaching).toBe(1);
  });
});

describe("timerFloor", () => {
  describe("when the contenders' timers differ", () => {
    it("takes the coarser contender's timer over the smaller headline median", () => {
      // a's headline resolution is 10 ns per call, b's 15 ns; b's headline median, 500 ns, is under
      // every process median, so only the larger resolution over the smaller headline gives 15 / 500.
      const a = contenderOf("a", firstAt([1000, 1000]), { resolution: 10 });
      const measuredB = contenderOf("b", secondAt([1000, 1000]));
      const b: MeasuredResult = {
        ...measuredB,
        time: { unit: "ns/call", median: 500, resolution: 15 },
      };
      const entry = contestOf(2);
      const report = reportOf([a, b], { contests: [entry] });

      const floor = timerFloor(report, entry, { a: A, b: B });

      expect(floor.resolution).toBeCloseTo(0.03, 12);
      expect(floor.floor).toBeCloseTo(0.0375, 12);
    });
  });

  describe("when the contest has no timed contender", () => {
    it("throws a RangeError", () => {
      const entry = contestOf(2);
      const report = reportOf([], { contests: [entry] });

      const error = errorOf(() => timerFloor(report, entry, { a: A, b: B }));

      expect(error).toBeInstanceOf(RangeError);
    });
  });
});

/** The pair of the contest's two contenders, called with `faster`. */
function pairCalling(faster: string | null): ContestPair {
  return {
    a: A,
    b: B,
    ratio: 1.05,
    interval: [1.01, 1.09],
    p: 0.0156,
    pAdjusted: 0.0156,
    faster,
    tie: faster === null ? "repetitions" : null,
  };
}

describe("analyzeGaps", () => {
  it("counts one contest's calls over every report given", () => {
    const report = (): Report => {
      const base = contenderOver(CONTEST, "base", firstAt([100, 101, 102, 103, 104, 105, 106]));
      const slow = contenderOver(CONTEST, "slow", secondAt([110, 111, 112, 113, 114, 115, 116]));
      const pair: ContestPair = {
        ...pairCalling(`${CONTEST}/base`),
        a: `${CONTEST}/base`,
        b: `${CONTEST}/slow`,
      };
      return contestReport(base, slow, 7, [pair]);
    };

    const lines = analyzeGaps([
      { path: "kiwi.json", report: report() },
      { path: "plum.json", report: report() },
    ]);

    expect(lines.some((line) => wordsInOrder(CONTEST, "faster 2/2").test(line))).toBe(true);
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

/** Runs the contest script `script` with `args` from the repository root. */
function runScript(script: string, args: readonly string[]): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", `scripts/design/contests/${script}`, ...args],
    { cwd: ROOT, encoding: "utf8" },
  );
}

/** The first line of `text`. */
function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

/** The path of a fresh file `name` holding `value` as JSON. */
function jsonFile(name: string, value: unknown): string {
  return join(temporaryProject("design-contests-", { [name]: JSON.stringify(value) }), name);
}

/** The path of a fresh file holding `report` as JSON. */
function reportFile(report: Report): string {
  return jsonFile("kiwi.json", report);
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

// Each script reads the contender keys of its own bench file.
describe.each([
  { script: "analyze-aa.ts", first: "a", second: "b" },
  { script: "analyze-gaps.ts", first: "base", second: "slow" },
])("$script", ({ script, first, second }) => {
  const name = script.replace(/\.ts$/u, "");
  const firstId = `${CONTEST}/${first}`;
  const secondId = `${CONTEST}/${second}`;

  describe("when the contenders ran different repetitions", () => {
    it("exits 2 with one line naming each contender", () => {
      const firstResult = contenderOver(CONTEST, first, firstAt([100, 200, 400]));
      const secondResult = contenderOver(CONTEST, second, [
        { repetition: 1, order: 2, median: 110 },
        { repetition: 3, order: 2, median: 360 },
        { repetition: 4, order: 2, median: 500 },
      ]);
      const path = reportFile(contestReport(firstResult, secondResult, 4));

      const run = runScript(script, [path]);

      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(new RegExp(String.raw`^${name}: [^\n]*\n$`, "u"));
      expect(run.stderr).toMatch(wordsInOrder(firstId, secondId));
    });
  });

  describe("when the report is good", () => {
    it("exits 0 printing the contest", () => {
      const medians = [100, 101, 102, 103, 104, 105, 106] as const;
      const firstResult = contenderOver(CONTEST, first, firstAt(medians));
      const secondResult = contenderOver(
        CONTEST,
        second,
        secondAt([110, 111, 112, 113, 114, 115, 116]),
      );
      const pair: ContestPair = { ...pairCalling(firstId), a: firstId, b: secondId };
      const path = reportFile(contestReport(firstResult, secondResult, medians.length, [pair]));

      const run = runScript(script, [path]);

      expect(run.status).toBe(0);
      expect(run.stdout).toMatch(wordsInOrder(CONTEST));
    });
  });
});

describe("analyze-aa", () => {
  it("names each report's path and seed in its header", () => {
    const report = reportOf([], { contests: [contestOf(7)], seed: 1234 });

    const [header] = analyzeAa([{ path: "kiwi.json", report }], { paths: [], window: 7 });

    expect(header).toMatch(wordsInOrder("kiwi.json", 1234));
  });

  describe("when the contest tied on the timer", () => {
    it("prints the gap the floor held, whichever contender the ratio favors", () => {
      const medians = [100, 101, 102, 103, 104, 105, 106] as const;
      const a = contenderOf("a", firstAt(medians));
      const b = contenderOf("b", secondAt(medians));
      const tied: ContestPair = { ...pairCalling(null), ratio: 1 / 1.02, tie: "timer" };
      const entry = contestOf(medians.length, [tied]);
      const report = reportOf([a, b], { contests: [entry] });

      const lines = analyzeAa([{ path: "kiwi.json", report }], { paths: [], window: 7 });

      expect(lines.some((line) => wordsInOrder("timer", "2.000").test(line))).toBe(true);
    });
  });

  describe("when the contenders are not named a and b", () => {
    it("reads its two contenders in id order", () => {
      const medians = [100, 101, 102, 103, 104, 105, 106] as const;
      const base = contenderOver(CONTEST, "base", firstAt(medians));
      const slow = contenderOver(CONTEST, "slow", secondAt(medians));
      const tied: ContestPair = {
        ...pairCalling(null),
        a: `${CONTEST}/base`,
        b: `${CONTEST}/slow`,
        ratio: 1 / 1.02,
        tie: "timer",
      };
      const entry = contest(
        CONTEST,
        medians.length,
        [contender(`${CONTEST}/base`, 100), contender(`${CONTEST}/slow`, 100)],
        [tied],
      );
      const report = reportOf([base, slow], { contests: [entry] });

      const lines = analyzeAa([{ path: "kiwi.json", report }], { paths: [], window: 7 });

      expect(lines.some((line) => wordsInOrder("timer", "2.000").test(line))).toBe(true);
    });
  });

  describe("when the report lists the later name first", () => {
    it("takes the earlier name as a, so b/a reads the later one over it", () => {
      const base = contenderOver(CONTEST, "base", firstAt([100, 101, 102, 103, 104, 105, 106]));
      const slow = contenderOver(CONTEST, "slow", secondAt([110, 111, 112, 113, 114, 115, 116]));
      const entry = contest(
        CONTEST,
        7,
        [contender(`${CONTEST}/slow`, 113), contender(`${CONTEST}/base`, 103)],
        [],
      );
      const report = reportOf([slow, base], { contests: [entry] });

      const lines = analyzeAa([{ path: "kiwi.json", report }], { paths: [], window: 7 });

      expect(lines.some((line) => /b\/a: \+/u.test(line))).toBe(true);
    });
  });

  describe("when the test left the pair tied", () => {
    it("says the tie is on repetitions", () => {
      const medians = [100, 101, 102, 103, 104, 105, 106] as const;
      const a = contenderOf("a", firstAt(medians));
      const b = contenderOf("b", secondAt(medians));
      const entry = contestOf(medians.length, [pairCalling(null)]);
      const report = reportOf([a, b], { contests: [entry] });

      const lines = analyzeAa([{ path: "kiwi.json", report }], { paths: [], window: 7 });

      expect(lines.some((line) => wordsInOrder("tie", "on repetitions").test(line))).toBe(true);
    });
  });

  describe("when no cell count is given", () => {
    it("sets the joint level over the report's own contests", () => {
      const report = reportOf([], { contests: [contestOf(7), contestOf(7), contestOf(7)] });

      const [header] = analyzeAa([{ path: "kiwi.json", report }], { paths: [], window: 7 });

      expect(header).toMatch(/\/3$/u);
    });
  });

  describe("when a file is not a repset report", () => {
    it("exits 2 naming the file", () => {
      const path = jsonFile("banana.json", { banana: 1 });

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
        problem: "a cell count above 2^53",
        args: ["--cells", "9007199254740993", "kiwi.json"],
        named: "9007199254740993",
      },
    ])("exits 2 naming $problem", ({ args, named }) => {
      const run = runScript("analyze-aa.ts", args);

      expect(run.status).toBe(2);
      expect(firstLine(run.stderr)).toMatch(/^analyze-aa: /u);
      expect(firstLine(run.stderr)).toMatch(wordsInOrder(named));
    });
  });

  describe("when no report is named", () => {
    it("exits 2 with a message before the usage", () => {
      const run = runScript("analyze-aa.ts", ["--window", "7"]);

      expect(run.status).toBe(2);
      expect(firstLine(run.stderr)).toMatch(/^analyze-aa: /u);
    });
  });
});

describe("the contest scripts' count options", () => {
  describe("when a count is not a whole number of 1 or more", () => {
    it("exits 2 with the same sentence in every script, naming the option, the value and the least count", () => {
      const rejected = [
        {
          script: "analyze-aa.ts",
          name: "analyze-aa",
          option: "--cells",
          value: "0",
          rest: ["kiwi.json"],
        },
        { script: "count.ts", name: "count.ts", option: "--pairs", value: "0", rest: [] },
        { script: "judge-cost.ts", name: "judge-cost.ts", option: "--runs", value: "x", rest: [] },
      ];

      const outcomes = rejected.map(({ script, name, option, value, rest }) => {
        const run = runScript(script, [option, value, ...rest]);
        const line = firstLine(run.stderr);
        return {
          status: run.status,
          prefixed: line.startsWith(`${name}: `),
          sentence: line
            .slice(name.length + 2)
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
  describe("when no report is named", () => {
    it("exits 2 with a message before the usage", () => {
      const run = runScript("analyze-gaps.ts", []);

      expect(run.status).toBe(2);
      expect(firstLine(run.stderr)).toMatch(/^analyze-gaps: /u);
    });
  });

  describe("when a cell has no shared repetition", () => {
    it("exits 2 with one line naming the cell", () => {
      const base = contenderOver(CONTEST, "base", firstAt([100]));
      const slow = failedContender(CONTEST, "slow", []);
      const path = reportFile(contestReport(base, slow, 1));

      const run = runScript("analyze-gaps.ts", [path]);

      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(/^analyze-gaps: [^\n]*\n$/u);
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
    expect(signedPercent(fraction)).toBe(printed);
  });
});
