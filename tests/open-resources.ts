import { setTimeout as delay } from "node:timers/promises";

/** What `act` left open in this process: each resource it added, by type. */
export async function leftOpenBy(act: () => Promise<unknown>): Promise<string[]> {
  const before = watchedResources();
  await act();
  let left = addedSince(before);
  // A browser process that died is reaped a few turns after Playwright reports it gone.
  for (let waited = 0; left.length > 0 && waited < SETTLE_MS; waited += SETTLE_STEP_MS) {
    await delay(SETTLE_STEP_MS);
    left = addedSince(before);
  }
  return left;
}

/** How long {@link leftOpenBy} waits for a resource to be released before it counts it as left. */
const SETTLE_MS = 2000;

const SETTLE_STEP_MS = 10;

/** The watched resources the process holds now that it did not hold in `before`. */
function addedSince(before: readonly string[]): string[] {
  const left = watchedResources();
  for (const resource of before) {
    const index = left.indexOf(resource);
    if (index !== -1) left.splice(index, 1);
  }
  return left;
}

/** The kinds of resource a request must not leave: a process, a server, a socket or a timer. */
const WATCHED = new Set(["ProcessWrap", "TCPServerWrap", "TCPSocketWrap", "Timeout"]);

/** The process's active resources of a kind in `WATCHED`. */
function watchedResources(): string[] {
  return process.getActiveResourcesInfo().filter((resource) => WATCHED.has(resource));
}
