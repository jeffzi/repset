import { stripVTControlCharacters } from "node:util";

import { describe, expect, it } from "vitest";

import type { ChildPhase } from "../../src/child-protocol.js";
import { failureLines, paint, visibleWidth } from "../../src/cli/table.js";
import type {
  Contest,
  ContestPair,
  FailedResult,
  MeasuredResult,
  Result,
} from "../../src/report.js";
import { found, runtimeOf } from "../fake-children.js";
import {
  bytesPerCall,
  cellsOf,
  contender,
  contenderResult,
  contest,
  failed,
  flatStats,
  measured,
  rowIndex,
  type Runtime,
  type Stats,
  tableLines,
} from "../report-results.js";

/** Statistics whose times and sample count print wider than those of `flatStats(812)`. */
const WIDE_STATS: Stats = { ...flatStats(4656), p75: 2_340_000, sampleCount: 1200 };

/** Matches the line that says how to get functions ranked. */
const RANK_LINE: unknown = expect.stringMatching(/^To rank functions\b/u);

/** A result of the contender whose case id is `id` (`<contest>/<key>`) that failed on Node in `phase`. */
function failedContender(id: string, phase: ChildPhase, message: string): FailedResult {
  const slash = id.lastIndexOf("/");
  return {
    ...failed(id, phase, message),
    name: id.slice(0, slash),
    contender: id.slice(slash + 1),
  };
}

/** The verdict of contenders `a` and `b` of contest `name`: the faster's key, or the kind of tie. */
function pair(
  name: string,
  [a, b]: readonly [string, string],
  [ratio, interval]: readonly [number, readonly [number, number]],
  verdict: { readonly faster: string } | { readonly tie: "repetitions" | "timer" },
): ContestPair {
  return {
    a: `${name}/${a}`,
    b: `${name}/${b}`,
    ratio,
    interval,
    p: 0.01,
    pAdjusted: 0.01,
    faster: "faster" in verdict ? `${name}/${verdict.faster}` : null,
    tie: "tie" in verdict ? verdict.tie : null,
  };
}

/** `entry` as it would read on Bun. */
function onBun(entry: Contest): Contest {
  return { ...entry, runtime: runtimeOf("bun") };
}

/** The entry of contest `name` judged over `repetitions` repetitions, `fast` proven faster than `slow`. */
function judgedContest(
  name: string,
  repetitions: number,
  [fast, slow]: readonly [string, string],
): Contest {
  return contest(
    name,
    repetitions,
    [contender(`${name}/${fast}`, 100, 1, 1), contender(`${name}/${slow}`, 200, 2, 2)],
    [pair(name, [fast, slow], [2, [1.9, 2.1]], { faster: fast })],
  );
}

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
    results: [
      contenderResult(name, finished, median),
      failedContender(`${name}/${failedKey}`, "fn", "kiwi"),
    ],
    entry: contest(
      name,
      9,
      [contender(`${name}/${finished}`, median), contender(`${name}/${failedKey}`, null)],
      [],
    ),
  };
}

