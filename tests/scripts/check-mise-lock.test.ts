import { stringify } from "smol-toml";
import { describe, expect, it } from "vitest";

import { checkMiseLock } from "../../scripts/check-mise-lock.js";
import { errorOf } from "../error-of.js";
import { wordsInOrder } from "../words-in-order.js";

const PLATFORMS = ["macos-arm64", "linux-x64", "windows-x64"] as const;

type Platform = (typeof PLATFORMS)[number];

/** A complete download for one platform. */
function asset(platform: Platform): { url: string; checksum: string } {
  return {
    url: `https://example.invalid/release/${platform}.tar.gz`,
    checksum: `sha256:${platform}`,
  };
}

/** One locked version of a tool, complete on every platform. */
function entry(version: string): Record<string, unknown> {
  const locked: Record<string, unknown> = { version };
  for (const platform of PLATFORMS) {
    locked[`platforms.${platform}`] = asset(platform);
  }
  return locked;
}

/** Renders a mise.lock with the given tools. */
function lockfile(tools: Record<string, unknown>): string {
  return stringify({ tools });
}

const TASK = "aqua:go-task/task";

describe("checkMiseLock", () => {
  describe("when every entry is locked on every platform", () => {
    it("returns without throwing", () => {
      const text = lockfile({ [TASK]: [entry("3.54.0")] });

      const check = (): void => {
        checkMiseLock(text);
      };

      expect(check).not.toThrow();
    });
  });

  describe("when an entry is not locked on a platform", () => {
    it.each([
      { gap: "no asset", asset: undefined },
      { gap: "an asset with no checksum", asset: { url: asset("linux-x64").url } },
      { gap: "an asset with an empty url", asset: { ...asset("linux-x64"), url: "" } },
    ])("throws naming the tool, version and platform with $gap", ({ asset: linux }) => {
      const locked = { ...entry("3.54.0"), "platforms.linux-x64": linux };
      const text = lockfile({ [TASK]: [locked], apple: [entry("1.0.0")] });

      const error = errorOf(() => {
        checkMiseLock(text);
      });

      expect(error.message).toMatch(wordsInOrder(TASK, "3.54.0", "linux-x64"));
      expect(error.message).not.toContain("apple");
    });
  });

  describe("when the lock's tools is not a table", () => {
    it("throws", () => {
      const text = stringify({ tools: 3 });

      expect(() => {
        checkMiseLock(text);
      }).toThrow(Error);
    });
  });

  describe("when a tool's entries are malformed", () => {
    it.each([
      { malformed: "a table instead of an array", entries: {} },
      {
        malformed: "an entry with no string version",
        entries: [{ ...entry("3.54.0"), version: 3 }],
      },
    ])("throws naming the tool when it has $malformed", ({ entries }) => {
      const text = lockfile({ [TASK]: entries });

      const error = errorOf(() => {
        checkMiseLock(text);
      });

      expect(error.message).toContain(TASK);
    });
  });
});
