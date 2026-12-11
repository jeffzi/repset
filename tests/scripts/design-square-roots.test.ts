import { describe, expect, it } from "vitest";

import { inputOf, sumRoots } from "../../scripts/design/contests/square-roots.js";

describe("inputOf", () => {
  it("scatters the values over [1, 2) in steps of a thousandth", () => {
    const input = inputOf(3);

    expect([...input]).toStrictEqual([1, 1.919, 1.838]);
  });
});

describe("sumRoots", () => {
  it("sums the square roots of the values", () => {
    const sum = sumRoots(Float64Array.from([1, 4, 9]));

    expect(sum).toBe(6);
  });
});
