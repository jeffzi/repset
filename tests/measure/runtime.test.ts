import { describe, expect, it } from "vitest";

import { type Runtime, runningRuntime } from "../../src/measure/runtime.js";
import { stubGlobals } from "../stub-globals.js";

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
  ])("names $runtime under $why", ({ globals, runtime }) => {
    stubGlobals(globals);

    const running = runningRuntime();

    expect(running).toBe(runtime);
  });
});
