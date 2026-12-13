import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MEMORY_BODY_NAMES } from "../../scripts/timing-checks/memory-bodies.js";
import { requireHeapReadings, runCheck } from "../../scripts/timing-checks/memory.js";
import type { Readers } from "../../scripts/timing-checks/memory.js";
import { ROOT } from "../fixture-path.js";
import { measured } from "../report-results.js";
import { READING } from "../repset-reading.js";
import { KILL_AFTER_MS, SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { wordsInOrder } from "../words-in-order.js";

/** Readers for every body: the same reading with memory measured as without. */
const READERS: Readers = {
  alone: () => READING,
  withMemory: () => READING,
};

/** The median every body's timing alone reads in the printing tests. */
const ALONE = 1000.123_456_789;

/** Matches a pair line: the body, the round, the pair's number and both medians. */
function pairLine(body: string, round: string, pair: number, withMemory: number): unknown {
  return expect.stringMatching(wordsInOrder(body, round, pair, ALONE, withMemory));
}

/** Matches a round's summary line: the body, the round, both medians and the gap in percent. */
function summaryLine(body: string, round: string, withMemoryMedian: number): unknown {
  const gapPercent = ((withMemoryMedian - ALONE) / ALONE) * 100;
  return expect.stringMatching(
    wordsInOrder(
      body,
      round,
      "time",
      ALONE.toFixed(1),
      "time,memory,retained",
      withMemoryMedian.toFixed(1),
      gapPercent.toFixed(2),
    ),
  );
}

/** Runs the check, returning the bodies in the order first read and each body's printed lines. */
function printedLines(withMemory: () => number): { bodies: string[]; lines: string[][] } {
  const bodies: string[] = [];
  const readers: Readers = {
    alone: (body) => {
      if (!bodies.includes(body)) bodies.push(body);
      return { ...READING, median: ALONE };
    },
    withMemory: () => ({ ...READING, median: withMemory() }),
  };
  const printed: string[] = [];
  runCheck(readers, (text) => {
    printed.push(text);
  });
  return { bodies, lines: printed.map((text) => text.split("\n")) };
}

describe("runCheck", () => {
  describe("when no body's timing differs with memory measured", () => {
    it("returns 0", () => {
      const status = runCheck(READERS, () => undefined);

      expect(status).toBe(0);
    });

    it("prints one line per pair naming the body, round, pair and both medians, then the verdict", () => {
      const above = ALONE + 0.5;
      const below = ALONE - 0.5;
      let calls = 0;
      const withMemoryAt = (index: number): number => (index % 2 === 0 ? above : below);

      const { bodies, lines } = printedLines(() => withMemoryAt(calls++));

      expect(lines.map(([_summary, ...rest]) => rest)).toStrictEqual(
        bodies.map((body) =>
          Array.from({ length: 12 }, (_, index) =>
            pairLine(body, "first", index + 1, withMemoryAt(index)),
          ).concat(expect.stringMatching(wordsInOrder(body, "pass"))),
        ),
      );
    });
  });

  describe("when timing with memory measured reads higher than timing alone in every pair", () => {
    it("returns 1", () => {
      const readers: Readers = {
        alone: () => READING,
        withMemory: () => ({ ...READING, median: 1100 }),
      };

      const status = runCheck(readers, () => undefined);

      expect(status).toBe(1);
    });

    it("prints both rounds' summary and first pair line, then the verdict", () => {
      const first = 1100.987_654_321;
      const confirmation = 1200.456_789_123;
      let calls = 0;

      const { bodies, lines } = printedLines(() => (calls++ % 24 < 12 ? first : confirmation));

      const withoutLaterPairs = lines.map((printed) =>
        printed.filter((line) => !/\bpair (?!1:)/u.test(line)),
      );
      expect(withoutLaterPairs).toStrictEqual(
        bodies.map((body) => [
          summaryLine(body, "first", first),
          pairLine(body, "first", 1, first),
          summaryLine(body, "confirmation", confirmation),
          pairLine(body, "confirmation", 1, confirmation),
          expect.stringMatching(wordsInOrder(body, "FAIL")),
        ]),
      );
    });
  });

  describe("when one body fails and the later ones pass", () => {
    it("returns 1", () => {
      const readers: Readers = {
        alone: () => READING,
        withMemory: (body) => ({
          ...READING,
          median: body === MEMORY_BODY_NAMES[0] ? 1100 : READING.median,
        }),
      };

      const status = runCheck(readers, () => undefined);

      expect(status).toBe(1);
    });
  });
});

describe("the memory timing check's command", () => {
  describe("when given an argument", () => {
    it("fails naming the argument before printing any round", { timeout: SPAWN_TIMEOUT_MS }, () => {
      const script = join(ROOT, "scripts/timing-checks/memory.ts");

      const run = spawnSync(process.execPath, ["--import", "tsx", script, "banana"], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: KILL_AFTER_MS,
      });

      expect({
        failed: run.status !== null && run.status !== 0,
        named: run.stderr.includes("banana"),
        stdout: run.stdout,
      }).toStrictEqual({ failed: true, named: true, stdout: "" });
    });
  });
});

describe("requireHeapReadings", () => {
  const BYTES = { unit: "B/call", median: 40 } as const;
  const BOTH = { ...measured("apple", "node", null, BYTES), retained: BYTES };

  it.each([
    { why: "no memory", result: { ...BOTH, memory: null }, named: /\bno memory reading$/u },
    {
      why: "neither",
      result: { ...BOTH, memory: null, retained: null },
      named: /\bno memory and no retained reading$/u,
    },
  ])("names what a result holding $why reading lacks", ({ result, named }) => {
    expect(() => {
      requireHeapReadings("apple", result);
    }).toThrow(named);
  });

  it("accepts a result holding both readings", () => {
    expect(() => {
      requireHeapReadings("apple", BOTH);
    }).not.toThrow();
  });
});
