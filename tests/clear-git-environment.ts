import { runToEnd } from "./run-to-end.js";

/**
 * Removes the environment variables that point git at one repository, such as `GIT_DIR`, before any
 * test runs. Git sets them for a hook started from a linked worktree, and a fixture's git commands
 * would then change that repository instead of the fixture's own.
 *
 * @throws The spawn's own error when git cannot start, and an Error when git fails.
 */
export default function clearGitEnvironment(): void {
  const listing = runToEnd("git", ["rev-parse", "--local-env-vars"], { cwd: process.cwd() });
  if (listing.status !== 0) {
    throw new Error(`git rev-parse --local-env-vars exited ${listing.status}: ${listing.stderr}`);
  }
  for (const name of listing.stdout.split(/\s+/u)) Reflect.deleteProperty(process.env, name);
}
