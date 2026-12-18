import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  BUILDS_URL,
  parsedChromiumList,
  RELEASES_URL,
  updateChromiumVersions,
} from "../../scripts/chromium-versions.js";
import type { FetchJson } from "../../scripts/chromium-versions.js";
import { chromiumListJson } from "../chromium-versions.js";
import { temporaryProject } from "../temporary-dir.js";
import { wordsInOrder } from "../words-in-order.js";

const TODAY = new Date("2026-12-12T12:00:00Z");

const LIST = "src/chromium-versions.json";

const CURRENT_LIST = `${chromiumListJson([[1, "1.0.0.1"]])}\n`;

/** The Chrome for Testing platforms each fixture build has a headless shell for. */
const SHELL_PLATFORMS = ["linux64", "mac-arm64"];

/** Linux stable releases, newest first: 143's first release is the newest stable one a year before {@link TODAY}. */
const RELEASES = {
  releases: [
    { version: "144.0.7559.97", serving: { startTime: "2026-01-14T17:31:23Z" } },
    { version: "143.0.7499.169", serving: { startTime: "2026-01-05T18:00:00Z" } },
    { version: "143.0.7499.40", serving: { startTime: "2025-12-02T18:16:59Z" } },
    { version: "142.0.7444.175", serving: { startTime: "2025-10-28T21:25:14Z" } },
  ],
};

/** The build the fixture lists for `milestone`. */
function buildOf(milestone: number): string {
  return `${String(milestone)}.0.9000.1`;
}

/** A Chrome for Testing milestone entry whose newest build has a headless shell for `shellPlatforms`. */
function milestoneEntry(milestone: number, shellPlatforms: readonly string[] = SHELL_PLATFORMS) {
  const downloads = (binary: string, platforms: readonly string[]) =>
    platforms.map((platform) => ({ platform, url: `https://build.invalid/${binary}/${platform}` }));
  return {
    milestone: String(milestone),
    version: buildOf(milestone),
    downloads: {
      chrome: downloads("chrome", [...shellPlatforms, "win64"]),
      ...(shellPlatforms.length === 0
        ? {}
        : { "chrome-headless-shell": downloads("chrome-headless-shell", shellPlatforms) }),
    },
  };
}

