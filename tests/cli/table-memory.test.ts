import { describe, expect, it } from "vitest";

import type { HeadlineMemory, ReportOptions } from "../../src/report.js";
import {
  bytesPerCall,
  cellsOf,
  contender,
  contenderResult,
  contest,
  failed,
  flatStats,
  measured,
  onBun,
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

/** The table lines of case `apple` measured on Node (40 B) and on Bun, time and memory measured. */
function nodeAndBunLines(): string[] {
  const results = [
    measured("apple", "node", flatStats(812), bytesPerCall(40)),
    measured("apple", "bun", flatStats(812)),
  ];

  return tableLines(results, [], { measure: BOTH, runtimes: ["node", "bun"] });
}

describe("formatTable", () => {
  describe("when time and memory were measured", () => {
    it.each<{ memory: HeadlineMemory | null; text: string; why: string }>([
      { memory: bytesPerCall(0), text: "0 B", why: "a reading of zero bytes" },
      {
        memory: bytesPerCall(-4656),
        text: "-4.66 kB",
        why: "a negative reading, keeping the sign and stepping on the size",
      },
      { memory: null, text: "n/a", why: "a Node row with no reading" },
      { memory: bytesPerCall(null), text: "no clean pair", why: "a reading with no median" },
    ])("shows $text for $why", ({ memory, text }) => {
      const { row } = appleRow(BOTH, memory);

      expect(row.at(-1)).toBe(text);
    });

    it("ends each contender's row in the memory column after its median", () => {
      const results = [
        contenderResult("concat", "join", 100, { memory: bytesPerCall(40) }),
        contenderResult("concat", "loop", 200, { memory: bytesPerCall(1200) }),
      ];
      const entry = contest(
        "concat",
        8,
        [
          { ...contender("concat/join", 100, 1, 1), memory: bytesPerCall(40) },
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
      expect([header.at(-1), row]).toStrictEqual([
        "memory",
        ["join", "1", "1.00×", "100 ns", "40.0 B"],
      ]);
    });
  });

  describe("when a run that measured time and bytes ran on Bun", () => {
    it.each<{ measure: Measure; note: RegExp }>([
      { measure: BOTH, note: /\bmemory is\b.*\bon Node only$/u },
      {
        measure: ["time", "retained", "memory"],
        note: /\bmemory and retained are\b.*\bon Node only$/u,
      },
    ])("says $note under the heading, with no byte column, for $measure", ({ measure, note }) => {
      const lines = tableLines([measured("apple", "bun", flatStats(812))], [], {
        measure,
        runtimes: ["bun"],
      });

      const { row, header } = rowAndHeader(lines, "apple");
      expect(lines.slice(0, 2)).toStrictEqual([
        expect.stringMatching(/^bun\b/u),
        expect.stringMatching(note),
      ]);
      expect(row).toStrictEqual(["apple", "812 ns", "812 ns", "812 ns", "64"]);
      expect(header).toHaveLength(row.length);
    });

    it("keeps Node's byte column with no note", () => {
      const lines = nodeAndBunLines();

      const { row } = rowAndHeader(lines, "apple");
      expect(row.at(-1)).toBe("40.0 B");
      expect(lines[1]).toMatch(/^[─┬]+$/u);
    });

    it("does not say Bun was skipped when time was measured", () => {
      const lines = nodeAndBunLines();

      expect(lines.slice(-2)).toStrictEqual([expect.stringMatching(/^apple /u), ""]);
    });

    it("shows a contest with no byte column", () => {
      const results = [
        contenderResult("concat", "join", 100, { runtime: "bun" }),
        contenderResult("concat", "loop", 200, { runtime: "bun" }),
      ];
      const entry = onBun(
        contest("concat", 3, [contender("concat/join", 100), contender("concat/loop", 200)], []),
      );

      const lines = tableLines(results, [entry], { measure: BOTH, runtimes: ["bun"] });

      const { row, header } = rowAndHeader(lines, "join");
      expect([header, row]).toStrictEqual([
        ["contender", "median"],
        ["join", "100 ns"],
      ]);
    });
  });

  describe("when a run without time skipped Bun", () => {
    it("says so after the failed rows when every Node case failed", () => {
      const results = [failed("apple", "fn", "kiwi"), failed("fig", "fn", "kiwi")];

      const lines = tableLines(results, [], { measure: ["memory"], runtimes: ["node", "bun"] });

      expect(lines.slice(rowIndex(lines, "fig") + 1)).toStrictEqual([
        "",
        expect.stringMatching(/^bun skipped: memory is\b/u),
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
