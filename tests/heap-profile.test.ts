import { describe, expect, it } from "vitest";

import { functionBytes, profileBytes } from "../src/heap-profile.js";

/** A profile node of the function `functionName`, with `selfSize` bytes of its own and `children`. */
function frame(functionName: string, selfSize: number, children: object[] = []): object {
  return { callFrame: { functionName }, selfSize, children };
}

describe("profileBytes", () => {
  describe("when every node is well formed", () => {
    it("sums the bytes of every node of the tree", () => {
      const leaf = { selfSize: 4, children: [] };
      const head = { selfSize: 1, children: [{ selfSize: 2, children: [leaf] }, leaf] };

      const bytes = profileBytes({ head });

      expect(bytes).toBe(11);
    });
  });

  describe("when a nested node is malformed", () => {
    it("refuses a profile whose nested node has no numeric selfSize", () => {
      const profile = { head: { selfSize: 1, children: [{ children: [] }] } };

      expect(() => profileBytes(profile)).toThrow(TypeError);
    });
  });
});

describe("functionBytes", () => {
  describe("when the named function has one node", () => {
    it("sums the bytes of that node and every node under it, no other", () => {
      const head = frame("(root)", 1, [
        frame("evaluate", 2, [frame("sampleLoop", 4, [frame("fn", 8)])]),
        frame("other", 16),
      ]);

      const bytes = functionBytes({ head }, "sampleLoop");

      expect(bytes).toBe(12);
    });
  });

  describe("when the named function has nodes on separate branches", () => {
    it("adds the bytes under each of them", () => {
      const head = frame("(root)", 1, [
        frame("sampleLoop", 2),
        frame("a", 4, [frame("sampleLoop", 8)]),
      ]);

      const bytes = functionBytes({ head }, "sampleLoop");

      expect(bytes).toBe(10);
    });
  });

  describe("when a node of the named function sits under another of it", () => {
    it("counts the inner node once", () => {
      const head = frame("sampleLoop", 1, [frame("sampleLoop", 2)]);

      const bytes = functionBytes({ head }, "sampleLoop");

      expect(bytes).toBe(3);
    });
  });

  describe("when a node has no call frame", () => {
    it("refuses the profile", () => {
      const profile = { head: frame("(root)", 1, [{ selfSize: 1, children: [] }]) };

      expect(() => functionBytes(profile, "sampleLoop")).toThrow(TypeError);
    });
  });
});
