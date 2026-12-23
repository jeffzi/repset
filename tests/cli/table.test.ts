import { stripVTControlCharacters } from "node:util";

import { describe, expect, it } from "vitest";

import { failureLines } from "../../src/cli/table.js";
import { paint, visibleWidth } from "../../src/cli/terminal-text.js";
import type { Contest, ContestPair, MeasuredResult, Result } from "../../src/report.js";
import type { NotComparedReason } from "../../src/returned-value-comparison.js";
import { found } from "../fake-children.js";
import { repeated } from "../repeated.js";
import {
  cellsOf,
  contender,
  contenderOver,
  contenderResult,
  contest,
  failed,
  failedContender,
  flatStats,
  judgedContest,
  measured,
  onRuntime,
  pair,
  processesAt,
  rowIndex,
  type Runtime,
  type Stats,
  tableLines,
} from "../report-results.js";

/** Statistics whose times and sample count print wider than those of `flatStats(812)`. */
const WIDE_STATS: Stats = { ...flatStats(4656), p75: 2_340_000, sampleCount: 1200 };

/** The results of the two contenders of `judgedContest(name, …, [fast, slow])`. */
function judgedResults(name: string, [fast, slow]: readonly [string, string]): MeasuredResult[] {
  return [contenderResult(name, fast, 100), contenderResult(name, slow, 200)];
}

/** A contest not judged over 9 repetitions, one contender measured and one failed, with its results. */
function unfinishedContest(
  name: string,
  [finished, failedKey]: readonly [string, string],
  median: number,
): { results: Result[]; entry: Contest } {
  return {
    results: [contenderResult(name, finished, median), failedContender(name, failedKey, [])],
    entry: contest(
      name,
      9,
      [contender(`${name}/${finished}`, median), contender(`${name}/${failedKey}`, null)],
      [],
    ),
  };
}

/** A contest of two finished contenders not judged over `repetitions` repetitions, with its results. */
function notJudgedContest(
  repetitions: number,
  name = "concat",
): { results: Result[]; entry: Contest } {
  return {
    results: [contenderResult(name, "join", 806), contenderResult(name, "loop", 1880)],
    entry: contest(
      name,
      repetitions,
      [contender(`${name}/join`, 806), contender(`${name}/loop`, 1880)],
      [],
    ),
  };
}

/** A contest not judged among loop and plus, each timed at `medians` from repetition 1, and join at 300 ns, with its results. */
function zeroMedianContest(medians: readonly [number, ...number[]]): {
  results: Result[];
  entry: Contest;
} {
  const [, ...rest] = medians;
  const results = [
    contenderOver("concat", "loop", processesAt(1, medians)),
    contenderOver("concat", "plus", processesAt(2, medians)),
    contenderOver("concat", "join", processesAt(3, [300, ...rest.map(() => 300)])),
  ];
  return {
    results,
    entry: contest(
      "concat",
      medians.length,
      results.map(({ id, time }) => contender(id, time?.median ?? null)),
      [],
    ),
  };
}

/** `entry` as it reads when its contenders returned different results. */
function withDifferentResults(entry: Contest): Contest {
  return { ...entry, resultCheck: "different" };
}

/** `entry` with each contender `reasons` names by id not compared for that reason, and no other. */
function withNotCompared(
  entry: Contest,
  reasons: Readonly<Record<string, NotComparedReason>>,
): Contest {
  return {
    ...entry,
    contenders: entry.contenders.map((item) => ({
      ...item,
      notCompared: reasons[item.id] ?? null,
    })),
  };
}

/** The results of plain cases apple and cherry measured on Node. */
function twoPlainResults(): MeasuredResult[] {
  return ["apple", "cherry"].map((id) => measured(id, "node", flatStats(812)));
}

/** The keys of the contenders of `threeWayContest`, fastest first. */
const THREE_WAY = ["regex", "split", "scan"] as const;

/** The results of the contenders of `threeWayContest(name, …)` measured on Node. */
function threeWayResults(name: string): MeasuredResult[] {
  return THREE_WAY.map((key, index) => contenderResult(name, key, 100 + index));
}

