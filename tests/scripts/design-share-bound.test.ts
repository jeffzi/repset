import { describe, expect, it } from "vitest";

import { binomialMasses } from "../../scripts/design/contests/share-bound.js";

describe("binomialMasses", () => {
  it.each([
    { share: 0, masses: [1, 0, 0] },
    { share: 1, masses: [0, 0, 1] },
  ])("gives the one certain count all the chance at a share of $share", ({ share, masses }) => {
    const read = binomialMasses(2, share);

    expect(read).toStrictEqual(masses);
  });
});