/** Every whole milestone from `first` through `last`, both included. */
function milestonesFrom(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/** Chrome for Testing's newest build of each milestone from 140 to 161, but for what `entries` replaces. */
function builds(entries: Readonly<Record<number, unknown>> = {}): object {
  const milestones: Record<string, unknown> = Object.fromEntries(
    milestonesFrom(140, 161).map((milestone) => [String(milestone), milestoneEntry(milestone)]),
  );
  for (const [milestone, entry] of Object.entries(entries)) {
    if (entry === undefined) {
      Reflect.deleteProperty(milestones, milestone);
    } else {
      milestones[milestone] = entry;
    }
  }
  return { timestamp: "2026-12-12T00:00:00Z", milestones };
}

/** Answers each source's URL with what `sources` gives it. */
function fetching(sources: { releases?: () => unknown; builds?: () => unknown } = {}): FetchJson {
  const { releases = () => RELEASES, builds: listed = () => builds() } = sources;
  return (url) => {
    if (url === RELEASES_URL) return Promise.resolve().then(releases);
    if (url === BUILDS_URL) return Promise.resolve().then(listed);
    return Promise.reject(new Error(`no fixture for ${url}`));
  };
}

/**
 * A project listing {@link CURRENT_LIST} whose installed playwright-core pins `shell` for its
 * headless shell, and Chromium 161 for its full browser.
 */
function project(shell = "160.0.8195.19"): string {
  const browsers = {
    browsers: [
      { name: "chromium", browserVersion: "161.0.8200.4" },
      { name: "chromium-headless-shell", browserVersion: shell },
      { name: "firefox", browserVersion: "162.0" },
    ],
  };
  return temporaryProject("chromium-versions-", {
    "node_modules/playwright-core/browsers.json": JSON.stringify(browsers),
    [LIST]: CURRENT_LIST,
  });
}

/** The text of `src/chromium-versions.json` under `root`. */
function listTextIn(root: string): string {
  return readFileSync(join(root, LIST), "utf8");
}

/** The parsed `src/chromium-versions.json` under `root`. */
function listIn(root: string): unknown {
  return JSON.parse(listTextIn(root));
}

/** The entries a list of every milestone from `first` through `last` holds, whatever their builds. */
function listing(first: number, last: number): unknown[] {
  return milestonesFrom(first, last).map((milestone) => expect.objectContaining({ milestone }));
}

describe("updateChromiumVersions", () => {
  it("lists the milestones from the newest stable one a year ago to the one Playwright pins", async () => {
    const root = project();

    await updateChromiumVersions({ root, today: TODAY, fetchJson: fetching() });

    expect(listIn(root)).toStrictEqual(listing(143, 160));
  });

  describe("when the releases come oldest first", () => {
    it("takes each milestone's earliest release", async () => {
      const root = project();
      const reversed = { releases: RELEASES.releases.toReversed() };

      await updateChromiumVersions({
        root,
        today: TODAY,
        fetchJson: fetching({ releases: () => reversed }),
      });

      expect(listIn(root)).toStrictEqual(listing(143, 160));
    });
  });

  describe("when a release started exactly a year ago", () => {
    it("counts it", async () => {
      const root = project();
      const atCutoff = {
        releases: [{ version: "144.0.7559.20", serving: { startTime: "2025-12-12T12:00:00Z" } }],
      };

      await updateChromiumVersions({
        root,
        today: TODAY,
        fetchJson: fetching({ releases: () => atCutoff }),
      });

      expect(listIn(root)).toStrictEqual(listing(144, 160));
    });
  });

  describe("when Playwright pins a milestone older than a year ago", () => {
    it("throws naming both milestones, keeping the current list", async () => {
      const root = project("142.0.7444.175");

      const updating = updateChromiumVersions({ root, today: TODAY, fetchJson: fetching() });

      await expect(updating).rejects.toThrow(wordsInOrder(142, 143));
      expect(listTextIn(root)).toBe(CURRENT_LIST);
    });
  });

  it("maps each milestone to its newest build and the platforms its headless shell has", async () => {
    const root = project();
    const fetchJson = fetching({ builds: () => builds({ 150: milestoneEntry(150, ["win32"]) }) });

    await updateChromiumVersions({ root, today: TODAY, fetchJson });

    expect(listIn(root)).toContainEqual({
      milestone: 150,
      build: buildOf(150),
      platforms: ["win32"],
    });
  });

  describe("when a source cannot be used", () => {
    it.each<{ when: string; sources: Parameters<typeof fetching>[0]; named: RegExp }>([
      {
        when: "the release dates cannot be fetched",
        sources: { releases: () => Promise.reject(new Error("banana")) },
        named: wordsInOrder(RELEASES_URL),
      },
      {
        when: "the release dates hold no release",
        sources: { releases: () => ({ kiwi: [] }) },
        named: wordsInOrder(RELEASES_URL),
      },
      {
        when: "a release has no start time",
        sources: {
          releases: () => ({ releases: [...RELEASES.releases, { version: "141.0.7390.54" }] }),
        },
        named: wordsInOrder(RELEASES_URL),
      },
      {
        when: "a release has no version",
        sources: {
          releases: () => ({
            releases: [...RELEASES.releases, { serving: { startTime: "2025-09-30T18:00:00Z" } }],
          }),
        },
        named: wordsInOrder(RELEASES_URL),
      },
      {
        when: "no release is a year old",
        sources: { releases: () => ({ releases: RELEASES.releases.slice(0, 1) }) },
        named: wordsInOrder(RELEASES_URL),
      },
      {
        when: "the builds cannot be fetched",
        sources: { builds: () => Promise.reject(new Error("banana")) },
        named: wordsInOrder(BUILDS_URL),
      },
      {
        when: "the builds are not a milestone list",
        sources: { builds: () => ({ milestones: "kiwi" }) },
        named: wordsInOrder(BUILDS_URL),
      },
      {
        when: "a milestone in the window is missing from the builds",
        sources: { builds: () => builds({ 150: undefined }) },
        named: wordsInOrder(150, BUILDS_URL),
      },
      {
        when: "a milestone's entry holds another milestone's build",
        sources: { builds: () => builds({ 150: { ...milestoneEntry(151), milestone: "150" } }) },
        named: wordsInOrder(150, BUILDS_URL),
      },
      {
        when: "a milestone's headless shell names a platform that is not text",
        sources: {
          builds: () =>
            builds({
              150: {
                ...milestoneEntry(150),
                downloads: {
                  "chrome-headless-shell": [{ platform: 64, url: "https://build.invalid" }],
                },
              },
            }),
        },
        named: wordsInOrder(150, BUILDS_URL),
      },
      {
        when: "a milestone's newest build has no headless shell",
        sources: { builds: () => builds({ 150: milestoneEntry(150, []) }) },
        named: wordsInOrder(150, BUILDS_URL),
      },
    ])(
      "throws naming the source, keeping the current list, when $when",
      async ({ sources, named }) => {
        const root = project();

        const updating = updateChromiumVersions({
          root,
          today: TODAY,
          fetchJson: fetching(sources),
        });

        await expect(updating).rejects.toThrow(named);
        expect(listTextIn(root)).toBe(CURRENT_LIST);
      },
    );
  });
});

describe("parsedChromiumList", () => {
  it("returns each entry the list holds, in its order", () => {
    const entries = [
      { milestone: 150, build: "150.0.9000.1", platforms: ["linux64"] },
      { milestone: 149, build: "149.0.9000.1", platforms: [] },
    ];

    const parsed = parsedChromiumList(JSON.stringify(entries), "kiwi");

    expect(parsed).toStrictEqual(entries);
  });

  describe("when the list is malformed", () => {
    it.each<{ when: string; list: unknown }>([
      { when: "is not a list", list: { milestone: 150 } },
      { when: "holds no entry", list: [] },
      {
        when: "holds a milestone below 1",
        list: [{ milestone: 0, build: "1.0.0.0", platforms: [] }],
      },
      {
        when: "holds a build that is not text",
        list: [{ milestone: 150, build: 150, platforms: [] }],
      },
      {
        when: "holds an entry without platforms",
        list: [{ milestone: 150, build: "150.0.9000.1" }],
      },
      {
        when: "holds a platform that is not text",
        list: [{ milestone: 150, build: "150.0.9000.1", platforms: [64] }],
      },
    ])("throws naming the list when it $when", ({ list }) => {
      const parsing = (): unknown => parsedChromiumList(JSON.stringify(list), "kiwi");

      expect(parsing).toThrow(/kiwi/u);
    });
  });
});
