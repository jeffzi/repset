import { describe, expect, it } from "vitest";

import { signedPercent } from "../../scripts/design/contests/report.js";
import {
  analysisLines,
  fisherExactP,
  fisherPower,
  ROUNDS_CAP,
  roundsForPower,
  type VariantReading,
} from "../../scripts/design/timing/variant-analysis.js";
import { hodgesLehmann, signedRankInterval } from "../../src/judge.js";
import { cellAt, tableOf } from "../helpers/contest-scripts.js";

const REPSET = "repset";
const VARIANT = "unrolled";
const BODY = "loop";

/** Where a variant's readings were taken. */
interface Place {
  readonly body?: string;
  readonly runtime?: string;
}

/** One reading per round from 1, `null` where that round's process failed. */
function readingsOf(
  variant: string,
  values: readonly (number | null)[],
  { body = BODY, runtime = "node" }: Place = {},
): VariantReading[] {
  return values.map((reading, index) => ({ body, runtime, variant, round: index + 1, reading }));
}

/** The cell under `column` of the processes table, in `variant`'s row for the body on Node. */
function processCell(
  readings: readonly VariantReading[],
  column: string,
  variant: string,
): string | undefined {
  return cellAt(
    tableOf(analysisLines(readings, REPSET), "processes"),
    column,
    BODY,
    "node",
    variant,
  );
}

/** The heading word of the comparison table of ratios and their intervals. */
const ESTIMATES = "estimates";

/** The heading words of the comparison table of slow counts. */
const SLOW_COUNTS = "slow counts";

/** The cell under `column` of the comparison table headed `table`, in `variant`'s row for `body` on Node. */
function comparisonCell(
  readings: readonly VariantReading[],
  table: string,
  column: string,
  { variant = VARIANT, body = BODY }: { variant?: string; body?: string } = {},
): string | undefined {
  const lines = tableOf(analysisLines(readings, REPSET), table);
  return cellAt(lines, column, body, "node", variant);
}

/** A printed ratio of `logRatio`, as the estimates table prints it. */
function ratioPercent(logRatio: number): string {
  return signedPercent(Math.exp(logRatio) - 1);
}

/** Repset's readings for ten rounds: three of them more than 10 % above the fastest, 100 ns. */
const REPSET_THREE_SLOW = [100, 101, 102, 103, 104, 105, 106, 120, 121, 122];

/** A variant's readings for ten rounds: nine of them more than 10 % above 100 ns. */
const VARIANT_NINE_SLOW = [105, 120, 121, 122, 123, 124, 125, 126, 127, 128];

describe("fisherExactP", () => {
  // Expected values from scipy 1.18.1, `scipy.stats.fisher_exact([[k1, n1 - k1], [k2, n2 - k2]])`
  // (two-sided), run once. The 0 of 10 against 5 of 10 case also checks by hand: the two tables as
  // extreme as the observed one each have probability C(10, 5) / C(20, 5) = 252 / 15504.
  it.each([
    { variant: [3, 10], repset: [9, 10], p: 0.019766611097880443 },
    { variant: [3, 8], repset: [9, 15], p: 0.4003230582850989 },
    { variant: [0, 10], repset: [5, 10], p: 504 / 15504 },
    { variant: [1, 10], repset: [1, 10], p: 1 },
  ])("reads $variant against $repset as p $p", ({ variant, repset, p }) => {
    const [variantSlow = 0, variantProcesses = 0] = variant;
    const [repsetSlow = 0, repsetProcesses = 0] = repset;

    const read = fisherExactP(
      { slow: variantSlow, processes: variantProcesses },
      { slow: repsetSlow, processes: repsetProcesses },
    );

    expect(read).toBeCloseTo(p, 10);
  });
});

describe("fisherPower", () => {
  // Expected values from scipy 1.18.1, run once: the sum, over every pair of counts k1 and k2 from 0
  // to n, of the binomial probabilities of k1 at share1 and k2 at share2 over n draws, where
  // `fisher_exact([[k1, n - k1], [k2, n - k2]])` gives a two-sided p at or under level.
  it.each([
    { shares: [0.1, 0.6], rounds: 10, level: 0.05, power: 0.47396107666217596 },
    { shares: [0.2, 0.7], rounds: 12, level: 0.025, power: 0.42683578367880015 },
    { shares: [0, 0.5], rounds: 8, level: 0.05, power: 0.36328124999999994 },
  ])(
    "reads $shares over $rounds rounds at $level as $power",
    ({ shares, rounds, level, power }) => {
      const [first = 0, second = 0] = shares;

      const read = fisherPower(first, second, rounds, level);

      expect(read).toBeCloseTo(power, 10);
    },
  );
});

