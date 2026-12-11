import { describe, expect, it } from "vitest";

import type { HeadlineMemory, ReportOptions } from "../../src/report.js";
import { runtimeOf } from "../fake-children.js";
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
  tableLines,
} from "../report-results.js";

type Measure = ReportOptions["measure"];

/** Both measures, time first. */
const BOTH: Measure = ["time", "memory"];

/** The cells of the row of `id` in `lines` and of the header two lines above it. */
function rowAndHeader(lines: readonly string[], id: string): { row: string[]; header: string[] } {
  const row = rowIndex(lines, id);
  return { row: cellsOf(lines[row]), header: cellsOf(lines[row - 2]) };
}

/**
 * The cells of the row of plain case `apple` on Node measured under `measure`, reading `memory` and
 * `retained`.
 */
function appleRow(
  measure: Measure,
  memory: HeadlineMemory | null,
  { retained = null }: { retained?: HeadlineMemory | null } = {},
) {
  const stats = measure.includes("time") ? flatStats(812) : null;
  return rowAndHeader(
    tableLines([{ ...measured("apple", "node", stats, memory), retained }], [], { measure }),
    "apple",
  );
}

/** The table lines of the contest `concat` of `join` (40 B) and `loop` (1200 B) under memory alone. */
function memoryAloneContestLines(): string[] {
  const results = [
    contenderResult("concat", "join", null, { memory: bytesPerCall(40) }),
    contenderResult("concat", "loop", null, { memory: bytesPerCall(1200) }),
  ];
  const entry = contest(
    "concat",
    1,
    [
      { ...contender("concat/join", null), memory: bytesPerCall(40) },
      { ...contender("concat/loop", null), memory: bytesPerCall(1200) },
    ],
    [],
  );
  return tableLines(results, [entry], { measure: ["memory"] });
}

