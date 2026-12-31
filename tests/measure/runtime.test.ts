import { describe, expect, it } from "vitest";

import { type Runtime, runningRuntime } from "../../src/measure/runtime.js";
import { stubGlobals, WEBKIT_GLOBALS } from "../stub-globals.js";

describe("runningRuntime", () => {
  it.each<{ why: string; globals: Readonly<Record<string, unknown>>; runtime: Runtime }>([
    { why: "a Bun global beside Node's process", globals: { Bun: {} }, runtime: "bun" },
    { why: "Node's process", globals: {}, runtime: "node" },
    {
      why: "a process with no Node version",
      globals: { process: { versions: {} } },
      runtime: "chromium",
    },
    {
      why: "no process and another vendor's navigator",
      globals: { process: undefined, navigator: { vendor: "Google Inc." } },
      runtime: "chromium",
    },
    {
      why: "no process and Apple's navigator",
      globals: WEBKIT_GLOBALS,
      runtime: "webkit",
    },
    {
      why: "Node's process beside a WebKit page's globals",
      globals: { window: {}, document: {}, navigator: WEBKIT_GLOBALS.navigator },
      runtime: "node",
    },
  ])("names $runtime under $why", ({ globals, runtime }) => {
    stubGlobals(globals);

    const running = runningRuntime();

    expect(running).toBe(runtime);
  });
});
