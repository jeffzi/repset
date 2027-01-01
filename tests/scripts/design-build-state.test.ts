import { describe, expect, it, vi } from "vitest";

import { buildLine, buildOf } from "../../scripts/design/contests/build-state.js";
import { builtProject, makeDistStale } from "../design-runs/design-series.js";
import { temporaryDir, temporaryProject } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const DIR_PREFIX = "design-build-state-";

describe("buildOf", () => {
  describe("when dist/ is missing", () => {
    it("reads the build as stale", () => {
      const root = temporaryProject(DIR_PREFIX, { "src/banana.ts": "" });

      const { stale } = buildOf(root);

      expect(stale).toBe(true);
    });
  });
});

describe("buildLine", () => {
  it.each([
    {
      situation: "dist/ is newer than every file under src/",
      change: () => undefined,
      mark: "current",
    },
    {
      situation: "a file deep under src/ is newer than dist/",
      change: makeDistStale,
      mark: "stale",
    },
  ])("marks the build $mark when $situation", ({ change, mark }) => {
    const root = builtProject();
    change(root);

    const line = buildLine(root);

    expect(line).toMatch(wordsInOrder("dist", mark));
  });

  it("reads the commit and the tree as absent when git cannot be run", () => {
    vi.stubEnv("PATH", temporaryDir(DIR_PREFIX));
    const root = temporaryProject(DIR_PREFIX, { "src/banana.ts": "" });

    const line = buildLine(root);

    expect(line).toMatch(wordsInOrder("repset", "absent", "tree", "absent"));
  });
});
