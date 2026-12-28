import { describe, expect, it } from "vitest";

import { summarize } from "../../src/measure/statistics.js";

describe("summarize", () => {
  it("reports per-call nanoseconds with percentiles interpolated between ranks when the spans are out of order", () => {
    const spans = Float64Array.from([12, 4, 16, 8]);

    const statistics = summarize(spans, 4);

    expect(statistics).toStrictEqual({
      min: 1_000_000,
      p25: 1_750_000,
      median: 2_500_000,
      p75: 3_250_000,
      p99: expect.closeTo(3_970_000, 3),
      max: 4_000_000,
      mean: 2_500_000,
      sampleCount: 4,
    });
  });
});
