import { describe, expect, it } from "vitest";

import { profileBytes } from "../src/heap-profile.js";

describe("profileBytes", () => {
  it("sums the bytes of every node of the tree", () => {
    const leaf = { selfSize: 4, children: [] };
    const head = { selfSize: 1, children: [{ selfSize: 2, children: [leaf] }, leaf] };

    const bytes = profileBytes({ head });

    expect(bytes).toBe(11);
  });

  it.each([
    { why: "no numeric selfSize", node: { children: [] } },
    { why: "no children list", node: { selfSize: 1 } },
  ])("refuses a profile holding a nested node with $why", ({ node }) => {
    const profile = { head: { selfSize: 1, children: [node] } };

    expect(() => profileBytes(profile)).toThrow(/heap profile/u);
  });
});