describe("roundsForPower", () => {
  // Expected values from the scipy power above, run once: the smallest n from 1 whose power is at
  // least 0.8.
  it.each([
    { shares: [0.1, 0.6], level: 0.05, rounds: 17 },
    { shares: [0.2, 0.7], level: 0.025, rounds: 20 },
    { shares: [0, 0.5], level: 0.05, rounds: 12 },
  ])("needs $rounds rounds for $shares at $level", ({ shares, level, rounds }) => {
    const [first = 0, second = 0] = shares;

    const needed = roundsForPower(first, second, level);

    expect(needed).toBe(rounds);
  });

  it("returns the cap for equal shares", () => {
    const needed = roundsForPower(0.3, 0.3, 0.05);

    expect(needed).toBe(ROUNDS_CAP);
  });
});

describe("analysisLines' processes table", () => {
  const readings = [
    ...readingsOf(REPSET, [10, 10.5, 11.5, 12, 9.95]),
    ...readingsOf(VARIANT, [9, null, 9.5, 9.8, 9.85]),
  ];

  it("counts the processes that read", () => {
    const processes = processCell(readings, "processes", VARIANT);

    expect(processes).toBe("4");
  });

  it("prints the median reading", () => {
    const median = processCell(readings, "median", REPSET);

    expect(Number(median)).toBeCloseTo(10.5, 6);
  });

  it("counts as slow the processes over 10 % above the fastest of every variant", () => {
    const slow = processCell(readings, "slow", REPSET);

    expect(slow).toBe("5");
  });

  describe("when a variant has no reading", () => {
    it("prints n/a for its median", () => {
      const failed = [...readingsOf(REPSET, [10, 11, 12]), ...readingsOf(VARIANT, [null, null])];

      const median = processCell(failed, "median", VARIANT);

      expect(median).toBe("n/a");
    });
  });
});

