/**
 * The Node and Bun versions repset runs on.
 *
 * The command's entry checks the runtime that starts it with this module before it loads any other,
 * so a runtime too old for the rest of repset must still load this one: it imports nothing at
 * runtime, and holds no syntax or built-in newer than Node 14.8.
 */
import type { ProcessRuntime } from "./measure/runtime.js";

type Release = readonly [major: number, minor: number, patch: number];

/** The versions of one runtime repset supports: from `oldest` to the last release of `newestMajor`. */
interface SupportedRange {
  readonly oldest: Release;
  readonly newestMajor: number;
}

export const SUPPORTED_VERSIONS: Readonly<Record<ProcessRuntime, SupportedRange>> = {
  node: { oldest: [26, 0, 0], newestMajor: 26 },
  bun: { oldest: [1, 4, 0], newestMajor: 1 },
};

/** Where a version stands against its runtime's supported ones; `unreadable` when it is no version. */
type Standing = "older" | "supported" | "newer-major" | "unreadable";

/**
 * Compares a version with the ones repset supports. A prerelease counts as its release.
 *
 * @param runtime - The runtime that reports the version.
 * @param version - The version, without a leading `v`.
 * @returns `"older"` below the oldest supported version, `"newer-major"` above the newest supported
 *   major, `"unreadable"` when `version` does not start with three numbers, `"supported"` otherwise.
 */
export function versionStanding(runtime: ProcessRuntime, version: string): Standing {
  const numbers = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (numbers === null) return "unreadable";
  const { oldest, newestMajor } = SUPPORTED_VERSIONS[runtime];
  const release: Release = [Number(numbers[1]), Number(numbers[2]), Number(numbers[3])];
  if (isBefore(release, oldest)) return "older";
  return release[0] > newestMajor ? "newer-major" : "supported";
}

/** Whether `release` came before `other`, judged by the first number that differs. */
function isBefore(release: Release, other: Release): boolean {
  if (release[0] !== other[0]) return release[0] < other[0];
  if (release[1] !== other[1]) return release[1] < other[1];
  return release[2] < other[2];
}

/**
 * Says that repset does not support a runtime's version, and which ones it does.
 *
 * @param runtime - The runtime.
 * @param version - The version found.
 * @param executable - The executable that reports it.
 * @returns The message, without a `repset:` prefix or a final newline.
 */
export function unsupportedVersion(
  runtime: ProcessRuntime,
  version: string,
  executable: string,
): string {
  const { oldest, newestMajor } = SUPPORTED_VERSIONS[runtime];
  const supported = `${runtime} ${oldest.join(".")} or later, before ${newestMajor + 1}.0.0`;
  return `${runtime} ${version} (${executable}) is not supported; repset needs ${supported}`;
}
