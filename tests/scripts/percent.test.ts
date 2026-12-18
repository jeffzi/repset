import { describe, expect, it } from "vitest";

import { signedPercent } from "../../scripts/percent.js";

describe("signedPercent", () => {
  it.each([
    { fraction: 0, printed: "+0.00 %" },
    { fraction: -0.125, printed: "-12.50 %" },
  ])("prints $fraction as $printed", ({ fraction, printed }) => {
    const percent = signedPercent(fraction);

    expect(percent).toBe(printed);
  });
});
