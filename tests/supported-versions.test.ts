import { describe, expect, it } from "vitest";

import { SUPPORTED_VERSIONS, versionStanding } from "../src/supported-versions.js";

const [BUN_MAJOR, BUN_MINOR] = SUPPORTED_VERSIONS.bun.oldest;

const OLDEST_BUN = SUPPORTED_VERSIONS.bun.oldest.join(".");

const NEXT_BUN_MAJOR = `${SUPPORTED_VERSIONS.bun.newestMajor + 1}.0.0`;

describe("versionStanding", () => {
  it.each([
    {
      why: "a two-digit minor above the minimum's",
      version: `${BUN_MAJOR}.${BUN_MINOR + 10}.0`,
      standing: "supported",
    },
    {
      why: "an older major with a higher minor",
      version: `${BUN_MAJOR - 1}.${BUN_MINOR + 10}.0`,
      standing: "older",
    },
    {
      why: "a prerelease that counts as the minimum",
      version: `${OLDEST_BUN}-canary.1`,
      standing: "supported",
    },
    {
      why: "a prerelease of the next major",
      version: `${NEXT_BUN_MAJOR}-canary.1`,
      standing: "newer-major",
    },
    { why: "text before the numbers", version: "banana 1.4.5", standing: "unreadable" },
    { why: "only two numbers", version: "1.4", standing: "unreadable" },
  ])("gives $standing for $why, $version", ({ version, standing }) => {
    const found = versionStanding("bun", version);

    expect(found).toBe(standing);
  });
});
