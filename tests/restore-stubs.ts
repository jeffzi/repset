import { afterEach, vi } from "vitest";

// `unstubGlobals` and `unstubEnvs` restore stubs only before the next test, so a file's last test
// would carry its stubs into the worker's teardown, which fails when `process` is stubbed away.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
