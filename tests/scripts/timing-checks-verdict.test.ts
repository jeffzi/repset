import { describe, expect, it } from "vitest";

import { judgeScenario } from "../../scripts/timing-checks/verdict.js";
import type { Pairs } from "../../scripts/timing-checks/verdict.js";
import { wordsInOrder } from "../words-in-order.js";

/** A round whose repset medians sit `differences` (ns) above baselines of 1000. */
function pairsOf(differences: readonly number[]): Pairs {
  return {
    baseline: differences.map(() => 1000),
    repset: differences.map((difference) => 1000 + difference),
    perCallResolutions: differences.map(() => 4),
  };
}

const REPSET_HIGHER = pairsOf(Array.from({ length: 12 }, () => 100));

/** A confirmation round callback that fails the test when the scenario takes it. */
async function noConfirmation(): Promise<Pairs> {
  throw new Error("the confirmation round was taken");
}

describe("judgeScenario", () => {
  describe("when the first round is not significant", () => {
    it("passes without a confirmation round", async () => {
      const notSignificant = pairsOf([100, 100, 100, 100, 100, 100, 100, -90, -90, -90, -90, -90]);

      const verdict = await judgeScenario(notSignificant, noConfirmation);

      expect(verdict.passed).toBe(true);
    });
  });

  it("reports the first round's gap as the medians' difference over the baseline median", async () => {
    // Repset medians 1050 against 1000, while the mean paired difference is about 196 ns.
    const skewed = pairsOf([50, 50, 50, 50, 50, 50, 50, 400, 400, 400, 400, 400]);

    const verdict = await judgeScenario(skewed, async () => skewed);

    expect(verdict.rounds[0]?.summary.gap).toBeCloseTo(0.05, 10);
  });

  it("reports the first round's exact sign-flip p over the paired differences", async () => {
    // Four of the 4096 sign flips reach the observed |sum| of 1050; a sign test would give 26/4096.
    const mostlyHigher = pairsOf([100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, -50]);

    const verdict = await judgeScenario(mostlyHigher, async () => mostlyHigher);

    expect(verdict.rounds[0]?.summary.pValue).toBe(4 / 4096);
  });

  describe("when every pair differs by a millionth of its per-call resolution or less", () => {
    it("reads p 1 at exactly the limit", async () => {
      const nearTies: Pairs = {
        baseline: Array.from({ length: 12 }, () => 0),
        repset: Array.from({ length: 12 }, () => 4e-6),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };

      const verdict = await judgeScenario(nearTies, noConfirmation);

      expect(verdict.rounds[0]?.summary.pValue).toBe(1);
    });
  });

  describe("when every pair differs by just over a millionth of its per-call resolution", () => {
    it("fails a confirmed round", async () => {
      const justOver: Pairs = {
        baseline: Array.from({ length: 12 }, () => 0),
        repset: Array.from({ length: 12 }, () => 4.1e-6),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };

      const verdict = await judgeScenario(justOver, async () => justOver);

      expect(verdict.passed).toBe(false);
    });
  });

  it.each([
    { arrays: "a shorter repset", repset: 11, resolutions: 12 },
    { arrays: "more per-call resolutions", repset: 12, resolutions: 13 },
  ])(
    "rejects with a RangeError naming each length for $arrays",
    async ({ repset, resolutions }) => {
      const unpaired: Pairs = {
        baseline: Array.from({ length: 12 }, () => 1000),
        repset: Array.from({ length: repset }, () => 1100),
        perCallResolutions: Array.from({ length: resolutions }, () => 4),
      };

      const judged = judgeScenario(unpaired, noConfirmation);

      await expect(judged).rejects.toThrow(RangeError);
      await expect(judged).rejects.toThrow(wordsInOrder(12, repset, resolutions));
    },
  );

  describe("when a significant first round is not confirmed", () => {
    it.each([
      {
        confirmation: "not significant, same direction",
        differences: [100, 100, 100, 100, 100, 100, 100, -90, -90, -90, -90, -90],
      },
      {
        confirmation: "significant, opposite direction",
        differences: Array.from({ length: 12 }, () => -100),
      },
    ])("passes with a confirmation round $confirmation", async ({ differences }) => {
      const verdict = await judgeScenario(REPSET_HIGHER, async () => pairsOf(differences));

      expect(verdict.passed).toBe(true);
    });
  });

  describe("when the confirmation round's medians tie while most pairs differ in the first round's direction", () => {
    it("fails", async () => {
      // Both medians are 1500, since only the two middle pairs tie.
      const baseline = [
        ...Array.from({ length: 5 }, () => 1000),
        1500,
        1500,
        ...Array.from({ length: 5 }, () => 2000),
      ];
      const tiedMedians: Pairs = {
        baseline,
        repset: baseline.map((median) => (median === 1500 ? median : median + 100)),
        perCallResolutions: baseline.map(() => 4),
      };

      const verdict = await judgeScenario(REPSET_HIGHER, async () => tiedMedians);

      expect(verdict.passed).toBe(false);
    });
  });
});
