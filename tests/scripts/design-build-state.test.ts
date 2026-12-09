import { describe, expect, it } from "vitest";

import { buildOf } from "../../scripts/design/contests/build-state.js";
import { temporaryProject } from "../helpers/temporary-dir.js";

describe("buildOf", () => {
  describe("when dist/ is missing", () => {
    it("reads the build as stale", () => {
      const root = temporaryProject("design-build-state-", { "src/banana.ts": "" });

      const { stale } = buildOf(root);

      expect(stale).toBe(true);
    });
  });
});
