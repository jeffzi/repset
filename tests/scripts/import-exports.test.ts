import { describe, expect, it } from "vitest";

import { exportSubpaths } from "../../scripts/import-exports.js";

describe("exportSubpaths", () => {
  describe("when exports is a subpath map", () => {
    it("returns every subpath key", () => {
      const exports = { ".": "./dist/index.js", "./features/*": "./x" };

      const subpaths = exportSubpaths(exports);

      expect(subpaths).toStrictEqual([".", "./features/*"]);
    });
  });

  describe("when exports names only the root entry", () => {
    it.each([
      { shape: "a string", exports: "./dist/index.js" },
      { shape: "a conditions-only object", exports: { import: "./dist/index.js" } },
    ])("returns the root subpath for $shape", ({ exports }) => {
      const subpaths = exportSubpaths(exports);

      expect(subpaths).toStrictEqual(["."]);
    });
  });

  describe("when exports is undefined", () => {
    it("throws", () => {
      expect(() => exportSubpaths(undefined)).toThrow("package has no exports field");
    });
  });
});