describe("formatTable", () => {
  describe("when time and memory were measured", () => {
    it("ends a plain case's row in a memory column after the time columns", () => {
      const { row, header } = appleRow(BOTH, bytesPerCall(40));

      expect(row).toStrictEqual(["apple", "812 ns", "812 ns", "812 ns", "64", "40.0 B"]);
      expect(header).toHaveLength(row.length);
    });

    it("prints zero bytes as 0 B", () => {
      const { row } = appleRow(BOTH, bytesPerCall(0));

      expect(row.at(-1)).toBe("0 B");
    });

    it("prints -4656 bytes as -4.66 kB, keeping the sign, stepping on the size", () => {
      const { row } = appleRow(BOTH, bytesPerCall(-4656));

      expect(row.at(-1)).toBe("-4.66 kB");
    });

    it("shows n/a on a Node row with no reading", () => {
      const { row } = appleRow(BOTH, null);

      expect(row.at(-1)).toBe("n/a");
    });

    it("shows no clean pair on a Node row whose reading has no median", () => {
      const { row } = appleRow(BOTH, bytesPerCall(null));

      expect(row.at(-1)).toBe("no clean pair");
    });

    it("ends each contender's row in the memory column after its median", () => {
      const results = [
        contenderResult("concat", "join", 100, { memory: bytesPerCall(0) }),
        contenderResult("concat", "loop", 200, { memory: bytesPerCall(1200) }),
      ];
      const entry = contest(
        "concat",
        8,
        [
          { ...contender("concat/join", 100, 1, 1), memory: bytesPerCall(0) },
          { ...contender("concat/loop", 200, 2, 2), memory: bytesPerCall(1200) },
        ],
        [
          {
            a: "concat/join",
            b: "concat/loop",
            ratio: 2,
            interval: [1.9, 2.1],
            p: 0.01,
            pAdjusted: 0.01,
            faster: "concat/join",
            tie: null,
          },
        ],
      );

      const lines = tableLines(results, [entry], { measure: BOTH });

      const { row, header } = rowAndHeader(lines, "join");
      expect([header, row, cellsOf(lines[rowIndex(lines, "loop")])]).toStrictEqual([
        ["contender", "rank", "ratio", "median", "memory"],
        ["join", "1", "1.00×", "100 ns", "0 B"],
        ["loop", "2", "2.00× ±5 %", "200 ns", "1.20 kB"],
      ]);
    });
  });

  describe("when a run that measured time and bytes ran on Bun", () => {
    it.each<{ measure: Measure; note: string }>([
      { measure: BOTH, note: "memory is measured on Node only" },
      { measure: ["time", "retained"], note: "retained is measured on Node only" },
      {
        measure: ["time", "retained", "memory"],
        note: "memory and retained are measured on Node only",
      },
    ])("says $note under the heading, with no byte column, for $measure", ({ measure, note }) => {
      const lines = tableLines([measured("apple", "bun", flatStats(812))], [], {
        measure,
        runtimes: ["bun"],
      });

      const { row, header } = rowAndHeader(lines, "apple");
      expect(lines.slice(0, 2)).toStrictEqual([expect.stringMatching(/^bun\b/u), note]);
      expect(row).toStrictEqual(["apple", "812 ns", "812 ns", "812 ns", "64"]);
      expect(header).toHaveLength(row.length);
    });

    it("keeps Node's byte column with no note, and ends at Bun's last row", () => {
      const results = [
        measured("apple", "node", flatStats(812), bytesPerCall(40)),
        measured("apple", "bun", flatStats(812)),
      ];

      const lines = tableLines(results, [], { measure: BOTH, runtimes: ["node", "bun"] });

      const { row } = rowAndHeader(lines, "apple");
      expect(row.at(-1)).toBe("40.0 B");
      expect(lines[1]).toMatch(/^[─┬]+$/u);
      expect(lines.slice(-2)).toStrictEqual([expect.stringMatching(/^apple /u), ""]);
    });

    it("shows a contest with no byte column", () => {
      const results = [
        contenderResult("concat", "join", 100, { runtime: "bun" }),
        contenderResult("concat", "loop", 200, { runtime: "bun" }),
      ];
      const entry = {
        ...contest("concat", 3, [contender("concat/join", 100), contender("concat/loop", 200)], []),
        runtime: runtimeOf("bun"),
      };

      const lines = tableLines(results, [entry], { measure: BOTH, runtimes: ["bun"] });

      const { row, header } = rowAndHeader(lines, "join");
      expect([header, row]).toStrictEqual([
        ["contender", "median"],
        ["join", "100 ns"],
      ]);
    });
  });

  describe("when a run without time skipped Bun", () => {
    it("says so after the last table, naming both byte measures", () => {
      const result = measured("apple", "node", null, bytesPerCall(40));

      const lines = tableLines([{ ...result, retained: bytesPerCall(16) }], [], {
        measure: ["memory", "retained"],
        runtimes: ["node", "bun"],
      });

      expect(lines.slice(rowIndex(lines, "apple") + 1)).toStrictEqual([
        "",
        "bun skipped: memory and retained are measured on Node only",
        "",
      ]);
    });

    it("says so after the failed rows when every Node case failed", () => {
      const results = [failed("apple", "fn", "kiwi"), failed("fig", "fn", "kiwi")];

      const lines = tableLines(results, [], { measure: ["memory"], runtimes: ["node", "bun"] });

      expect(lines.slice(rowIndex(lines, "fig") + 1)).toStrictEqual([
        "",
        "bun skipped: memory is measured on Node only",
        "",
      ]);
    });

    it("returns the empty string when there is no result", () => {
      const lines = tableLines([], [], { measure: ["memory"], runtimes: ["node", "bun"] });

      expect(lines).toStrictEqual([""]);
    });
  });

  describe("when memory was measured alone", () => {
    it("rows a plain case's id and memory reading only", () => {
      const { row, header } = appleRow(["memory"], bytesPerCall(40));

      expect(row).toStrictEqual(["apple", "40.0 B"]);
      expect(header).toHaveLength(2);
    });

    it("lists each contender's memory reading only", () => {
      const lines = memoryAloneContestLines();

      expect([
        cellsOf(lines[rowIndex(lines, "join")]),
        cellsOf(lines[rowIndex(lines, "loop")]),
      ]).toStrictEqual([
        ["join", "40.0 B"],
        ["loop", "1.20 kB"],
      ]);
    });

    it("ends the table at the last contender's memory row, with no not judged line or footer", () => {
      const lines = memoryAloneContestLines();

      expect(lines.slice(rowIndex(lines, "loop") + 1)).toStrictEqual([""]);
    });
  });

  describe("when retained memory was measured", () => {
    it("rows a plain case's id and retained reading only when retained is measured alone", () => {
      const { row, header } = appleRow(["retained"], null, { retained: bytesPerCall(1200) });

      expect(row).toStrictEqual(["apple", "1.20 kB"]);
      expect(header).toHaveLength(2);
    });

    it("ends a plain case's row in the retained column after the memory column, whatever order measure names them in", () => {
      const { row, header } = appleRow(["time", "retained", "memory"], bytesPerCall(40), {
        retained: bytesPerCall(1200),
      });

      expect(row).toStrictEqual(["apple", "812 ns", "812 ns", "812 ns", "64", "40.0 B", "1.20 kB"]);
      expect(header).toHaveLength(row.length);
    });
  });

  describe("when retained memory was not measured", () => {
    it("ends a plain case's row at the memory column though the result holds a retained reading", () => {
      const { row } = appleRow(BOTH, bytesPerCall(40), { retained: bytesPerCall(1200) });

      expect(row).toStrictEqual(["apple", "812 ns", "812 ns", "812 ns", "64", "40.0 B"]);
    });
  });
});
