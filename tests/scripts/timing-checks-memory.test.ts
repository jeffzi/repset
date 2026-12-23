import { describe, expect, it } from "vitest";

import { MEMORY_BODY_NAMES } from "../../scripts/timing-checks/memory-bodies.js";
import {
  chromiumRuntime,
  requireHeapReadings,
  runCheck,
} from "../../scripts/timing-checks/memory.js";
import type { Readers } from "../../scripts/timing-checks/memory.js";
import { errorOf } from "../error-of.js";
import { measured } from "../report-results.js";
import { READING } from "../repset-reading.js";
import { wordsInOrder } from "../words-in-order.js";

/** Readers for every body: the same reading with memory measured as without. */
const READERS: Readers = {
  alone: () => READING,
  withMemory: () => READING,
};

/** The median every body's timing alone reads in the printing tests. */
const ALONE = 1000.123_456_789;

/** A body and the runtime it ran on, as the check's lines name them. */
type Scenario = readonly [body: string, runtime: string];

/** Matches a pair line: the scenario, the round, the pair's number and each side's label before its median. */
function pairLine(scenario: Scenario, round: string, pair: number, withMemory: number): unknown {
  return expect.stringMatching(
    wordsInOrder(...scenario, round, pair, "time", ALONE, "time,memory,retained", withMemory),
  );
}

/** Runs the check, returning the scenarios in the order first read and each scenario's printed lines. */
async function printedLines(
  withMemory: () => number,
): Promise<{ scenarios: Scenario[]; lines: string[][] }> {
  const scenarios: Scenario[] = [];
  const readers: Readers = {
    alone: (body, runtime) => {
      if (!scenarios.some(([read, on]) => read === body && on === runtime)) {
        scenarios.push([body, runtime]);
      }
      return { ...READING, median: ALONE };
    },
    withMemory: () => ({ ...READING, median: withMemory() }),
  };
  const printed: string[] = [];
  await runCheck(readers, (text) => {
    printed.push(text);
  });
  return { scenarios, lines: printed.map((text) => text.split("\n")) };
}

describe("runCheck", () => {
  it("reads every body on Node and on Chromium, with memory measured and without", async () => {
    const alone = new Set<string>();
    const withMemory = new Set<string>();
    const readers: Readers = {
      alone: (body, runtime) => {
        alone.add(`${body} ${runtime}`);
        return READING;
      },
      withMemory: (body, runtime) => {
        withMemory.add(`${body} ${runtime}`);
        return READING;
      },
    };

    await runCheck(readers, () => undefined);

    const everyBody = MEMORY_BODY_NAMES.flatMap((body) => [
      `${body} chromium`,
      `${body} node`,
    ]).toSorted();
    expect([...alone].toSorted()).toStrictEqual(everyBody);
    expect([...withMemory].toSorted()).toStrictEqual(everyBody);
  });

  describe("when no body's timing differs with memory measured", () => {
    it("returns 0", async () => {
      const status = await runCheck(READERS, () => undefined);

      expect(status).toBe(0);
    });

    it("ends each scenario's lines with its name and pass", async () => {
      const { scenarios, lines } = await printedLines(() => ALONE);

      expect(lines.map((printed) => printed.at(-1))).toStrictEqual(
        scenarios.map((scenario) => expect.stringMatching(wordsInOrder(...scenario, "pass"))),
      );
    });
  });

  describe("when timing with memory measured reads higher than timing alone in every pair", () => {
    it("prints each round's first pair with its own medians, then FAIL", async () => {
      const first = 1100.987_654_321;
      const confirmation = 1200.456_789_123;
      let calls = 0;

      const { scenarios, lines } = await printedLines(() =>
        calls++ % 24 < 12 ? first : confirmation,
      );

      const firstPairsAndLast = lines.map((printed) =>
        printed.filter((line, index) => /\bpair 1:/u.test(line) || index === printed.length - 1),
      );
      expect(firstPairsAndLast).toStrictEqual(
        scenarios.map((scenario) => [
          pairLine(scenario, "first", 1, first),
          pairLine(scenario, "confirmation", 1, confirmation),
          expect.stringMatching(wordsInOrder(...scenario, "FAIL")),
        ]),
      );
    });
  });

  describe("when one body fails and the later ones pass", () => {
    it("returns 1", async () => {
      const readers: Readers = {
        alone: () => READING,
        withMemory: (body) => ({
          ...READING,
          median: body === MEMORY_BODY_NAMES[0] ? 1100 : READING.median,
        }),
      };

      const status = await runCheck(readers, () => undefined);

      expect(status).toBe(1);
    });
  });
});

describe("chromiumRuntime", () => {
  it.each([
    { given: "no argument", args: [], runtime: "chromium" },
    { given: "a milestone", args: ["150"], runtime: "chromium@150" },
  ])("names $runtime, given $given", ({ args, runtime }) => {
    const named = chromiumRuntime(args);

    expect(named).toBe(runtime);
  });

  it("throws naming the argument after the milestone", () => {
    const error = errorOf(() => chromiumRuntime(["150", "kiwi"]));

    expect(error.message).toContain("kiwi");
  });
});

describe("requireHeapReadings", () => {
  const BYTES = { unit: "B/call", median: 40 } as const;
  const BOTH = { ...measured("apple", "node", null, BYTES), retained: BYTES };

  describe("when a result lacks one reading", () => {
    it("throws naming the run and that reading", () => {
      const error = errorOf(() => {
        requireHeapReadings("apple", { ...BOTH, memory: null });
      });

      expect(error.message).toMatch(wordsInOrder("apple", "memory"));
      expect(error.message).not.toContain("retained");
    });
  });

  describe("when a result lacks both readings", () => {
    it("throws naming both", () => {
      const error = errorOf(() => {
        requireHeapReadings("apple", { ...BOTH, memory: null, retained: null });
      });

      expect(error.message).toMatch(wordsInOrder("apple", "memory", "retained"));
    });
  });

  describe("when a result holds both readings", () => {
    it("accepts it", () => {
      const check = (): void => {
        requireHeapReadings("apple", BOTH);
      };

      expect(check).not.toThrow();
    });
  });
});