describe("analysisLines' comparison tables", () => {
  it("reads the ratio over the rounds both read, its interval at 1 less 0.05 over the comparisons", () => {
    const logs = [0.01, 0.03, 0.02, 0.05, 0.04, 0.07, 0.06, 0.08];
    const repset = Array.from({ length: 9 }, (_, index) => 100 + index);
    const variant = [...logs.map((log, index) => (100 + index) * Math.exp(log)), null];
    const other = { body: "banana" };
    const readings = [
      ...readingsOf(REPSET, repset),
      ...readingsOf(VARIANT, variant),
      ...readingsOf("inlined", repset),
      ...readingsOf(REPSET, repset, other),
      ...readingsOf(VARIANT, repset, other),
      ...readingsOf("inlined", repset, other),
    ];
    const [low, high] = signedRankInterval(logs, 1 - 0.05 / 4);

    const printed = ["ratio", "low", "high"].map((column) =>
      comparisonCell(readings, ESTIMATES, column),
    );

    expect(printed).toStrictEqual([
      ratioPercent(hodgesLehmann(logs)),
      ratioPercent(low),
      ratioPercent(high),
    ]);
  });

  describe("when a cell's slow shares differ", () => {
    const readings = [
      ...readingsOf(REPSET, REPSET_THREE_SLOW),
      ...readingsOf(VARIANT, VARIANT_NINE_SLOW),
    ];

    it("prints each side's slow count out of its processes", () => {
      const counts = ["slow", "repset"].map((column) =>
        comparisonCell(readings, SLOW_COUNTS, column),
      );

      expect(counts).toStrictEqual(["9 of 10", "3 of 10"]);
    });

    it("prints Fisher's exact p of the two slow counts", () => {
      const p = comparisonCell(readings, SLOW_COUNTS, "p");

      expect(Number(p)).toBeCloseTo(0.019766611097880443, 3);
    });

    it("prints the test's power at the shares read over the rounds run", () => {
      const power = comparisonCell(readings, SLOW_COUNTS, "power");

      expect(Number(power)).toBeCloseTo(fisherPower(0.9, 0.3, 10, 0.05), 2);
    });

    it("prints the rounds that give the test 80 % power at the shares read", () => {
      const rounds = comparisonCell(readings, SLOW_COUNTS, "rounds");

      expect(rounds).toBe(String(roundsForPower(0.9, 0.3, 0.05)));
    });
  });

  describe("when the measure holds two comparisons", () => {
    const readings = [
      ...readingsOf(REPSET, REPSET_THREE_SLOW),
      ...readingsOf(VARIANT, VARIANT_NINE_SLOW),
      ...readingsOf("inlined", REPSET_THREE_SLOW),
    ];

    it("prints the power at 0.05 over the comparisons", () => {
      const power = comparisonCell(readings, SLOW_COUNTS, "power");

      expect(Number(power)).toBeCloseTo(fisherPower(0.9, 0.3, 10, 0.05 / 2), 2);
    });

    it("prints the rounds for 80 % power at 0.05 over the comparisons", () => {
      const rounds = comparisonCell(readings, SLOW_COUNTS, "rounds");

      expect(rounds).toBe(String(roundsForPower(0.9, 0.3, 0.05 / 2)));
    });
  });

  describe("when each side's process failed in a round the other read", () => {
    it("prints the power over the rounds either side read", () => {
      const readings = [
        ...readingsOf(
          REPSET,
          REPSET_THREE_SLOW.map((reading, index) => (index === 2 ? null : reading)),
        ),
        ...readingsOf(
          VARIANT,
          VARIANT_NINE_SLOW.map((reading, index) => (index === 1 ? null : reading)),
        ),
      ];

      const power = comparisonCell(readings, SLOW_COUNTS, "power");

      expect(Number(power)).toBeCloseTo(fisherPower(8 / 9, 3 / 9, 10, 0.05), 2);
    });
  });

  describe("when the slow shares are equal", () => {
    it("prints the cap for the rounds", () => {
      const readings = [
        ...readingsOf(REPSET, REPSET_THREE_SLOW),
        ...readingsOf(VARIANT, REPSET_THREE_SLOW),
      ];

      const rounds = comparisonCell(readings, SLOW_COUNTS, "rounds");

      expect(rounds).toBe(String(ROUNDS_CAP));
    });
  });

  describe("when a side has no reading", () => {
    it.each([
      { side: "the variant", failed: VARIANT, measured: REPSET },
      { side: "repset's", failed: REPSET, measured: VARIANT },
    ])("prints n/a for what $side cannot give", ({ failed, measured }) => {
      const readings = [
        ...readingsOf(measured, REPSET_THREE_SLOW),
        ...readingsOf(
          failed,
          REPSET_THREE_SLOW.map(() => null),
        ),
      ];

      const printed = [
        ...["ratio", "low", "high"].map((column) => comparisonCell(readings, ESTIMATES, column)),
        ...["power", "rounds"].map((column) => comparisonCell(readings, SLOW_COUNTS, column)),
      ];

      expect(printed).toStrictEqual(["n/a", "n/a", "n/a", "n/a", "n/a"]);
    });
  });

  describe("when too few rounds read for the interval", () => {
    it("prints n/a for the interval but still the ratio", () => {
      const repset = [100, 101, 102, 103, 104];
      const readings = [
        ...readingsOf(REPSET, repset),
        ...readingsOf(
          VARIANT,
          repset.map((reading) => reading * 1.05),
        ),
      ];

      const printed = ["ratio", "low", "high"].map((column) =>
        comparisonCell(readings, ESTIMATES, column),
      );

      expect(printed).toStrictEqual([ratioPercent(Math.log(1.05)), "n/a", "n/a"]);
    });
  });
});

describe("analysisLines", () => {
  it("prints no line longer than 100 characters", () => {
    const variants = [REPSET, "inlined-unrolled", "each-call-closure"];
    const readings = ["allocating-1000", "shared-state-50ns"].flatMap((body) =>
      ["node", "bun"].flatMap((runtime) =>
        variants.flatMap((variant, place) =>
          readingsOf(
            variant,
            Array.from({ length: 100 }, (_, index) =>
              index % 7 === place ? null : 123_456.789 * (1 + place / 3) + (index % 13) * 9_876.5,
            ),
            { body, runtime },
          ),
        ),
      ),
    );

    const lines = analysisLines(readings, REPSET);

    expect(lines.filter((line) => line.length > 100)).toStrictEqual([]);
  });
});