/** A contest `name` over `repetitions` repetitions among regex, split and scan, its regex–split and split–scan pairs tied by the given kinds, or proven for the first when null. */
function threeWayContest(
  name: string,
  repetitions: number,
  [regexSplit, splitScan]: readonly [ContestPair["tie"], ContestPair["tie"]],
): Contest {
  return contest(
    name,
    repetitions,
    [
      contender(`${name}/regex`, 100, 1, 1),
      contender(`${name}/split`, 101, 1.01, 1),
      contender(`${name}/scan`, 102, 1.02, 2),
    ],
    [
      pair(
        name,
        ["regex", "split"],
        [1.01, [0.98, 1.03]],
        regexSplit === null ? { faster: "regex" } : { tie: regexSplit },
      ),
      pair(
        name,
        ["split", "scan"],
        [1.01, [0.98, 1.03]],
        splitScan === null ? { faster: "split" } : { tie: splitScan },
      ),
      pair(name, ["regex", "scan"], [1.02, [1.01, 1.03]], { faster: "regex" }),
    ],
  );
}

/** A pattern for a note line of contest `name` naming every key of `named`, none of `unnamed` and no case id, with `--contest-repetition-count repetitions` advice, or none when null. */
function notePattern(
  name: string,
  named: readonly string[],
  unnamed: readonly string[],
  repetitions: number | null,
): RegExp {
  const keys = [
    ...named.map((key) => `(?=.*\\b${key}\\b)`),
    ...unnamed.map((key) => `(?!.*\\b${key}\\b)`),
  ];
  const advice =
    repetitions === null
      ? "(?!.*--contest-repetition-count)"
      : `(?=.*--contest-repetition-count ${repetitions}\\b)`;
  return new RegExp(`^${keys.join("")}(?!.*${name}/)${advice}.*\\S`, "u");
}

/** The lines of the table of `results` with no finished contest, `contested` scheduled in a contest. */
function contestedTableLines(results: readonly Result[], contested: readonly string[]): string[] {
  return tableLines(results, [], { contested: new Set(contested) });
}

/** The footer of `lines`: its lines after the last blank line before the closing one. */
function footerLines(lines: readonly string[]): string[] {
  return lines.slice(lines.lastIndexOf("", -2) + 1, -1);
}

/** The line that says how to get functions ranked, as the footer of two measured plain cases holds it. */
function rankLine(): string | undefined {
  return footerLines(tableLines(twoPlainResults())).at(0);
}

/** The footer of the table of `results` and `contests`: its lines after the last block, joined. */
function footer(results: readonly Result[], contests: readonly Contest[]): string {
  return footerLines(tableLines(results, contests)).join("\n");
}

/** The lines between the first row of `key` and the next blank line. */
function notesUnder(lines: readonly string[], key: string): string[] {
  const row = lines.findIndex((line) => line.startsWith(`${key} `));
  if (row === -1) throw new Error(`no row of ${key}`);
  return lines.slice(row + 1, lines.indexOf("", row));
}

/** The terminal columns at which `line` draws a `│`, `┬` or `┼`. */
function barColumns(line: string): number[] {
  return [...line.matchAll(/[│┬┼]/gu)].map((bar) => visibleWidth(line.slice(0, bar.index)));
}

/** Whether `cell` has no padding on its flush side (left for column 0 and `ratio`, else right), a ratio ending in `×` aside. */
function isFlush(cell: string, column: number): boolean {
  if (column === 0 || cell.trim() === "ratio") return cell === cell.trimStart();
  // A ratio without a `±N %` leaves a blank on its right, which is no misalignment.
  return cell.trimEnd().endsWith("×") || cell === cell.trimEnd();
}

/**
 * Asserts `box` (top rule, header, middle rule, measured rows) is aligned, each column as wide as
 * its widest cell, `failedLabels` included, and both rules one character longer than the rows.
 */
function expectBox(box: readonly string[], failedLabels: readonly string[] = []): void {
  const [top = "", header = "", middle = "", ...rows] = box;
  const lines = [header, ...rows];
  const cells = lines.map(cellsOf);
  const widest = cellsOf(header).map((_, column) =>
    Math.max(
      ...[...cells.map((row) => row[column] ?? ""), ...(column === 0 ? failedLabels : [])].map(
        visibleWidth,
      ),
    ),
  );
  const rowWidth = visibleWidth(header);
  const flush = lines.every((line) => line.split(" │ ").every(isFlush));

  expect({
    rules: [/^[─┬]+$/u.test(top), /^[─┼]+$/u.test(middle)],
    widths: box.map(visibleWidth),
    bars: box.map(barColumns),
    columns: header.split(" │ ").map(visibleWidth),
    flush,
  }).toStrictEqual({
    rules: [true, true],
    widths: [rowWidth + 1, rowWidth, rowWidth + 1, ...rows.map(() => rowWidth)],
    bars: box.map(() => barColumns(top)),
    columns: widest,
    flush: true,
  });
}

