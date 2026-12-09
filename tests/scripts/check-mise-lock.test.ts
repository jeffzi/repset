import { stringify } from "smol-toml";
import { describe, expect, it } from "vitest";

import { checkMiseLock } from "../../scripts/check-mise-lock.js";
import { errorOf } from "../helpers/error-of.js";
import { wordsInOrder } from "../helpers/words-in-order.js";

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
});

describe("checkMiseLock when the lock is incomplete", () => {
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

    expect(error.message).toMatch(wordsInOrder(`${TASK}@3.54.0 on linux-x64`));
    expect(error.message).not.toContain("apple");
  });

  it.each([
    { malformed: "no tools table", text: stringify({ settings: {} }), named: "tools" },
    { malformed: "a tool that is not an array", text: lockfile({ [TASK]: "3.54.0" }), named: TASK },
    {
      malformed: "an entry with no string version",
      text: lockfile({ [TASK]: [{ version: 3 }] }),
      named: TASK,
    },
  ])("throws naming the malformed part when it has $malformed", ({ text, named }) => {
    const error = errorOf(() => {
      checkMiseLock(text);
    });

    expect(error.message).toContain(named);
  });
});
