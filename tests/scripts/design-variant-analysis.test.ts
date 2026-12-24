import { describe, expect, it } from "vitest";

import {
  analysisTables,
  fisherExactP,
  fisherPower,
  ROUNDS_CAP,
  roundsForPower,
  type VariantReading,
} from "../../scripts/design/timing/variant-analysis.js";
import { hodgesLehmann, signedRankInterval } from "../../src/judge.js";
import { cellAt, ratioPercent } from "../contest-scripts.js";

const REPSET = "repset";
const VARIANT = "unrolled";
const BODY = "loop";

/**
 * The first `roundsForPower` call that reaches `ROUNDS_CAP` fills its power cache for every round count,
 * about a second on its own and over 5 s on a busy CI runner under coverage. Every describe that
 * can make that call first carries this timeout.
 */
const POWER_CACHE_TIMEOUT_MS = 15_000;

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

/** Repset's readings of the rounds from 1, each with the body run at its place in `bodyRuns`. */
function readingsWithBodyRuns(
  values: readonly (number | null)[],
  bodyRuns: readonly VariantReading["bodyRun"][],
): VariantReading[] {
  return values.map((reading, index) => ({
    body: BODY,
    runtime: "node",
    variant: REPSET,
    round: index + 1,
    reading,
    bodyRun: bodyRuns[index],
  }));
}

/** The cell under `column` of the processes table, in `variant`'s row for the body on Node. */
function processCell(
  readings: readonly VariantReading[],
  column: string,
  variant: string,
): string | undefined {
  return cellAt(analysisTables(readings, REPSET).processes, column, BODY, "node", variant);
}

/** The cell under `column` of the comparison table `table`, in `variant`'s row for `body` on Node. */
function comparisonCell(
  readings: readonly VariantReading[],
  table: "estimates" | "slowCounts",
  column: string,
  { variant = VARIANT, body = BODY }: { variant?: string; body?: string } = {},
): string | undefined {
  return cellAt(analysisTables(readings, REPSET)[table], column, body, "node", variant);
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
    { shares: [0.2, 0.7], rounds: 12, level: 0.025, power: 0.42683578367880015 },
    { shares: [0, 0.5], rounds: 8, level: 0.05, power: 0.36328124999999994 },
    { shares: [0.5, 1], rounds: 6, level: 0.05, power: 0.10937500000000017 },
  ])(
    "reads $shares over $rounds rounds at $level as $power",
    ({ shares, rounds, level, power }) => {
      const [first = 0, second = 0] = shares;

      const read = fisherPower(first, second, rounds, level);

      expect(read).toBeCloseTo(power, 10);
    },
  );
});

describe("roundsForPower", { timeout: POWER_CACHE_TIMEOUT_MS }, () => {
  // Expected value from the scipy power above, run once.
  it("returns the fewest rounds whose power reaches 0.8", () => {
    const needed = roundsForPower(0.2, 0.7, 0.025);

    expect(needed).toBe(20);
  });

  // The scipy power above, run once, is 0.7993 at 199 rounds and 0.8020 at 200.
  it("returns the cap when only the cap reaches 0.8", () => {
    const needed = roundsForPower(5 / 23, 8 / 23, 0.05);

    expect(needed).toBe(ROUNDS_CAP);
  });

  it("returns undefined for equal shares, whose power never reaches 0.8", () => {
    const needed = roundsForPower(0.3, 0.3, 0.05);

    expect(needed).toBeUndefined();
  });
});

describe("analysisTables' processes table", { timeout: POWER_CACHE_TIMEOUT_MS }, () => {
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

  it("counts a process exactly 10 % above the fastest as not slow", () => {
    const atThreshold = readingsOf(REPSET, [1000, 1100]);

    const slow = processCell(atThreshold, "slow", REPSET);

    expect(slow).toBe("0");
  });

  it("prints the median of the means of the processes that keep their body run", () => {
    const withMeans = readingsWithBodyRuns(
      [300, 310, 320],
      [500, 900, 600].map((mean) => ({ mean, timingAttemptCount: 1 })),
    );

    const mean = processCell(withMeans, "mean", REPSET);

    expect(Number(mean)).toBeCloseTo(600, 6);
  });

  describe("when a variant has no reading", () => {
    it("prints n/a for its median", () => {
      const failed = [...readingsOf(REPSET, [10, 11, 12]), ...readingsOf(VARIANT, [null, null])];

      const median = processCell(failed, "median", VARIANT);

      expect(median).toBe("n/a");
    });
  });
});

