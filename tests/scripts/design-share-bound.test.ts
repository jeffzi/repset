import { describe, expect, it } from "vitest";

import { binomialMasses } from "../../scripts/design/contests/share-bound.js";

describe("binomialMasses", () => {
  it.each([
    { share: 0, count: "0", masses: [1, 0, 0, 0] },
    { share: 1, count: "all 3", masses: [0, 0, 0, 1] },
  ])("puts all the chance on $count successes of 3 at a share of $share", ({ share, masses }) => {
    const read = binomialMasses(3, share);

    expect(read).toStrictEqual(masses);
  });
});