/** The index of the first line naming `runtime` and its version, or -1 when none does. */
function headingIndex(lines: readonly string[], runtime: Runtime): number {
  return lines.findIndex((line) => line.includes(runtime) && line.includes(found(runtime).version));
}

/** The indent under the message cell of the row at line `row`. */
function messageIndent(lines: readonly string[], row: number): string {
  return " ".repeat((lines[row]?.indexOf("│") ?? 0) + 2);
}

/** The trimmed cells of the row of case `id` in the table of `results`, split on ` │ `. */
function rowTexts(results: readonly Result[], id: string): string[] {
  const lines = tableLines(results);
  return cellsOf(lines[rowIndex(lines, id)] ?? "");
}

describe("formatTable", () => {
  describe("when a runtime's section opens", () => {
    it.each([
      { cpu: "Apple M4", heading: "node 24.1.0 · Apple M4" },
      { cpu: null, heading: "node 24.1.0" },
    ])("heads it with $heading when the host's CPU is $cpu", ({ cpu, heading }) => {
      const lines = tableLines([measured("apple", "node", flatStats(812))], [], { cpu });

      expect(lines[0]).toBe(heading);
    });
  });

  describe("when a case was measured", () => {
    it("rows its id, median, p25, p75 and sample count, in that order", () => {
      const stats: Stats = {
        min: 700,
        p25: 750,
        median: 812,
        p75: 900,
        p99: 1500,
        max: 2_340_000,
        mean: 4656,
        sampleCount: 1200,
      };

      const lines = tableLines([measured("apple", "node", stats)]);

      expect(cellsOf(lines[4])).toStrictEqual(["apple", "812 ns", "750 ns", "900 ns", "1200"]);
    });
  });

  describe("when a time reaches the top of its unit", () => {
    it.each([
      { ns: 999.7, text: "1.00 µs", why: "rounds up to the next unit" },
      { ns: 1_234_500_000_000, text: "1230 s", why: "stays in seconds without exponent form" },
    ])("prints $ns ns as $text: $why", ({ ns, text }) => {
      const row = rowTexts([measured("apple", "node", flatStats(ns))], "apple");

      expect(row[1]).toBe(text);
    });
  });

  describe("when a failed row holds a section's longest id", () => {
    it("boxes the section with every row padded to that id", () => {
      const results = [
        measured("apple", "node", flatStats(812)),
        measured("elderberry", "node", WIDE_STATS),
        failed("watermelons", "fn", "plum exploded"),
        failed("fig", "fn", "kiwi"),
      ];

      const lines = tableLines(results);

      expectBox(lines.slice(1, 6), ["watermelons", "fig"]);
      expect(lines.slice(6, 8)).toStrictEqual([
        expect.stringMatching(/^watermelons │ \S.* plum exploded$/u),
        expect.stringMatching(/^fig {9}│ \S.* kiwi$/u),
      ]);
    });
  });

  describe("when results span several runtimes", () => {
    it("sections them per runtime in run order", () => {
      const results = [
        measured("apple", "node", flatStats(812)),
        measured("banana", "bun", flatStats(812)),
        measured("cherry", "node", flatStats(812)),
      ];

      const lines = tableLines(results);

      const order = [
        headingIndex(lines, "node"),
        rowIndex(lines, "apple"),
        rowIndex(lines, "cherry"),
        headingIndex(lines, "bun"),
        rowIndex(lines, "banana"),
      ];
      expect(order).not.toContain(-1);
      expect(order).toStrictEqual(order.toSorted((a, b) => a - b));
    });
  });

  describe("when a case failed", () => {
    it("rows its id, its phase and its message", () => {
      const results = [failed("apple", "teardown", "plum exploded")];

      const lines = tableLines(results);

      const row = lines[rowIndex(lines, "apple")];
      expect(row).toMatch(/apple.*teardown.*plum exploded/u);
    });

    it("continues each further line of its message beneath the row", () => {
      const results = [failed("apple", "fn", "plum exploded\nat the stone\n  and the pit")];

      const lines = tableLines(results);

      const row = rowIndex(lines, "apple");
      const indent = messageIndent(lines, row);
      expect(lines.slice(row + 1, row + 3)).toStrictEqual([
        `${indent}at the stone`,
        `${indent}  and the pit`,
      ]);
    });

    describe("when its cleanup teardown failed too", () => {
      it("continues the row with a labelled line holding the teardown's message", () => {
        const teardownError = { message: "melon split", stack: "at teardown" };
        const results = [failed("apple", "fn", "plum exploded", teardownError)];

        const lines = tableLines(results);

        const row = rowIndex(lines, "apple");
        const indent = messageIndent(lines, row);
        expect(lines[row + 1]).toMatch(new RegExp(`^${indent}\\S.* melon split$`, "u"));
      });

      it("continues each further line of the teardown's message beneath its first", () => {
        const teardownError = { message: "melon split\ninto halves", stack: "at teardown" };
        const results = [failed("apple", "fn", "plum exploded", teardownError)];

        const lines = tableLines(results);

        const labelled = rowIndex(lines, "apple") + 1;
        const indent = " ".repeat(lines[labelled]?.indexOf("melon split") ?? 0);
        expect(lines[labelled + 1]).toBe(`${indent}into halves`);
      });
    });
  });

  describe("when a contest ran between plain cases", () => {
    /** The table of plain cases apple and cherry with the three-contender concat contest run between them. */
    function contestBetweenPlainCases(): string[] {
      const results = [
        measured("apple", "node", flatStats(812)),
        contenderResult("concat", "loop", 81_200),
        contenderResult("concat", "join", 812),
        contenderResult("concat", "array-push", 941),
        measured("cherry", "node", flatStats(812)),
      ];
      const contests = [
        contest(
          "concat",
          8,
          [
            contender("concat/join", 812, 1, 1),
            contender("concat/array-push", 941, 1.16, 2),
            contender("concat/loop", 81_200, 100, 3),
          ],
          [
            pair("concat", ["join", "array-push"], [1.16, [1.12, 1.19]], { faster: "join" }),
            pair("concat", ["join", "loop"], [100, [98.1, 102]], { faster: "join" }),
            pair("concat", ["array-push", "loop"], [86.3, [84.2, 88.5]], { faster: "array-push" }),
          ],
        ),
      ];
      return tableLines(results, contests);
    }

    it("lays the contest's sub-table out between the plain cases", () => {
      const lines = contestBetweenPlainCases();

      expectBox(lines.slice(7, 13));
      expect([lines[5], lines[13]]).toStrictEqual(["", ""]);
      expect([lines[4], lines[17]].map((row) => cellsOf(row ?? ""))).toStrictEqual([
        ["apple", "812 ns", "812 ns", "812 ns", "64"],
        ["cherry", "812 ns", "812 ns", "812 ns", "64"],
      ]);
    });

    it("lists the contenders by rank, each with its ratio to the first and its median", () => {
      const lines = contestBetweenPlainCases();

      expect(lines.slice(10, 13).map((row) => cellsOf(row))).toStrictEqual([
        ["join", "1", "1.00×", "812 ns"],
        ["array-push", "2", "1.16× ±4 %", "941 ns"],
        ["loop", "3", "100× ±2 %", "81.2 µs"],
      ]);
    });
  });

  describe("when a contender is slower than the first of its contest", () => {
    it.each<{ interval: readonly [number, number]; text: string; why: string }>([
      { interval: [1.99, 2.064], text: "2.00× ±4 %", why: "3.2 % above, the wider side" },
      { interval: [1.9, 2.1], text: "2.00× ±5 %", why: "exactly 5 % on both sides" },
    ])("prints its ratio of 2 within $interval as $text: $why", ({ interval, text }) => {
      const entry = judgedContest("concat", 8, ["join", "loop"], { interval });

      const lines = tableLines(judgedResults("concat", ["join", "loop"]), [entry]);

      expect(cellsOf(lines[rowIndex(lines, "loop")])[2]).toBe(text);
    });
  });

  describe("when a contest's ratios and percents differ in width", () => {
    it("lines up the × signs and the % signs, the header starting where the column does", () => {
      const results = [
        contenderResult("concat", "join", 100),
        contenderResult("concat", "array-push", 135),
        contenderResult("concat", "loop", 1_230_000),
      ];
      const entry = contest(
        "concat",
        8,
        [
          contender("concat/join", 100, 1, 1),
          contender("concat/array-push", 135, 1.35, 2),
          contender("concat/loop", 1_230_000, 12_300, 3),
        ],
        [
          pair("concat", ["join", "array-push"], [1.35, [1.2, 1.4]], { faster: "join" }),
          pair("concat", ["join", "loop"], [12_300, [12_000, 12_400]], { faster: "join" }),
          pair("concat", ["array-push", "loop"], [9110, [9000, 9200]], { faster: "array-push" }),
        ],
      );

      const lines = tableLines(results, [entry]);

      const join = rowIndex(lines, "join");
      const rows = [lines[join - 2], ...lines.slice(join, join + 3)];
      expect(rows.map((row) => row?.split(" │ ")[2])).toStrictEqual([
        "ratio       ",
        " 1.00×      ",
        " 1.35× ±12 %",
        "12300×  ±3 %",
      ]);
    });
  });

  describe("when a contender was selected alone", () => {
    it("rows it as a plain case under its case id", () => {
      const results = [contenderResult("concat", "join", 812)];

      const row = rowTexts(results, "concat/join");

      expect(row).toStrictEqual(["concat/join", "812 ns", "812 ns", "812 ns", "64"]);
    });
  });

  describe("when the stop signal ended a contest after a contender failed", () => {
    it("rows each benchmark's failed contenders together under its own heading", () => {
      const results = [
        failedContender("concat", "join", []),
        failedContender("parse", "regex", []),
        failedContender("concat", "loop", []),
      ];

      const lines = contestedTableLines(results, ["concat/join", "concat/loop", "parse/regex"]);

      const concat = lines.findIndex((line) => /^concat(?:\s|$)/u.test(line));
      const parse = lines.findIndex((line) => /^parse(?:\s|$)/u.test(line));
      expect({
        headings: lines.filter((line) => /^(?:concat|parse)\b.*\b1 repetition$/u.test(line)).length,
        concatRows: [rowIndex(lines, "join"), rowIndex(lines, "loop")].map(
          (row) => row > concat && row < parse,
        ),
        parseRow: rowIndex(lines, "regex") > parse,
      }).toStrictEqual({ headings: 2, concatRows: [true, true], parseRow: true });
    });
  });

  describe("when two runtime entries ran the same exact version", () => {
    it("heads each entry's section with its entry, its cases and contests under no other", () => {
      const version = "160.0.8195.19";
      const [plain, pinned] = ["chromium", "chromium@160"] as const;
      const runOn = (entry: typeof plain | typeof pinned): Result["runtime"] => ({
        name: "chromium",
        version,
        entry,
      });
      const results = [
        measured("apple", "chromium", flatStats(812)),
        ...judgedResults("concat", ["join", "loop"]),
      ].map((result) => onRuntime(result, runOn(plain)));
      const pinnedResults = [
        measured("banana", "chromium", flatStats(812)),
        ...judgedResults("concat", ["join", "loop"]),
      ].map((result) => onRuntime(result, runOn(pinned)));
      const contests = [
        onRuntime(judgedContest("concat", 8, ["join", "loop"]), runOn(plain)),
        onRuntime(judgedContest("concat", 9, ["join", "loop"]), runOn(pinned)),
      ];

      const lines = tableLines([...results, ...pinnedResults], contests, {
        runtimes: [plain, pinned],
      });

      const order = [
        lines.indexOf(`${plain} ${version} · Apple M4`),
        rowIndex(lines, "apple"),
        lines.findIndex((line) => /^concat\b.*\b8 repetitions$/u.test(line)),
        lines.indexOf(`${pinned} ${version} · Apple M4`),
        rowIndex(lines, "banana"),
        lines.findIndex((line) => /^concat\b.*\b9 repetitions$/u.test(line)),
      ];
      expect(order).not.toContain(-1);
      expect(order).toStrictEqual(order.toSorted((a, b) => a - b));
    });
  });

  describe("when a contest was not judged", () => {
    it("heads a contest of one repetition with the singular", () => {
      const { results, entry } = notJudgedContest(1);

      const lines = tableLines(results, [entry]);

      expect(lines[2]).toMatch(/^concat\b.*\b1 repetition$/u);
    });

    it("gives the repetitions as the reason it was not judged when a contender failed", () => {
      const results = [
        failedContender("concat", "plus", []),
        contenderResult("concat", "join", 806),
        contenderResult("concat", "loop", 1880),
      ];
      const contests = [
        contest(
          "concat",
          1,
          [
            contender("concat/join", 806),
            contender("concat/loop", 1880),
            contender("concat/plus", null),
          ],
          [],
        ),
      ];

      const lines = tableLines(results, contests);

      const loop = rowIndex(lines, "loop");
      expect(lines.slice(loop + 1, loop + 3)).toStrictEqual([
        expect.stringMatching(/^plus {6}│ \S.* kiwi$/u),
        expect.stringMatching(/\b1 repetition$/u),
      ]);
    });

    describe("when fewer than two of its contenders finished", () => {
      it("ends the sub-table with a not judged line that holds no repetition count", () => {
        const { results, entry } = unfinishedContest("concat", ["join", "loop"], 806);

        const lines = tableLines(results, [entry]);

        const loop = rowIndex(lines, "loop");
        expect(loop).not.toBe(-1);
        const notJudged = lines[loop + 1];
        expect(notJudged).toMatch(/\S/u);
        expect(notJudged).not.toMatch(/\brepetition/u);
      });
    });

    describe("when its contenders returned different results", () => {
      const few = notJudgedContest(3);
      const zero = zeroMedianContest([100, 0, ...repeated(100, 7)]);

      it.each([
        { why: "ran enough repetitions", ...notJudgedContest(9), named: ["join", "loop"] },
        { why: "ran too few repetitions", ...few, named: ["join", "loop"] },
        { why: "had medians of 0", ...zero, named: ["join", "loop", "plus"] },
      ])("says so in its one not judged line, naming them, when they $why", (scenario) => {
        const { results, entry, named } = scenario;

        const lines = tableLines(results, [withDifferentResults(entry)]);

        const notes = lines.filter((line) => line.startsWith("not judged:"));
        expect(notes).toStrictEqual([
          expect.stringMatching(notePattern("concat", [...named, "same result"], [], null)),
        ]);
        expect(notes[0]).not.toMatch(/\brepetition|\bmedian/u);
      });

      it("names in that line a contender whose result could not be compared too, as it can be the one that differs", () => {
        const { results, entry } = zero;

        const lines = tableLines(results, [
          withDifferentResults(withNotCompared(entry, { "concat/plus": "function" })),
        ]);

        expect(notesUnder(lines, "join")).toStrictEqual([
          expect.stringMatching(notePattern("concat", ["join", "loop", "plus"], [], null)),
          expect.stringMatching(
            notePattern("concat", ["plus", "function"], ["join", "loop"], null),
          ),
        ]);
      });
    });

    describe("when its contenders returned different results and a check process failed", () => {
      it("leaves the contender of that process out of the not judged line", () => {
        const { results, entry } = zeroMedianContest([100, 0, ...repeated(100, 7)]);

        const lines = tableLines(results, [
          withDifferentResults(withNotCompared(entry, { "concat/plus": "process" })),
        ]);

        expect(notesUnder(lines, "join")).toStrictEqual([
          expect.stringMatching(notePattern("concat", ["join", "loop"], ["plus"], null)),
          expect.stringMatching(notePattern("concat", ["plus", "process"], ["join"], null)),
        ]);
      });
    });

    describe("when one contender returned undefined and the other a result that cannot be compared", () => {
      it("names both in the not judged line", () => {
        const { results, entry } = notJudgedContest(9);

        const lines = tableLines(results, [
          withDifferentResults(withNotCompared(entry, { "concat/loop": "function" })),
        ]);

        expect(notesUnder(lines, "loop")).toStrictEqual([
          expect.stringMatching(notePattern("concat", ["join", "loop", "same result"], [], null)),
          expect.stringMatching(notePattern("concat", ["loop", "function"], ["join"], null)),
        ]);
      });
    });

    describe("when contenders had a median of 0", () => {
      it("names each of them, and no other, in the not judged line", () => {
        const { results, entry } = zeroMedianContest([100, 0, ...repeated(100, 7)]);

        const lines = tableLines(results, [entry]);

        expect(notesUnder(lines, "join")).toStrictEqual([
          expect.stringMatching(notePattern("concat", ["loop", "plus"], ["join"], null)),
        ]);
      });
    });
  });

  describe("when a contest ran", () => {
    describe("when no contest was judged", () => {
      describe("when no contest had two finished contenders", () => {
        it("does not blame the repetitions in the footer", () => {
          const { results, entry } = unfinishedContest("concat", ["join", "loop"], 806);
          const finished = notJudgedContest(9);
          const repetitionsFooter = footer(finished.results, [finished.entry]);

          const text = footer(results, [entry]);

          expect(text).toMatch(/\S/u);
          expect(text).not.toContain(repetitionsFooter);
        });
      });

      describe("when one contest had two finished contenders and another did not", () => {
        it("blames the repetitions in the footer as when every contest had them", () => {
          const unfinished = unfinishedContest("parse", ["regex", "split"], 100);
          const finished = notJudgedContest(9);
          const repetitionsFooter = footer(finished.results, [finished.entry]);

          const text = footer(
            [...unfinished.results, ...finished.results],
            [unfinished.entry, finished.entry],
          );

          expect(repetitionsFooter).toMatch(/\brepetition/u);
          expect(text).toBe(repetitionsFooter);
        });
      });

      describe("when every contest had a median of 0", () => {
        it("blames neither the repetitions nor the finished contenders in the footer", () => {
          const { results, entry } = zeroMedianContest([100, 0, ...repeated(100, 7)]);
          const finished = notJudgedContest(3);
          const unfinished = unfinishedContest("concat", ["join", "loop"], 806);
          const few = notJudgedContest(3, "parse");
          const otherFooters = [
            ...[finished, unfinished].map((other) => footer(other.results, [other.entry])),
            footer([...results, ...few.results], [entry, few.entry]),
          ];

          const lines = footerLines(tableLines(results, [entry]));

          expect(lines).toStrictEqual([expect.stringMatching(/\S/u)]);
          expect(otherFooters).not.toContain(lines[0]);
        });
      });

      describe("when one contest had a median of 0 and another too few repetitions", () => {
        it("blames neither cause alone in the footer", () => {
          const zero = zeroMedianContest([100, 0, ...repeated(100, 7)]);
          const few = notJudgedContest(3, "parse");
          const loneFooters = [zero, few].map((alone) => footer(alone.results, [alone.entry]));

          const lines = footerLines(
            tableLines([...zero.results, ...few.results], [zero.entry, few.entry]),
          );

          expect(lines).toStrictEqual([expect.stringMatching(/\S/u)]);
          expect(loneFooters).not.toContain(lines[0]);
        });
      });

      describe("when a contest's contenders returned different results", () => {
        const differing = notJudgedContest(9, "sort");
        const different = {
          results: differing.results,
          entry: withDifferentResults(differing.entry),
        };
        const zero = zeroMedianContest([100, 0, ...repeated(100, 7)]);
        const few = notJudgedContest(3, "parse");

        it.each([
          { others: "no other contest", mixed: [], median: false, repetitions: false },
          { others: "one with a median of 0", mixed: [zero], median: true, repetitions: false },
          {
            others: "one with too few repetitions",
            mixed: [few],
            median: false,
            repetitions: true,
          },
          { others: "one of each", mixed: [zero, few], median: true, repetitions: true },
        ])(
          "blames the results beside the causes of $others in the footer",
          ({ mixed, median, repetitions }) => {
            const all = [...mixed, different];

            const lines = footerLines(
              tableLines(
                all.flatMap(({ results }) => results),
                all.map(({ entry }) => entry),
              ),
            );

            expect(
              lines.map((line) => ({
                results: line.includes("different results"),
                median: line.includes("median of 0"),
                repetitions: line.includes("more repetitions"),
              })),
            ).toStrictEqual([{ results: true, median, repetitions }]);
          },
        );
      });

      describe("when two plain cases ran", () => {
        it("says how to get functions ranked after the footer of the same run without them", () => {
          const { results: contestResults, entry } = notJudgedContest(3);
          const contestFooter = footerLines(tableLines(contestResults, [entry]));

          const withPlain = footerLines(
            tableLines([...twoPlainResults(), ...contestResults], [entry]),
          );

          expect(contestFooter).toStrictEqual([expect.stringMatching(/\S/u)]);
          expect(withPlain).toStrictEqual([...contestFooter, rankLine()]);
        });
      });
    });

    describe("when every contest was judged with no tie", () => {
      it("ends after the last table when only contests ran", () => {
        const results = [
          ...judgedResults("concat", ["join", "loop"]),
          ...judgedResults("parse", ["regex", "split"]),
        ];
        const contests = [
          judgedContest("concat", 7, ["join", "loop"]),
          { ...judgedContest("parse", 8, ["regex", "split"]), resultCheck: "same" as const },
        ];

        const lines = tableLines(results, contests);

        expect(lines.slice(-2)).toStrictEqual([expect.stringMatching(/^split /u), ""]);
      });
    });

    describe("when a judged contest had pairs the repetitions did not settle", () => {
      it("names them by contender key under its table, recommending twice its repetitions", () => {
        const entry = threeWayContest("parse", 9, ["repetitions", "repetitions"]);

        const lines = tableLines(threeWayResults("parse"), [entry]);

        expect(notesUnder(lines, "scan")).toStrictEqual([
          expect.stringMatching(notePattern("parse", ["regex", "split", "scan"], [], 18)),
        ]);
      });
    });

    describe("when a judged contest had pairs within the timer's resolution", () => {
      it("names them by contender key under its table with no repetitions advice", () => {
        const results = threeWayResults("parse");

        const lines = tableLines(results, [threeWayContest("parse", 9, [null, "timer"])]);

        expect(notesUnder(lines, "scan")).toStrictEqual([
          expect.stringMatching(notePattern("parse", ["split", "scan"], ["regex"], null)),
        ]);
      });
    });

    describe("when results of a judged contest could not be compared", () => {
      it("names each such contender and why in one line after the tied pairs", () => {
        const entry = withNotCompared(threeWayContest("parse", 9, [null, "timer"]), {
          "parse/regex": "function",
          "parse/scan": "process",
        });

        const lines = tableLines(threeWayResults("parse"), [{ ...entry, resultCheck: "skipped" }]);

        const [tied, notCompared, ...rest] = notesUnder(lines, "scan");
        expect({ tied, notCompared, rest }).toStrictEqual({
          tied: expect.stringMatching(/^tied:/u),
          notCompared: expect.stringMatching(
            /^not compared: regex\b.*\bfunction\b.*\bscan\b.*\bcheck process failed\b/u,
          ),
          rest: [],
        });
        expect(notCompared).not.toContain("split");
      });
    });

    describe("when a judged contest had both kinds of tie", () => {
      it("prints a line for each kind under its table, each naming only its own pairs", () => {
        const results = threeWayResults("parse");

        const lines = tableLines(results, [threeWayContest("parse", 9, ["repetitions", "timer"])]);

        expect(notesUnder(lines, "scan")).toStrictEqual([
          expect.stringMatching(notePattern("parse", ["regex", "split"], ["scan"], 18)),
          expect.stringMatching(notePattern("parse", ["split", "scan"], ["regex"], null)),
        ]);
      });
    });
  });

  describe("when only plain cases ran", () => {
    it("ends with how to get functions ranked when two ran, one of them failed", () => {
      const results = [measured("apple", "node", flatStats(812)), failed("fig", "fn", "kiwi")];

      const lines = tableLines(results);

      expect(lines.slice(rowIndex(lines, "fig") + 1)).toStrictEqual(["", rankLine(), ""]);
    });

    it("ends after the last table when one case ran on two runtimes", () => {
      const results = [
        measured("apple", "node", flatStats(812)),
        measured("apple", "bun", flatStats(812)),
      ];

      const lines = tableLines(results, [], { runtimes: ["node", "bun"] });

      expect(lines.slice(-2)).toStrictEqual([expect.stringMatching(/^apple /u), ""]);
    });
  });

  describe("when colored", () => {
    const notJudged = notJudgedContest(3);

    it.each([
      {
        lines: "the not judged line",
        results: notJudged.results,
        contests: [notJudged.entry],
        select: (lines: readonly string[]) => notesUnder(lines, "loop"),
      },
      {
        lines: "the footer when no contest was judged and two plain cases ran",
        results: [...twoPlainResults(), ...notJudged.results],
        contests: [notJudged.entry],
        select: footerLines,
      },
    ])("styles $lines, printed with no escape codes when not colored", (scenario) => {
      const plain = tableLines(scenario.results, scenario.contests);

      const colored = tableLines(scenario.results, scenario.contests, { color: true });

      const selected = scenario.select(colored);
      const plainSelected = scenario.select(plain);
      expect(selected.length).toBeGreaterThan(0);
      expect(colored.map((line) => stripVTControlCharacters(line))).toStrictEqual(plain);
      expect(selected.filter((line, index) => line === plainSelected[index])).toStrictEqual([]);
    });
  });
});

describe("failureLines", () => {
  describe("when the lead is colored", () => {
    it("continues a further line of the message as wide as the visible lead", () => {
      const plainLead = "failed x: ";
      const lead = `${paint("red", "failed", true)} x: `;

      const lines = failureLines(lead, { message: "kiwi\nplum", teardownError: null }, "  ");

      expect(lines).toStrictEqual([`${lead}kiwi`, `${" ".repeat(plainLead.length)}plum`]);
    });
  });
});