describe("analysisTables' discards table", () => {
  it("counts, of the processes that read, those that discarded a timing attempt", () => {
    const readings = readingsWithBodyRuns(
      [300, 310, null],
      [{ mean: 500, timingAttemptCount: 1 }, { mean: 500, timingAttemptCount: 2 }, null],
    );

    const table = analysisTables(readings, REPSET).discards;

    const cells = ["processes", "discarded"].map((column) =>
      cellAt(table, column, BODY, "node", REPSET),
    );
    expect(cells).toStrictEqual(["2", "1"]);
  });
});

describe("analysisTables' comparison tables", { timeout: POWER_CACHE_TIMEOUT_MS }, () => {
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
      comparisonCell(readings, "estimates", column),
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
        comparisonCell(readings, "slowCounts", column),
      );

      expect(counts).toStrictEqual(["9 of 10", "3 of 10"]);
    });

    it("prints Fisher's exact p of the two slow counts", () => {
      const p = comparisonCell(readings, "slowCounts", "p");

      expect(Number(p)).toBeCloseTo(0.019766611097880443, 3);
    });
  });

  describe("when the measure holds two comparisons", () => {
    const readings = [
      ...readingsOf(REPSET, REPSET_THREE_SLOW),
      ...readingsOf(VARIANT, VARIANT_NINE_SLOW),
      ...readingsOf("inlined", REPSET_THREE_SLOW),
    ];

    it("prints the power at 0.05 over the comparisons", () => {
      const power = comparisonCell(readings, "slowCounts", "power");

      expect(Number(power)).toBeCloseTo(fisherPower(0.9, 0.3, 10, 0.05 / 2), 2);
    });

    it("prints the rounds for 80 % power at 0.05 over the comparisons", () => {
      const rounds = comparisonCell(readings, "slowCounts", "rounds");

      expect(rounds).toBe(String(roundsForPower(0.9, 0.3, 0.05 / 2)));
    });
  });

  describe("when the slow shares are equal", () => {
    it("prints the rounds for 80 % power as over the cap", () => {
      const readings = [
        ...readingsOf(REPSET, REPSET_THREE_SLOW),
        ...readingsOf(VARIANT, REPSET_THREE_SLOW),
      ];

      const rounds = comparisonCell(readings, "slowCounts", "rounds");

      expect(rounds).toBe(`>${ROUNDS_CAP}`);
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

      const power = comparisonCell(readings, "slowCounts", "power");

      expect(Number(power)).toBeCloseTo(fisherPower(8 / 9, 3 / 9, 10, 0.05), 2);
    });
  });

  describe("when a side has no reading", () => {
    it.each([
      {
        side: "the variant",
        readings: [
          ...readingsOf(REPSET, REPSET_THREE_SLOW),
          ...readingsOf(
            VARIANT,
            REPSET_THREE_SLOW.map(() => null),
          ),
        ],
      },
      {
        side: "repset's",
        readings: [
          ...readingsOf(VARIANT, REPSET_THREE_SLOW),
          ...readingsOf(
            REPSET,
            REPSET_THREE_SLOW.map(() => null),
          ),
        ],
      },
      { side: "a cell with no repset run", readings: readingsOf(VARIANT, REPSET_THREE_SLOW) },
    ])("prints n/a for what $side cannot give", ({ readings }) => {
      const printed = [
        ...["ratio", "low", "high"].map((column) => comparisonCell(readings, "estimates", column)),
        ...["p", "power", "rounds"].map((column) => comparisonCell(readings, "slowCounts", column)),
      ];

      expect(printed).toStrictEqual(["n/a", "n/a", "n/a", "n/a", "n/a", "n/a"]);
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
        comparisonCell(readings, "estimates", column),
      );

      expect(printed).toStrictEqual([ratioPercent(Math.log(1.05)), "n/a", "n/a"]);
    });
  });
});
