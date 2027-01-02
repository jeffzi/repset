import { describe, expect, it } from "vitest";

import { roundLines } from "../../scripts/timing-checks/round-lines.js";
import { judgeScenario } from "../../scripts/timing-checks/verdict.js";
import type { Pairs } from "../../scripts/timing-checks/verdict.js";
import { valueAt } from "../../src/utils.js";
import { wordsInOrder } from "../words-in-order.js";

describe("roundLines", () => {
  describe("when a confirmation round was taken", () => {
    it("gives each round's summary then its pair lines in order", async () => {
      // Differences of 50 ns seven times and 400 ns five times: 2 of the 4096 sign flips reach their sum.
      const first: Pairs = {
        baseline: Array.from({ length: 12 }, (_, index) => 1000 + index),
        repset: Array.from({ length: 12 }, (_, index) => 1000 + index + (index < 7 ? 50 : 400)),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };
      // Differences of 100 ns eleven times and -50 ns once: 4 of the 4096 sign flips reach their sum.
      const confirmation: Pairs = {
        baseline: Array.from({ length: 12 }, (_, index) => 2000 + index),
        repset: Array.from({ length: 12 }, (_, index) => 2000 + index + (index < 11 ? 100 : -50)),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };
      const verdict = await judgeScenario(first, async () => confirmation);
      const pairLines = (round: string, { baseline, repset }: Pairs): unknown[] =>
        baseline.map((median, index) =>
          expect.stringMatching(
            wordsInOrder("kiwi", round, index + 1, "plum", median, "fig", valueAt(repset, index)),
          ),
        );
      const summary = (round: string, ...figures: readonly string[]): unknown =>
        expect.stringMatching(wordsInOrder("kiwi", round, ...figures));

      const lines = roundLines("kiwi", verdict.rounds, {
        baseline: "plum",
        repset: "fig",
      });

      // Each summary's figures: both medians, the gap, the mean difference in ns then in percent, and p.
      expect(lines).toStrictEqual([
        summary("first", "plum 1005.5", "fig 1055.5", "4.97", "195.83", "19.48", "0.0005"),
        ...pairLines("first", first),
        summary("confirmation", "plum 2005.5", "fig 2104.5", "4.94", "87.50", "4.36", "0.0010"),
        ...pairLines("confirmation", confirmation),
      ]);
    });
  });

  // Seven pairs 50 ns apart and five 400 ns apart: a mean difference of about 196 ns either way.
  it.each([
    { side: "above", near: 1050, far: 1400, printed: "(+19.58 %)" },
    { side: "below", near: 950, far: 600, printed: "(-19.58 %)" },
  ])(
    "prints a mean paired difference $side the baseline relative to its median as $printed",
    async ({ near, far, printed }) => {
      const round: Pairs = {
        baseline: Array.from({ length: 12 }, () => 1000),
        repset: Array.from({ length: 12 }, (_, index) => (index < 7 ? near : far)),
        perCallResolutions: Array.from({ length: 12 }, () => 4),
      };
      const verdict = await judgeScenario(round, async () => round);

      const [summary] = roundLines("kiwi", verdict.rounds, {
        baseline: "baseline",
        repset: "repset",
      });

      expect(summary).toContain(printed);
    },
  );
});
