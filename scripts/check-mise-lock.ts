import { readFileSync } from "node:fs";

import { parse } from "smol-toml";

import { isRecord } from "../src/utils.js";

export const LOCKFILE = "mise.lock";

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function isLocked(asset: unknown): boolean {
  return isRecord(asset) && isNonEmptyString(asset["url"]) && isNonEmptyString(asset["checksum"]);
}

/**
 * Fail unless every `mise.lock` entry has a url and checksum for each given platform.
 *
 * @param text - Contents of `mise.lock`.
 * @param platforms - Platforms to check, named as `mise lock --platform` takes them.
 * @throws Error when `platforms` is empty or holds an empty name.
 * @throws Error naming each gap as `tool@version on platform`, or the malformed part.
 * @throws Error from the TOML parser when `text` is not valid TOML.
 */
export function checkMiseLock(text: string, platforms: readonly string[]): void {
  if (platforms.length === 0 || platforms.includes("")) {
    throw new Error(
      `name each platform to check in ${LOCKFILE}, got ${JSON.stringify(platforms.join(","))}`,
    );
  }

  const lock = parse(text);
  const tools: unknown = lock["tools"];
  if (!isRecord(tools)) {
    throw new Error(`${LOCKFILE} has no tools table`);
  }

  const gaps: string[] = [];
  for (const [tool, entries] of Object.entries(tools)) {
    if (!Array.isArray(entries) || !entries.every(isRecord)) {
      throw new Error(`${LOCKFILE}: tools."${tool}" must be an array of tables`);
    }
    for (const table of entries) {
      const version = table["version"];
      if (typeof version !== "string") {
        throw new Error(`${LOCKFILE}: an entry of tools."${tool}" has no string version`);
      }
      const unlocked = platforms.filter((platform) => !isLocked(table[`platforms.${platform}`]));
      gaps.push(...unlocked.map((platform) => `${tool}@${version} on ${platform}`));
    }
  }

  if (gaps.length > 0) {
    throw new Error(`${LOCKFILE} lacks a url and checksum for ${gaps.join(", ")}`);
  }
}

if (import.meta.main) {
  const platforms = process.argv.slice(2).flatMap((argument) => argument.split(","));
  checkMiseLock(readFileSync(LOCKFILE, "utf8"), platforms);
}
