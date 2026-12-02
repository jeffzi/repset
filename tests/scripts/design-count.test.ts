import { describe, expect, it } from "vitest";

import { compareCounts, measurePairs } from "../../scripts/design/contests/count.js";

// Each pair holds one process's median per call at the first count, then at the second. The
// counts' medians per call are 100 and 150, while the median of the per-pair ratios is 1.1. Ranked
// by log ratio the one slower pair holds rank 2 of 3 (p 0.75); ranked by raw difference it would
// hold rank 3 (p 1).
const PAIRS: readonly (readonly [number, number])[] = [
  [100, 150],
  [1000, 900],
  [10, 11],
];

describe("compareCounts", () => {
  it("returns each count's median per call", () => {
    const comparison = compareCounts(PAIRS);

    expect(comparison.medians).toStrictEqual([100, 150]);
  });

  it("returns the second count's gap relative to the first", () => {
    const comparison = compareCounts(PAIRS);

    expect(comparison.gap).toBeCloseTo(0.5, 12);
  });

  it("returns the exact signed-rank p of the per-pair log ratios", () => {
    const comparison = compareCounts(PAIRS);

    expect(comparison.p).toBeCloseTo(0.75, 12);
  });
});

/** Builds a measure that records each count it runs and returns the count times 100 plus its call number. */
function recordingMeasure() {
  const calls: number[] = [];
  const measure = (_name: string, count: number): number => {
    calls.push(count);
    return count * 100 + calls.length;
  };
  return { calls, measure };
}

describe("measurePairs", () => {
  it("alternates which count runs first", () => {
    const { calls, measure } = recordingMeasure();

    measurePairs({ counts: [2, 4], pairs: 3 }, measure);

    expect(calls).toStrictEqual([2, 4, 4, 2, 2, 4]);
  });

  it("keeps each pair in count order", () => {
    const { measure } = recordingMeasure();

    const pairs = measurePairs({ counts: [2, 4], pairs: 3 }, measure);

    expect(pairs).toStrictEqual([
      [201, 402],
      [204, 403],
      [205, 406],
    ]);
  });
});
