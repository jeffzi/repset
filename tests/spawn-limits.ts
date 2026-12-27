/** Windows runs no shell script as an executable, has no process groups, and no signal a process can die on or handle. */
export const POSIX = process.platform !== "win32";

/** A runtime, tsx and the command's children starting, then a short run, on a slow CI runner. */
export const SPAWN_TIMEOUT_MS = 60_000;

/** How long a short measurement may take on a slow CI runner. */
export const MEASURE_TIMEOUT_MS = 15_000;

/** The `timeout` of a child that must not be killed, so one that never exits fails instead of hanging. */
export const KILL_AFTER_MS = 30_000;

/**
 * How long a test may take whose tables can be the first to need every round count's power. That
 * fills a cache: about a second on its own, and over 5 s on a busy CI runner under coverage.
 */
export const POWER_CACHE_TIMEOUT_MS = 15_000;

/** How long past its `timeout` or its stop a killed child's call may take to return. */
export const RETURN_MARGIN_MS = 2000;
