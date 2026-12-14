import { runToEnd } from "./run-to-end.js";

/** Removes the variables that point git at one repository, which git sets for a hook in a linked worktree, so a fixture's git commands cannot change that repository. */
export default function clearGitEnvironment(): void {
  const listing = runToEnd("git", ["rev-parse", "--local-env-vars"], { cwd: process.cwd() });
  if (listing.status !== 0) {
    throw new Error(`git rev-parse --local-env-vars exited ${listing.status}: ${listing.stderr}`);
  }
  for (const name of listing.stdout.split(/\s+/u)) Reflect.deleteProperty(process.env, name);
}
