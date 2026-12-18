/**
 * Rewrites `src/chromium-versions.json`, the Chromium milestones repset supports.
 *
 *   node --import tsx scripts/chromium-versions.ts
 *
 * The milestones run from the one that was Chrome's newest stable release a year ago to the one the
 * installed playwright-core pins. Each maps to the newest Chrome for Testing build of its milestone,
 * with the platforms that build has a headless shell for. When a source cannot be read, or a
 * milestone has no such build, the list stays as it is and the script exits 1 naming the source.
 * The file it writes is plain JSON: `task fix` formats it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isCount, isRecord, property, thrownMessage } from "../src/utils.js";
import { parsedJson } from "./read-report.js";

/** Google's history of Chrome's stable releases on Linux, each with the time it started serving. */
export const RELEASES_URL =
  "https://versionhistory.googleapis.com/v1/chrome/platforms/linux/channels/stable/versions/all/releases";

/** Chrome for Testing's newest build of each milestone, with its downloads. */
export const BUILDS_URL =
  "https://googlechromelabs.github.io/chrome-for-testing/latest-versions-per-milestone-with-downloads.json";

/** The list of the Chromium builds repset supports, relative to the project's root. */
export const CHROMIUM_LIST = "src/chromium-versions.json";

const PLAYWRIGHT_BROWSERS = "node_modules/playwright-core/browsers.json";

const HEADLESS_SHELL = "chromium-headless-shell";

/** Fetches a URL and parses its body as JSON. */
export type FetchJson = (url: string) => Promise<unknown>;

/** One entry of `src/chromium-versions.json`. */
export interface ChromiumVersion {
  readonly milestone: number;
  /** The exact Chrome for Testing build. */
  readonly build: string;
  /** The Chrome for Testing platforms the build has a headless shell for. */
  readonly platforms: readonly string[];
}

/** Whether `entry` is a {@link ChromiumVersion}. */
function isChromiumVersion(entry: unknown): entry is ChromiumVersion {
  const platforms = property(entry, "platforms");
  return (
    isCount(property(entry, "milestone"), 1) &&
    typeof property(entry, "build") === "string" &&
    Array.isArray(platforms) &&
    platforms.every((platform) => typeof platform === "string")
  );
}

/**
 * Parses the text of a {@link CHROMIUM_LIST}.
 *
 * @param text - The list's text.
 * @param name - What every error calls the list.
 * @returns Each entry the list holds, in its order.
 * @throws Error naming `name` when the text is not JSON, or not a non-empty list of entries each
 *   holding a milestone of at least 1, a string build and a list of string platforms.
 */
export function parsedChromiumList(text: string, name: string): readonly ChromiumVersion[] {
  const parsed = parsedJson(text, name);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isChromiumVersion)) {
    throw new Error(`${name} is not a list of Chromium builds`);
  }
  return parsed;
}

/** The milestone of a Chrome version such as `143.0.7499.40`, or `undefined` when it is not one. */
function milestoneOf(version: unknown): number | undefined {
  if (typeof version !== "string") return undefined;
  const major = /^(\d+)\.\d+\.\d+\.\d+$/u.exec(version)?.[1];
  return major === undefined ? undefined : Number(major);
}

/**
 * Fetches one source.
 *
 * @param url - The source's URL.
 * @param fetchJson - Fetches it.
 * @returns The source's parsed body.
 * @throws Error naming `url`, with the failure as its cause, when it cannot be fetched or parsed.
 */
async function fetched(url: string, fetchJson: FetchJson): Promise<unknown> {
  try {
    return await fetchJson(url);
  } catch (error) {
    throw new Error(`could not read ${url}: ${thrownMessage(error)}`, { cause: error });
  }
}

/**
 * Reads when each milestone's first stable release started serving.
 *
 * @param history - The body of {@link RELEASES_URL}.
 * @returns Each milestone's earliest start time, in milliseconds since the epoch.
 * @throws Error naming {@link RELEASES_URL} when it lists no release, or a release without a version
 *   or a start time.
 */
function firstStableReleases(history: unknown): Map<number, number> {
  const releases = property(history, "releases");
  if (!Array.isArray(releases) || releases.length === 0) {
    throw new Error(`${RELEASES_URL} lists no release`);
  }
  const first = new Map<number, number>();
  for (const release of releases) {
    const milestone = milestoneOf(property(release, "version"));
    const start = property(property(release, "serving"), "startTime");
    const time = typeof start === "string" ? Date.parse(start) : Number.NaN;
    if (milestone === undefined || Number.isNaN(time)) {
      throw new Error(`${RELEASES_URL} lists a release without a version or a start time`);
    }
    first.set(milestone, Math.min(time, first.get(milestone) ?? time));
  }
  return first;
}

/**
 * Finds the milestone that was Chrome's newest stable release a year before `today`.
 *
 * @param history - The body of {@link RELEASES_URL}.
 * @param today - The day the list is computed on.
 * @returns The milestone.
 * @throws Error naming {@link RELEASES_URL} when it cannot be read, or lists no release that old.
 */
