import { join } from "node:path";

import { stringify } from "smol-toml";
import { describe, expect, it } from "vitest";

import { checkMiseLock } from "../../scripts/check-mise-lock.js";
import { errorOf } from "../error-of.js";
import { ROOT } from "../fixture-path.js";
import { runToEnd } from "../run-to-end.js";
import { SPAWN_TIMEOUT_MS } from "../spawn-limits.js";
import { temporaryProject } from "../temporary-dir.js";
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
        checkMiseLock(text, PLATFORMS);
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
        checkMiseLock(text, PLATFORMS);
      });

      expect(error.message).toMatch(wordsInOrder(TASK, "3.54.0", "linux-x64"));
      expect(error.message).not.toContain("apple");
    });
  });

  describe("when several entries are not locked on several platforms", () => {
    it("throws naming every gap", () => {
      const onMacosOnly = {
        ...entry("3.54.0"),
        "platforms.linux-x64": undefined,
        "platforms.windows-x64": undefined,
      };
      const notOnLinux = { ...entry("1.0.0"), "platforms.linux-x64": undefined };
      const text = lockfile({ [TASK]: [onMacosOnly], apple: [notOnLinux] });

      const error = errorOf(() => {
        checkMiseLock(text, PLATFORMS);
      });

      expect(error.message).toMatch(
        wordsInOrder(TASK, "3.54.0", "linux-x64", TASK, "3.54.0", "windows-x64"),
      );
      expect(error.message).toMatch(wordsInOrder("apple", "1.0.0", "linux-x64"));
    });
  });

  describe("when an entry is not locked on a platform it is not given", () => {
    it("returns without throwing", () => {
      const locked = { ...entry("3.54.0"), "platforms.linux-x64": undefined };
      const text = lockfile({ [TASK]: [locked] });

      const check = (): void => {
        checkMiseLock(text, ["macos-arm64", "windows-x64"]);
      };

      expect(check).not.toThrow();
    });
  });

  describe("when it is given a platform no entry names", () => {
    it("throws naming the tool, version and that platform", () => {
      const text = lockfile({ [TASK]: [entry("3.54.0")] });

      const error = errorOf(() => {
        checkMiseLock(text, ["linux-x64", "freebsd-x64"]);
      });

      expect(error.message).toMatch(wordsInOrder(TASK, "3.54.0", "freebsd-x64"));
      expect(error.message).not.toContain("linux-x64");
    });
  });

  describe("when the platforms to check are not all named", () => {
    it.each([
      { given: "no platform", platforms: [] },
      { given: "an empty platform", platforms: ["linux-x64", ""] },
    ])("throws given $given, even with no tool to check", ({ platforms }) => {
      const text = lockfile({});

      expect(() => {
        checkMiseLock(text, platforms);
      }).toThrow(Error);
    });
  });

  describe("when the lock's tools is not a table", () => {
    it("throws", () => {
      const text = stringify({ tools: 3 });

      expect(() => {
        checkMiseLock(text, PLATFORMS);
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
        checkMiseLock(text, PLATFORMS);
      });

      expect(error.message).toContain(TASK);
    });
  });
});

describe("the check-mise-lock script", { timeout: SPAWN_TIMEOUT_MS }, () => {
  it.each([
    { form: "one comma-separated argument", args: ["linux-x64,freebsd-x64"] },
    { form: "separate arguments", args: ["linux-x64", "freebsd-x64"] },
  ])("fails naming the gap on a platform given in $form", ({ args }) => {
    const dir = temporaryProject("check-mise-lock-", {
      "mise.lock": lockfile({ [TASK]: [entry("3.54.0")] }),
    });
    const script = join(ROOT, "scripts", "check-mise-lock.ts");

    const run = runToEnd(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), script, ...args],
      { cwd: dir },
    );

    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(wordsInOrder(TASK, "3.54.0", "freebsd-x64"));
    expect(run.stderr).not.toContain("linux-x64");
  });
});
