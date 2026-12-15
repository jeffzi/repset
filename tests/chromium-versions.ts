import VERSIONS from "../src/chromium-versions.json" with { type: "json" };

export const OLDEST_MILESTONE = Math.min(...VERSIONS.map((version) => version.milestone));

export const NEWEST_MILESTONE = Math.max(...VERSIONS.map((version) => version.milestone));

/** The exact Chrome for Testing build repset lists for `milestone`. */
export function buildOf(milestone: number): string {
  const listed = VERSIONS.find((version) => version.milestone === milestone);
  if (listed === undefined)
    throw new Error(`repset lists no build for milestone ${String(milestone)}`);
  return listed.build;
}

/** The milestones repset lists that have a build for the Chrome for Testing platform `platform`. */
export function milestonesFor(platform: string): number[] {
  return VERSIONS.filter((version) => version.platforms.includes(platform)).map(
    (version) => version.milestone,
  );
}

/** The milestones repset lists that have no build for the Chrome for Testing platform `platform`. */
export function milestonesWithout(platform: string): number[] {
  return VERSIONS.filter((version) => !version.platforms.includes(platform)).map(
    (version) => version.milestone,
  );
}

/** The runtime entry that names Chromium `milestone`. */
export function chromiumAt(milestone: number): `chromium@${number}` {
  return `chromium@${milestone}`;
}

export const CHROMIUM_ENTRIES = [
  chromiumAt(NEWEST_MILESTONE),
  "chromium",
  chromiumAt(OLDEST_MILESTONE),
] as const;