function oldestMilestone(history: unknown, today: Date): number {
  const yearAgo = new Date(today);
  yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
  const released = [...firstStableReleases(history)]
    .filter(([, time]) => time <= yearAgo.getTime())
    .map(([milestone]) => milestone);
  if (released.length === 0) {
    throw new Error(`${RELEASES_URL} lists no release before ${yearAgo.toISOString()}`);
  }
  return Math.max(...released);
}

/**
 * Reads the milestone of the headless shell the installed playwright-core pins.
 *
 * @param root - The project's root.
 * @returns The milestone.
 * @throws Error from the filesystem when playwright-core's browsers.json cannot be read.
 * @throws Error naming the file when it is not JSON or names no headless shell version.
 */
function pinnedMilestone(root: string): number {
  const browsers = property(
    parsedJson(readFileSync(join(root, PLAYWRIGHT_BROWSERS), "utf8"), PLAYWRIGHT_BROWSERS),
    "browsers",
  );
  const shell: unknown = Array.isArray(browsers)
    ? browsers.find((browser) => property(browser, "name") === HEADLESS_SHELL)
    : undefined;
  const milestone = milestoneOf(property(shell, "browserVersion"));
  if (milestone === undefined) {
    throw new Error(`${PLAYWRIGHT_BROWSERS} names no ${HEADLESS_SHELL} version`);
  }
  return milestone;
}

/**
 * Reads the newest Chrome for Testing build of `milestone`.
 *
 * @param milestones - The `milestones` of {@link BUILDS_URL}'s body.
 * @param milestone - The milestone to read.
 * @returns The build, with the platforms it has a headless shell for.
 * @throws Error naming the milestone and {@link BUILDS_URL} when the milestone has no build, or its
 *   newest build has no headless shell.
 */
function buildOf(milestones: Record<string, unknown>, milestone: number): ChromiumVersion {
  const entry = milestones[String(milestone)];
  const build = property(entry, "version");
  const shells = property(property(entry, "downloads"), "chrome-headless-shell");
  const platforms = Array.isArray(shells) ? shells.map((shell) => property(shell, "platform")) : [];
  if (
    typeof build !== "string" ||
    milestoneOf(build) !== milestone ||
    platforms.length === 0 ||
    !platforms.every((platform): platform is string => typeof platform === "string")
  ) {
    throw new Error(
      `Chromium ${String(milestone)} has no build with a headless shell in ${BUILDS_URL}`,
    );
  }
  return { milestone, build, platforms };
}

/**
 * Rewrites the project's list of supported Chromium milestones.
 *
 * @param options - Where and how to compute the list.
 * @param options.root - The project's root, holding the list and the installed playwright-core.
 * @param options.today - The day the list is computed on.
 * @param options.fetchJson - Fetches each source.
 * @returns The list written.
 * @throws Error naming the source when a source cannot be read, when no release is a year old, or
 *   when a milestone in the window has no build with a headless shell; the list stays as it is.
 * @throws Error naming both milestones when the installed playwright-core pins a Chromium older
 *   than the newest stable release a year before `today`; the list stays as it is.
 * @throws Error naming the file when the installed playwright-core's browsers.json is not JSON or
 *   names no headless shell version, or from the filesystem when a file cannot be read or written.
 */
export async function updateChromiumVersions(options: {
  readonly root: string;
  readonly today: Date;
  readonly fetchJson: FetchJson;
}): Promise<readonly ChromiumVersion[]> {
  const { root, today, fetchJson } = options;
  const [history, builds] = await Promise.all([
    fetched(RELEASES_URL, fetchJson),
    fetched(BUILDS_URL, fetchJson),
  ]);
  const oldest = oldestMilestone(history, today);
  const newest = pinnedMilestone(root);
  if (oldest > newest) {
    throw new Error(
      `playwright-core pins Chromium ${String(newest)}, older than ${String(oldest)}, the newest stable release a year ago`,
    );
  }
  const milestones = property(builds, "milestones");
  if (!isRecord(milestones)) throw new Error(`${BUILDS_URL} lists no milestones`);

  const list = Array.from({ length: newest - oldest + 1 }, (_, index) =>
    buildOf(milestones, oldest + index),
  );
  writeFileSync(join(root, CHROMIUM_LIST), `${JSON.stringify(list, null, 2)}\n`);
  return list;
}

/**
 * Fetches a URL and parses its body as JSON.
 *
 * @param url - The URL.
 * @returns The parsed body.
 * @throws Error naming the status when the response is not a success.
 * @throws Error from `fetch` or the JSON parser when the request fails or the body is not JSON.
 */
async function fetchUrl(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  const body: unknown = await response.json();
  return body;
}

if (import.meta.main) {
  try {
    const list = await updateChromiumVersions({
      root: join(import.meta.dirname, ".."),
      today: new Date(),
      fetchJson: fetchUrl,
    });
    const milestones = list.map(({ milestone }) => milestone);
    console.log(
      `${CHROMIUM_LIST} lists Chromium ${String(milestones[0])} to ${String(milestones.at(-1))}`,
    );
  } catch (error) {
    console.error(thrownMessage(error));
    process.exitCode = 1;
  }
}
