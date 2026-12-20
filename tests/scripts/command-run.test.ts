import { describe, expect, it } from "vitest";

import { throwSpawnError } from "../../scripts/command-run.js";
import { errorOf } from "../error-of.js";
import { wordsInOrder } from "../words-in-order.js";

describe("throwSpawnError", () => {
  describe("when the command printed past spawnSync's buffer", () => {
    it("names the subject without saying it could not start", () => {
      const overflow = Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" });

      const error = errorOf(() => {
        throwSpawnError("repset", overflow);
      });

      expect(error.message).toMatch(/^repset /u);
      expect(error.message).not.toMatch(/spawnSync node ENOBUFS/u);
    });
  });

  describe("when the command could not start", () => {
    it("names the subject and the spawn error", () => {
      const missing = Object.assign(new Error("spawnSync banana ENOENT"), { code: "ENOENT" });

      const error = errorOf(() => {
        throwSpawnError("repset", missing);
      });

      expect(error.message).toMatch(wordsInOrder("repset", "spawnSync banana ENOENT"));
    });
  });

  describe("when the spawn reported no error", () => {
    it("returns without throwing", () => {
      const check = (): void => {
        throwSpawnError("repset", undefined);
      };

      expect(check).not.toThrow();
    });
  });
});
