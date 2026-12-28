import { describe, expect, it } from "vitest";

import { type Runtime, runningRuntime } from "../../src/measure/runtime.js";
import { stubGlobals } from "../stub-globals.js";

/** The `navigator` of a WebKit page, as far as it tells the browsers apart. */
const WEBKIT_NAVIGATOR = { vendor: "Apple Computer, Inc." };

/** The globals of a WebKit page that a benchmark file may also define on Node or Bun. */
const PAGE_GLOBALS = { window: {}, document: {}, navigator: WEBKIT_NAVIGATOR };

describe("runningRuntime", () => {
  it.each<{ why: string; globals: Readonly<Record<string, unknown>>; runtime: Runtime }>([
    { why: "a Bun global beside Node's process", globals: { Bun: {} }, runtime: "bun" },
    { why: "Node's process", globals: {}, runtime: "node" },
    {
      why: "a process with no Node version",
      globals: { process: { versions: {} } },
      runtime: "chromium",
    },
    { why: "no process", globals: { process: undefined }, runtime: "chromium" },
    {
      why: "no process and another vendor's navigator",
      globals: { process: undefined, navigator: { vendor: "Google Inc." } },
      runtime: "chromium",
    },
    {
      why: "no process and Apple's navigator",
      globals: { process: undefined, navigator: WEBKIT_NAVIGATOR },
      runtime: "webkit",
    },
    {
      why: "Node's process beside a WebKit page's globals",
      globals: PAGE_GLOBALS,
      runtime: "node",
    },
    {
      why: "a Bun global beside a WebKit page's globals",
      globals: { ...PAGE_GLOBALS, Bun: {} },
      runtime: "bun",
    },
  ])("names $runtime under $why", ({ globals, runtime }) => {
    stubGlobals(globals);

    const running = runningRuntime();

    expect(running).toBe(runtime);
  });
});