/** A contest of two finished contenders not judged over `repetitions` repetitions, with its results. */
function notJudgedContest(repetitions: number): { results: Result[]; entry: Contest } {
  return {
    results: [contenderResult("concat", "join", 806), contenderResult("concat", "loop", 1880)],
    entry: contest(
      "concat",
      repetitions,
      [contender("concat/join", 806), contender("concat/loop", 1880)],
      [],
    ),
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

/** The distinct terminal columns at which `lines` draw `sign`. */
function signColumns(lines: readonly string[], sign: string): number[] {
  const columns = lines
    .filter((line) => line.includes(sign))
    .map((line) => visibleWidth(line.slice(0, line.indexOf(sign))));
  return [...new Set(columns)];
}

/**
 * Whether a cell is flush on the side its column aligns to. The blank a ratio without a `±N %`
 * leaves on its right is no misalignment: its `×` has its own check.
 *
 * @param cell - The cell, its padding included.
 * @param column - Its column's index.
 * @returns Whether it has no padding on its flush side: the left of the first column and of the
 *   `ratio` header, the right of the others.
 */
function isFlush(cell: string, column: number): boolean {
  if (column === 0 || cell.trim() === "ratio") return cell === cell.trimStart();
  return cell.trimEnd().endsWith("×") || cell === cell.trimEnd();
}

/** The width of the column of `cells` lined up on their `×`, cells without one ending there. */
function columnWidth(cells: readonly string[]): number {
  const halves = cells.map((cell) => {
    const end = cell.includes("×") ? cell.indexOf("×") + 1 : cell.length;
    return [visibleWidth(cell.slice(0, end)), visibleWidth(cell.slice(end))] as const;
  });
  return Math.max(...halves.map(([left]) => left)) + Math.max(...halves.map(([, right]) => right));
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
    columnWidth([...cells.map((row) => row[column] ?? ""), ...(column === 0 ? failedLabels : [])]),
  );
  const rowWidth = visibleWidth(header);
  const flush = lines.every((line) => line.split(" │ ").every(isFlush));

  expect({
    rules: [/^[─┬]+$/u.test(top), /^[─┼]+$/u.test(middle)],
    widths: box.map(visibleWidth),
    bars: box.map(barColumns),
    columns: header.split(" │ ").map(visibleWidth),
    flush,
    signs: ["×", "%"].map((sign) => signColumns(rows, sign).length <= 1),
  }).toStrictEqual({
    rules: [true, true],
    widths: [rowWidth + 1, rowWidth, rowWidth + 1, ...rows.map(() => rowWidth)],
    bars: box.map(() => barColumns(top)),
    columns: widest,
    flush: true,
    signs: [true, true],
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
  describe("when there is no result", () => {
    it("returns the empty string", () => {
      const lines = tableLines([]);

      expect(lines).toStrictEqual([""]);
    });
  });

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
    it("rows its id, median, p25, p75 and sample count under their headers", () => {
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

      expect([lines[2], lines[4]].map(cellsOf)).toStrictEqual([
        ["case", "median", "p25", "p75", "samples"],
        ["apple", "812 ns", "750 ns", "900 ns", "1200"],
      ]);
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
      expect(lines.slice(4, 6).map(cellsOf)).toStrictEqual([
        ["apple", "812 ns", "812 ns", "812 ns", "64"],
        ["elderberry", "4.66 µs", "4.66 µs", "2.34 ms", "1200"],
      ]);
      expect(lines.slice(6)).toStrictEqual([
        expect.stringMatching(/^watermelons │ \S.* plum exploded$/u),
        expect.stringMatching(/^fig {9}│ \S.* kiwi$/u),
        "",
        RANK_LINE,
        "",
      ]);
    });
  });

  describe("when results span several runtimes", () => {
    it("separates the sections with one blank line", () => {
      const results = [
        measured("apple", "node", flatStats(812)),
        measured("nut", "bun", flatStats(812)),
      ];

      const lines = tableLines(results);

      expect(lines).toStrictEqual([
        expect.stringMatching(/^node\b/u),
        expect.any(String),
        expect.any(String),
        expect.any(String),
        expect.any(String),
        "",
        expect.stringMatching(/^bun\b/u),
        expect.any(String),
        expect.any(String),
        expect.any(String),
        expect.any(String),
        "",
        RANK_LINE,
        "",
      ]);
    });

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
    it("lays the contest's sub-table out between the plain cases", () => {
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

      const lines = tableLines(results, contests);

      expectBox(lines.slice(1, 5));
      expectBox(lines.slice(7, 13));
      expectBox(lines.slice(14, 18));
      expect([lines[5], lines[13], lines[18]]).toStrictEqual(["", "", ""]);
      const rows = [lines[4], lines[8], ...lines.slice(10, 13), lines[17]];
      expect(rows.map((row) => cellsOf(row ?? ""))).toStrictEqual([
        ["apple", "812 ns", "812 ns", "812 ns", "64"],
        ["contender", "rank", "ratio", "median"],
        ["join", "1", "1.00×", "812 ns"],
        ["array-push", "2", "1.16× ±4 %", "941 ns"],
        ["loop", "3", "100× ±2 %", "81.2 µs"],
        ["cherry", "812 ns", "812 ns", "812 ns", "64"],
      ]);
    });
  });

  describe("when a contender is slower than the first of its contest", () => {
    it.each<{ interval: readonly [number, number]; text: string; why: string }>([
      { interval: [1.956, 2.01], text: "2.00× ±3 %", why: "2.2 % below, the wider side" },
      { interval: [1.99, 2.064], text: "2.00× ±4 %", why: "3.2 % above, the wider side" },
      { interval: [1.9, 2.1], text: "2.00× ±5 %", why: "exactly 5 % on both sides" },
      { interval: [2, 2], text: "2.00× ±0 %", why: "no width" },
    ])("prints its ratio of 2 within $interval as $text: $why", ({ interval, text }) => {
      const entry = contest(
        "concat",
        8,
        [contender("concat/join", 100, 1, 1), contender("concat/loop", 200, 2, 2)],
        [pair("concat", ["join", "loop"], [2, interval], { faster: "join" })],
      );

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
      expectBox(lines.slice(join - 3, join + 3));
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
    const stoppedContest = ["concat/join", "concat/loop"];

    it("rows the failed contender by its key in the contest's block", () => {
      const results = [failedContender("concat/loop", "fn", "kiwi")];

      const lines = contestedTableLines(results, stoppedContest);

      const loop = rowIndex(lines, "loop");
      const heading = lines.findIndex((line) => /^concat(?:\s|$)/u.test(line));
      expect(lines[loop]).toMatch(/^loop {6}│ \S.* kiwi$/u);
      expect(heading).not.toBe(-1);
      expect(heading).toBeLessThan(loop);
    });

    it("rows each benchmark's failed contenders together under its own heading", () => {
      const results = [
        failedContender("concat/join", "fn", "kiwi"),
        failedContender("parse/regex", "fn", "kiwi"),
        failedContender("concat/loop", "fn", "kiwi"),
      ];

      const lines = contestedTableLines(results, ["concat/join", "concat/loop", "parse/regex"]);

      const concat = lines.findIndex((line) => /^concat(?:\s|$)/u.test(line));
      const parse = lines.findIndex((line) => /^parse(?:\s|$)/u.test(line));
      expect({
        headings: lines.filter((line) => /^(?:concat|parse)(?:\s|$)/u.test(line)).length,
        concatRows: [rowIndex(lines, "join"), rowIndex(lines, "loop")].map(
          (row) => row > concat && row < parse,
        ),
        parseRow: rowIndex(lines, "regex") > parse,
      }).toStrictEqual({ headings: 2, concatRows: [true, true], parseRow: true });
    });

    it("does not say how to get functions ranked, its contenders being no plain cases", () => {
      const results = [
        failedContender("concat/join", "fn", "kiwi"),
        failedContender("concat/loop", "fn", "kiwi"),
      ];

      const lines = contestedTableLines(results, stoppedContest);

      expect(lines).not.toContainEqual(RANK_LINE);
    });
  });

  describe("when a contest ran on several runtimes", () => {
    it("opens each runtime's sub-table with that runtime's repetitions", () => {
      const results = [
        ...judgedResults("concat", ["join", "loop"]),
        contenderResult("concat", "join", 100, { runtime: "bun" }),
        contenderResult("concat", "loop", 200, { runtime: "bun" }),
      ];
      const contests = [
        judgedContest("concat", 8, ["join", "loop"]),
        onBun(judgedContest("concat", 9, ["join", "loop"])),
      ];

      const lines = tableLines(results, contests);

      const nine = lines.findIndex((line) => /^concat\b.*\b9 repetitions$/u.test(line));
      expect(nine).toBeGreaterThan(headingIndex(lines, "bun"));
    });
  });

  describe("when a contest was not judged", () => {
    it("shows only contenders and medians", () => {
      const { results, entry } = notJudgedContest(3);

      const lines = tableLines(results, [entry]);

      expectBox(lines.slice(3, 8));
      expect(lines[1]).toBe("");
      expect([lines[4], lines[6], lines[7]].map(cellsOf)).toStrictEqual([
        ["contender", "median"],
        ["join", "806 ns"],
        ["loop", "1.88 µs"],
      ]);
    });

    it.each([
      { repetitions: 1, text: "1 repetition" },
      { repetitions: 3, text: "3 repetitions" },
    ])("heads the contest with $text", ({ repetitions, text }) => {
      const { results, entry } = notJudgedContest(repetitions);

      const lines = tableLines(results, [entry]);

      expect(lines[2]).toMatch(new RegExp(`^concat\\b.*\\b${text}$`, "u"));
    });

    it("rows a failed contender before the not judged line", () => {
      const results = [
        failedContender("concat/plus", "fn", "kiwi"),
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
      expectBox(lines.slice(loop - 4, loop + 1), ["plus"]);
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
          expect(text).not.toBe(repetitionsFooter);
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

      describe("when two plain cases ran", () => {
        it("says how to get functions ranked after the footer of the same run without them", () => {
          const { results: contestResults, entry } = notJudgedContest(3);
          const contestFooter = footerLines(tableLines(contestResults, [entry]));

          const withPlain = footerLines(
            tableLines([...twoPlainResults(), ...contestResults], [entry]),
          );

          expect(contestFooter).toStrictEqual([expect.stringMatching(/\S/u)]);
          expect(withPlain).toStrictEqual([...contestFooter, RANK_LINE]);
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
          judgedContest("parse", 8, ["regex", "split"]),
        ];

        const lines = tableLines(results, contests);

        expect(lines.slice(-2)).toStrictEqual([expect.stringMatching(/^split /u), ""]);
      });

      it("ends with how to get functions ranked alone when two plain cases ran", () => {
        const lines = tableLines(
          [...twoPlainResults(), ...judgedResults("concat", ["join", "loop"])],
          [judgedContest("concat", 7, ["join", "loop"])],
        );

        expect(lines.slice(rowIndex(lines, "loop") + 1)).toStrictEqual(["", RANK_LINE, ""]);
      });
    });

    describe("when a judged contest had pairs the repetitions did not settle", () => {
      it("names them by contender key under its table, recommending twice its repetitions", () => {
        const results = [...judgedResults("concat", ["join", "loop"]), ...threeWayResults("parse")];
        const contests = [
          judgedContest("concat", 7, ["join", "loop"]),
          threeWayContest("parse", 9, ["repetitions", "repetitions"]),
        ];

        const lines = tableLines(results, contests);

        expect(notesUnder(lines, "loop")).toStrictEqual([]);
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

    describe("when a judged contest had both kinds of tie", () => {
      it("prints a line for each kind under its table, each naming only its own pairs", () => {
        const results = threeWayResults("parse");

        const lines = tableLines(results, [threeWayContest("parse", 9, ["repetitions", "timer"])]);

        const notes = notesUnder(lines, "scan");
        expect(notes).toHaveLength(2);
        expect(notes).toStrictEqual(
          expect.arrayContaining([
            expect.stringMatching(notePattern("parse", ["regex", "split"], ["scan"], 18)),
            expect.stringMatching(notePattern("parse", ["split", "scan"], ["regex"], null)),
          ]),
        );
      });
    });
  });

  describe("when only plain cases ran", () => {
    it("ends with how to get functions ranked when two ran, one of them failed", () => {
      const results = [measured("apple", "node", flatStats(812)), failed("fig", "fn", "kiwi")];

      const lines = tableLines(results);

      expect(lines.slice(rowIndex(lines, "fig") + 1)).toStrictEqual(["", RANK_LINE, ""]);
    });

    it("ends after the last table when one case ran on two runtimes", () => {
      const results = [
        measured("apple", "node", flatStats(812)),
        measured("apple", "bun", flatStats(812)),
      ];

      const lines = tableLines(results, [], { runtimes: ["node", "bun"] });

      expect(lines.slice(-2)).toStrictEqual([expect.stringMatching(/^apple /u), ""]);
    });

    it("ends after the last table when two ran without time", () => {
      const results = [
        measured("apple", "node", null, bytesPerCall(40)),
        measured("cherry", "node", null, bytesPerCall(40)),
      ];

      const lines = tableLines(results, [], { measure: ["memory"] });

      expect(lines.slice(-2)).toStrictEqual([expect.stringMatching(/^cherry /u), ""]);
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

describe("visibleWidth", () => {
  it.each([
    { text: "梨", label: "a Han character", width: 2 },
    { text: "🍌", label: "a banana emoji", width: 2 },
    { text: "rose\u0301", label: "a combining mark", width: 4 },
    { text: paint("red", "fig", true), label: "escape codes", width: 3 },
  ])("counts the terminal columns of text with $label", ({ text, width }) => {
    const columns = visibleWidth(text);

    expect(columns).toBe(width);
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
