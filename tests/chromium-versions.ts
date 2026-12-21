import VERSIONS from "../src/chromium-versions.json" with { type: "json" };

const MILESTONES = VERSIONS.map((version) => version.milestone);

export const OLDEST_MILESTONE = Math.min(...MILESTONES);

export const NEWEST_MILESTONE = Math.max(...MILESTONES);

/** The milestones repset lists whose entry `keep` accepts. */
function milestonesWhere(keep: (version: (typeof VERSIONS)[number]) => boolean): number[] {
  return VERSIONS.filter(keep).map((version) => version.milestone);
}

/** The text of a `src/chromium-versions.json` listing each `[milestone, build]` for `linux64`. */
export function chromiumListJson(entries: readonly (readonly [number, string])[]): string {
  return JSON.stringify(
    entries.map(([milestone, build]) => ({ milestone, build, platforms: ["linux64"] })),
  );
}

/** The exact Chrome for Testing build repset lists for `milestone`. */
export function buildOf(milestone: number): string {
  const listed = VERSIONS.find((version) => version.milestone === milestone);
  if (listed === undefined)
    throw new Error(`repset lists no build for milestone ${String(milestone)}`);
  return listed.build;
}

/** The milestones repset lists that have a build for the Chrome for Testing platform `platform`. */
export function milestonesFor(platform: string): number[] {
  return milestonesWhere((version) => version.platforms.includes(platform));
}

/** The milestones repset lists that have no build for the Chrome for Testing platform `platform`. */
export function milestonesWithout(platform: string): number[] {
  return milestonesWhere((version) => !version.platforms.includes(platform));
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
