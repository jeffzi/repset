import { describe, expect, it } from "vitest";

import { functionBytes, isPageProfilerAction, profileBytes } from "../src/heap-profile.js";

/** A profile node of the function `functionName`, with `selfSize` bytes of its own and `children`. */
function frame(functionName: string, selfSize: number, children: object[] = []): object {
  return { callFrame: { functionName }, selfSize, children };
}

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

describe("functionBytes", () => {
  it("sums the bytes of the named function's node and every node under it, no other", () => {
    const head = frame("(root)", 1, [
      frame("evaluate", 2, [frame("sampleLoop", 4, [frame("fn", 8)])]),
      frame("other", 16),
    ]);

    const bytes = functionBytes({ head }, "sampleLoop");

    expect(bytes).toBe(12);
  });

  it("adds the bytes under each node of the named function", () => {
    const head = frame("(root)", 1, [
      frame("sampleLoop", 2),
      frame("a", 4, [frame("sampleLoop", 8)]),
    ]);

    const bytes = functionBytes({ head }, "sampleLoop");

    expect(bytes).toBe(10);
  });

  it("counts a node of the named function under another of it once", () => {
    const head = frame("sampleLoop", 1, [frame("sampleLoop", 2)]);

    const bytes = functionBytes({ head }, "sampleLoop");

    expect(bytes).toBe(3);
  });

  it("refuses a profile holding a node with no call frame", () => {
    const profile = { head: frame("(root)", 1, [{ selfSize: 1, children: [] }]) };

    expect(() => functionBytes(profile, "sampleLoop")).toThrow(/heap profile/u);
  });
});

describe("isPageProfilerAction", () => {
  it.each(["allocated", "retained", "stop"])("accepts %s", (action) => {
    expect(isPageProfilerAction(action)).toBe(true);
  });

  it.each(["allocate", 1])("refuses %s", (action) => {
    expect(isPageProfilerAction(action)).toBe(false);
  });
});
