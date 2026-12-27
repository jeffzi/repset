import { describe, expect, it } from "vitest";

import { runFailure, spawnChild, throwSpawnError } from "../../scripts/command-run.js";
import { errorOf } from "../error-of.js";
import { ROOT } from "../fixture-path.js";
import { wordsInOrder } from "../words-in-order.js";

describe("throwSpawnError", () => {
  describe("when the command printed past spawnSync's buffer", () => {
    it("names the subject without saying it could not start", () => {
      const overflow = Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" });

      const startError = errorOf(() => {
        throwSpawnError("repset", Object.assign(new Error(overflow.message), { code: "ENOENT" }));
      });

      const error = errorOf(() => {
        throwSpawnError("repset", overflow);
      });

      expect(error.message).toMatch(wordsInOrder("repset"));
      expect(error.message).not.toBe(startError.message);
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

describe("runFailure", () => {
  describe("when the command could not start", () => {
    it("names the subject and the spawn error", () => {
      const error = Object.assign(new Error("spawnSync banana ENOENT"), { code: "ENOENT" });

      const reason = runFailure("repset", { status: null, signal: null, error });

      expect(reason).toMatch(wordsInOrder("repset", "spawnSync banana ENOENT"));
    });
  });

  describe("when the command printed past spawnSync's buffer and was then killed", () => {
    it("names the buffer error rather than the signal", () => {
      const error = Object.assign(new Error("spawnSync node ENOBUFS"), { code: "ENOBUFS" });
      const startFailure = runFailure("repset", {
        status: null,
        signal: null,
        error: Object.assign(new Error(error.message), { code: "ENOENT" }),
      });

      const reason = runFailure("repset", { status: null, signal: "SIGTERM", error });

      expect(reason).toMatch(wordsInOrder("repset", "spawnSync node ENOBUFS"));
      expect(reason).not.toMatch(/SIGTERM/u);
      expect(reason).not.toBe(startFailure);
    });
  });

  describe("when the spawn reported no error", () => {
    it("names the subject and the signal that ended it", () => {
      const reason = runFailure("repset", { status: null, signal: "SIGKILL" });

      expect(reason).toMatch(wordsInOrder("repset", "SIGKILL"));
    });
  });
});

describe("spawnChild", () => {
  describe("when the command does not exist", () => {
    it("throws naming the subject and the command", () => {
      const start = (): unknown =>
        spawnChild("the first compare", "missing-command", [], { cwd: ROOT, env: process.env });

      expect(start).toThrow(wordsInOrder("the first compare", "missing-command"));
    });
  });
});
