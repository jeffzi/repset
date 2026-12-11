/**
 * Reads what a series measures with: the runtimes, the repset commit and the state of its working
 * tree and build, and the machine, as header text.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { cpus, release, type } from "node:os";
import { join } from "node:path";

import { cpuName } from "../../timing-checks/accuracy.js";

/**
 * Runs a command and reads what it prints.
 *
 * @param command - The command to run.
 * @param args - Its arguments.
 * @returns Its stdout, or `undefined` when it cannot start or exits non-zero.
 */
function outputOf(command: string, args: readonly string[]): string | undefined {
  const run = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (run.error !== undefined || run.status !== 0) return undefined;
  return run.stdout;
}

/**
 * Runs a command and reads the first line it prints.
 *
 * @param command - The command to run.
 * @param args - Its arguments.
 * @returns Its stdout's first line, trimmed, or `absent` when it cannot start or exits non-zero.
 */
function firstLineOf(command: string, args: readonly string[]): string {
  return outputOf(command, args)?.split("\n")[0]?.trim() ?? "absent";
}

/**
 * Reads when the newest file under `dir` last changed.
 *
 * @param dir - The directory to search, subdirectories included.
 * @returns The newest file's modification time in milliseconds; `-Infinity` when `dir` is missing
 *   or holds no file.
 * @throws The filesystem error from reading a directory or file that exists.
 */
function newestFileTime(dir: string): number {
  if (!existsSync(dir)) return Number.NEGATIVE_INFINITY;
  let newest = Number.NEGATIVE_INFINITY;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      newest = Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs);
    }
  }
  return newest;
}

/** The repset commit and the state of its working tree and build. */
export interface Build {
  /** The short commit, `absent` when `git` cannot be run. */
  readonly commit: string;
  readonly tree: "absent" | "clean" | "dirty";
  /** Whether `dist/` is older than the newest file under `src/`. */
  readonly stale: boolean;
}

/**
 * Reads the commit, whether the working tree has uncommitted changes, and whether `dist/` is older
 * than the newest file under `src/`.
 *
 * @param root - The repository the commit, the tree and the build are read from.
 * @returns The build; the commit and the tree read `absent` when `git` cannot be run there.
 * @throws The filesystem error from reading `src/` or `dist/`.
 */
export function buildOf(root: string): Build {
  const commit = firstLineOf("git", ["-C", root, "rev-parse", "--short", "HEAD"]);
  const changes = outputOf("git", ["-C", root, "status", "--porcelain"]);
  let tree: Build["tree"] = "absent";
  if (changes !== undefined) tree = changes === "" ? "clean" : "dirty";
  const stale = newestFileTime(join(root, "src")) > newestFileTime(join(root, "dist"));
  return { commit, tree, stale };
}

/** Names the repset commit with its tree and build marks, as a header line's tail. */
export function buildMarks(build: Build): string {
  return `repset ${build.commit}, tree ${build.tree}, dist ${build.stale ? "stale" : "current"}`;
}

/**
 * Names the runtimes, the repset commit, whether the working tree has uncommitted changes, and
 * whether `dist/` is older than the newest file under `src/`, as a header line.
 *
 * @param root - The repository the commit, the tree and the build are read from.
 * @returns The line; the commit and the tree mark read `absent` when `git` cannot be run there.
 * @throws The filesystem error from reading `src/` or `dist/`.
 */
export function buildLine(root: string): string {
  return (
    `# node ${process.version}, bun ${firstLineOf("bun", ["--version"])}, ` +
    buildMarks(buildOf(root))
  );
}

/** Names the machine's CPU and operating system, as a header line. */
export function machineLine(): string {
  return `# machine: ${cpuName(cpus)}, ${type()} ${release()}`;
}
